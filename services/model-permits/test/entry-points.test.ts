// SPDX-License-Identifier: Apache-2.0
// Model permit entry points (HTTP, maintenance, invocation-log reconciler) against the local in-memory
// context. createAwsContext and readS3Object are replaced: no AWS calls are made.
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { gzipSync } from 'node:zlib';
import type { AppContext } from '@acp/core';
import { createHarness } from '../../../scripts/local/harness';
import { governedReleaseScenario } from '../../../scripts/local/scenario';

const local = vi.hoisted(() => ({ ctx: undefined as AppContext | undefined }));
vi.mock('../../../packages/aws-adapters/src/context', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../packages/aws-adapters/src/context')>()),
  createAwsContext: vi.fn(() => local.ctx!),
}));
vi.mock('../../../packages/aws-adapters/src/s3-blob-store', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../packages/aws-adapters/src/s3-blob-store')>()),
  readS3Object: vi.fn(),
}));

import { createAwsContext } from '../../../packages/aws-adapters/src/context';
import { readS3Object } from '../../../packages/aws-adapters/src/s3-blob-store';
import { handler as httpHandler } from '../src/index';
import { handler as maintenanceHandler } from '../src/maintenance';
import { handler as reconcileHandler } from '../src/reconcile';

const ARN = 'arn:aws:lambda:us-east-1:111111111111:function:acp-acp-model-permits';
const LOG_BUCKET = 'acp-acp-mlogs-111111111111-us-east-1';
const previousBucket = process.env.ACP_BEDROCK_LOG_BUCKET;

beforeEach(() => {
  vi.mocked(createAwsContext).mockClear();
  vi.mocked(readS3Object).mockReset();
  process.env.ACP_BEDROCK_LOG_BUCKET = LOG_BUCKET;
});
afterAll(() => {
  if (previousBucket === undefined) delete process.env.ACP_BEDROCK_LOG_BUCKET;
  else process.env.ACP_BEDROCK_LOG_BUCKET = previousBucket;
});

describe('model-permits HTTP entry point', () => {
  it('builds an IAM-capable context and authenticates workloads only', async () => {
    local.ctx = (await createHarness()).ctx;
    const ev = (path: string) => ({ rawPath: path, body: '{}', requestContext: { requestId: 'r', http: { method: 'POST', path } } });
    expect((await httpHandler(ev('/agent/v1/runs/run_00000000000000000000000000/model-permits'), { invokedFunctionArn: ARN })).statusCode).toBe(401);
    expect(createAwsContext).toHaveBeenCalledWith(process.env, { iam: true }, ARN);
    expect((await httpHandler(ev('/agent/v1/runs'))).statusCode).toBe(404); // run registration is the run API's route
    expect(createAwsContext).toHaveBeenCalledTimes(1);
  });
});

describe('model permit maintenance job', () => {
  it('requests the Bedrock logging inspector and records its status', async () => {
    local.ctx = (await createHarness()).ctx;
    const info = vi.spyOn(local.ctx.log, 'info');
    const r = await maintenanceHandler(undefined, { invokedFunctionArn: ARN });
    expect(createAwsContext).toHaveBeenCalledWith(process.env, { bedrockLogging: true }, ARN);
    expect(r.expired).toBe(0);
    expect(r.logging).toMatchObject({ simulated: true });
    expect(info).toHaveBeenCalledWith('model permit maintenance', { expired: 0, loggingVerified: r.logging.verified });
    expect(await local.ctx.store.get('registry', 'INSTALLATION', 'BEDROCK_LOGGING')).toMatchObject({ simulated: true });
  });
});

describe('Bedrock invocation log reconciler', () => {
  const s3 = (bucket: string | undefined, key: string | undefined) => ({ s3: { bucket: bucket === undefined ? undefined : { name: bucket }, object: key === undefined ? undefined : { key } } });
  const logKey = 'AWSLogs/111111111111/BedrockModelInvocationLogs/us-east-1/2026/12/03/00/log+1.json.gz';
  const gz = (records: unknown[]) => new Uint8Array(gzipSync(records.map((r) => JSON.stringify(r)).join('\n')));

  it('reads only invocation log objects in the installation log bucket', async () => {
    local.ctx = (await createHarness()).ctx;
    vi.mocked(readS3Object).mockResolvedValue(gz([{ schemaType: 'ModelInvocationLog', requestId: 'req-x', identity: { arn: 'arn:aws:sts::999999999999:assumed-role/other/s' } }, { schemaType: 'Other' }]));
    const totals = await reconcileHandler(
      {
        Records: [
          s3(LOG_BUCKET, logKey),
          s3('someone-elses-bucket', logKey),
          s3(undefined, logKey),
          s3(LOG_BUCKET, 'AWSLogs/111111111111/BedrockModelInvocationLogs/us-east-1/2026/12/03/00/data/body.json.gz'),
          s3(LOG_BUCKET, 'AWSLogs/111111111111/CloudTrail/x.json.gz'),
          s3(LOG_BUCKET, undefined),
          {},
        ],
      },
      { invokedFunctionArn: ARN },
    );
    expect(createAwsContext).toHaveBeenCalledWith(process.env, { iam: true }, ARN);
    // S3 event keys are URL-encoded with '+' for spaces.
    expect(readS3Object).toHaveBeenCalledTimes(1);
    expect(readS3Object).toHaveBeenCalledWith(LOG_BUCKET, 'AWSLogs/111111111111/BedrockModelInvocationLogs/us-east-1/2026/12/03/00/log 1.json.gz');
    expect(totals).toEqual({ objects: 1, records: 1, unpermitted: 0, underreported: 0, breakersTripped: 0 });
  });

  it('skips everything when the log bucket is not configured and tolerates empty events', async () => {
    local.ctx = (await createHarness()).ctx;
    delete process.env.ACP_BEDROCK_LOG_BUCKET;
    expect(await reconcileHandler({ Records: [s3(LOG_BUCKET, logKey)] })).toEqual({ objects: 0, records: 0, unpermitted: 0, underreported: 0, breakersTripped: 0 });
    expect(await reconcileHandler({})).toMatchObject({ objects: 0 });
    expect(readS3Object).not.toHaveBeenCalled();
  });

  it('sums unpermitted calls across objects and trips the breaker once', async () => {
    const h = await createHarness();
    local.ctx = h.ctx;
    const s = await governedReleaseScenario(h);
    const roleName = s.prodRoleArn.split('/').pop()!;
    const rec = (requestId: string) => ({ schemaType: 'ModelInvocationLog', timestamp: '2026-12-03T00:00:00Z', requestId, modelId: 'anthropic.claude-x', identity: { arn: `arn:aws:sts::111111111111:assumed-role/${roleName}/session` }, input: { inputTokenCount: 10 }, output: { outputTokenCount: 5 } });
    vi.mocked(readS3Object).mockResolvedValueOnce(gz([rec('req-1')])).mockResolvedValueOnce(gz([rec('req-2'), rec('req-1')]));
    const totals = await reconcileHandler({ Records: [s3(LOG_BUCKET, logKey), s3(LOG_BUCKET, logKey.replace('log+1', 'log+2'))] });
    expect(totals).toEqual({ objects: 2, records: 3, unpermitted: 2, underreported: 0, breakersTripped: 1 });
  });
});

describe('Bedrock invocation log reconciler with malformed events', () => {
  it('tolerates an undefined event and skips undecodable keys without aborting the batch', async () => {
    local.ctx = (await createHarness()).ctx;
    const warn = vi.spyOn(local.ctx.log, 'warn');
    expect(await reconcileHandler(undefined)).toMatchObject({ objects: 0 });
    vi.mocked(readS3Object).mockResolvedValue(new Uint8Array(gzipSync('')));
    const good = 'AWSLogs/111111111111/BedrockModelInvocationLogs/us-east-1/2026/12/03/00/ok.json.gz';
    const totals = await reconcileHandler({ Records: [{ s3: { bucket: { name: LOG_BUCKET }, object: { key: 'AWSLogs/%E0%A4%A/BedrockModelInvocationLogs/x' } } }, { s3: { bucket: { name: LOG_BUCKET }, object: { key: good } } }] });
    expect(totals.objects).toBe(1);
    expect(readS3Object).toHaveBeenCalledWith(LOG_BUCKET, good);
    expect(warn).toHaveBeenCalledWith('skipping S3 record with an undecodable object key', { bucket: LOG_BUCKET });
  });
});
