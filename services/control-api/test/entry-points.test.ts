// SPDX-License-Identifier: Apache-2.0
// Lambda entry points of the control API function (HTTP, ops, seed custom resource), run against the
// local in-memory context. createAwsContext and the bundled defaults are replaced; no AWS calls are made.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { loadConfigDirectory, toMarkdown } from '@acp/config';
import type { AppContext } from '@acp/core';
import { createHarness, DEFAULTS_DIR } from '../../../scripts/local/harness';

const local = vi.hoisted(() => ({ ctx: undefined as AppContext | undefined }));
vi.mock('../../../packages/aws-adapters/src/context', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../packages/aws-adapters/src/context')>()),
  createAwsContext: vi.fn(() => local.ctx!),
}));
vi.mock('../src/defaults', () => ({ loadBundledDefaults: vi.fn() }));

import { createAwsContext } from '../../../packages/aws-adapters/src/context';
import { loadBundledDefaults } from '../src/defaults';
import { handler as httpHandler } from '../src/index';
import { handler as opsHandler } from '../src/ops';
import { handler as seedHandler } from '../src/seed-resource';

const ARN = 'arn:aws:lambda:eu-west-1:123456789012:function:acp-acp-control-api';
const defaults = () => {
  const l = loadConfigDirectory(DEFAULTS_DIR);
  return [...l.documents.values()].map((d) => ({ docId: d.docId, markdown: toMarkdown(d.frontMatter, d.body) }));
};

beforeEach(() => {
  vi.mocked(createAwsContext).mockClear();
  vi.mocked(loadBundledDefaults).mockReset().mockImplementation(defaults);
});

describe('control-api HTTP entry point', () => {
  it('requests every adapter the management and deployment APIs need', async () => {
    local.ctx = (await createHarness()).ctx;
    const claims = { sub: 'admin', username: 'admin', token_use: 'access', 'cognito:groups': '[acp-administrators]' };
    const res = await httpHandler({ rawPath: '/api/v1/me', requestContext: { requestId: 'r', http: { method: 'GET', path: '/api/v1/me' }, authorizer: { jwt: { claims } } } }, { invokedFunctionArn: ARN });
    expect(res.statusCode).toBe(200);
    expect(createAwsContext).toHaveBeenCalledWith(process.env, { iam: true, deployments: true, directory: true, modelInspector: true, queues: ['approvals'] }, ARN);
    // Approval routes belong to the approvals function.
    expect((await httpHandler({ rawPath: '/api/v1/approvals', requestContext: { requestId: 'r', http: { method: 'GET', path: '/api/v1/approvals' }, authorizer: { jwt: { claims } } } })).statusCode).toBe(404);
    expect(createAwsContext).toHaveBeenCalledTimes(1);
  });
});

describe('ops entry point', () => {
  it('builds an IAM + directory context and runs the requested action', async () => {
    local.ctx = (await createHarness()).ctx;
    const r = await opsHandler({ action: 'create-admin', email: 'ops-admin@example.org' }, { invokedFunctionArn: ARN });
    expect(r).toMatchObject({ created: true });
    expect(createAwsContext).toHaveBeenCalledWith(process.env, { iam: true, directory: true }, ARN);
    expect(loadBundledDefaults).not.toHaveBeenCalled();
    await expect(opsHandler({ action: 'nope' } as never)).rejects.toThrow(/unknown ops action/);
  });

  it('seeds from the bundled defaults only for the seed action', async () => {
    local.ctx = (await createHarness({ seed: false })).ctx;
    const r = await opsHandler({ action: 'seed' });
    expect(loadBundledDefaults).toHaveBeenCalledTimes(1);
    expect((r.seeded as string[]).length).toBeGreaterThan(5);
  });
});

describe('seed custom resource entry point', () => {
  it('retains data on Delete without loading defaults', async () => {
    local.ctx = (await createHarness({ seed: false })).ctx;
    const r = await seedHandler({ RequestType: 'Delete' }, { invokedFunctionArn: ARN });
    expect(r).toEqual({ PhysicalResourceId: 'acp-seed-acp', Data: { retained: 'true' } });
    expect(createAwsContext).toHaveBeenCalledWith(process.env, { directory: true }, ARN);
    expect(loadBundledDefaults).not.toHaveBeenCalled();
  });

  it('seeds on Create and skips the administrator when no email is given', async () => {
    local.ctx = (await createHarness({ seed: false })).ctx;
    const r = await seedHandler({ RequestType: 'Create' });
    expect(r.PhysicalResourceId).toBe('acp-seed-acp');
    expect(r.Data.AdminCreated).toBe('false');
    expect(Number(r.Data.Skipped)).toBe(0);
    expect(String(r.Data.Seeded).split(',').length).toBeGreaterThan(5);
    const again = await seedHandler({ RequestType: 'Update', PhysicalResourceId: 'acp-seed-acp', ResourceProperties: { AdminEmail: 'seed-admin@example.org' } });
    expect(again).toMatchObject({ PhysicalResourceId: 'acp-seed-acp', Data: { Seeded: '', AdminCreated: 'true' } });
    expect(Number(again.Data.Skipped)).toBeGreaterThan(5);
  });
});

