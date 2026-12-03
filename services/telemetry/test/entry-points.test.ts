// SPDX-License-Identifier: Apache-2.0
// Telemetry entry points (SQS consumer and stale-run job) against the local in-memory context
// (createAwsContext replaced; no AWS calls).
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { configService, type AppContext, type LocalContext } from '@acp/core';
import { createHarness } from '../../../scripts/local/harness';
import { governedReleaseScenario } from '../../../scripts/local/scenario';

const local = vi.hoisted(() => ({ ctx: undefined as AppContext | undefined }));
vi.mock('../../../packages/aws-adapters/src/context', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../packages/aws-adapters/src/context')>()),
  createAwsContext: vi.fn(() => local.ctx!),
}));

import { createAwsContext } from '../../../packages/aws-adapters/src/context';
import { handler, ingestRecord } from '../src/index';
import { handler as staleHandler } from '../src/stale';

const ARN = 'arn:aws:lambda:us-east-1:111111111111:function:acp-acp-telemetry';
let ctx: LocalContext;

beforeAll(async () => {
  ctx = (await createHarness()).ctx;
  local.ctx = ctx;
});

const events = () => (ctx.store.dump().runs ?? []).filter((i) => String(i.sk).startsWith('EVENT#'));

describe('telemetry consumer', () => {
  it('drops other message types and malformed payloads without failing the batch', async () => {
    vi.mocked(createAwsContext).mockClear();
    const body = (msg: unknown) => JSON.stringify(msg);
    const res = await handler(
      {
        Records: [
          { messageId: 'type', body: body({ type: 'approval.dispatch', payload: { runId: 'run_1', event: { eventId: 'e0' } } }) },
          { messageId: 'no-payload', body: body({ type: 'telemetry.event' }) },
          { messageId: 'run-id', body: body({ type: 'telemetry.event', payload: { runId: 5, event: { eventId: 'e0' } } }) },
          { messageId: 'null-event', body: body({ type: 'telemetry.event', payload: { runId: 'run_1', event: null } }) },
          { messageId: 'string-event', body: body({ type: 'telemetry.event', payload: { runId: 'run_1', event: 'e0' } }) },
        ],
      },
      { invokedFunctionArn: ARN },
    );
    expect(res).toEqual({ batchItemFailures: [] });
    expect(events()).toEqual([]);
    expect(createAwsContext).toHaveBeenCalledWith(process.env, {}, ARN);
  });

  it('stores valid events once and reports unparseable records for redelivery', async () => {
    vi.mocked(createAwsContext).mockClear();
    const body = JSON.stringify({ type: 'telemetry.event', payload: { runId: 'run_1', agentId: 'a', stage: 'sandbox', event: { eventId: 'e1', type: 'step', at: 'now' } } });
    const res = await handler({ Records: [{ messageId: '1', body }, { messageId: '2', body: '<xml/>' }, { messageId: '3', body }] });
    expect(res).toEqual({ batchItemFailures: [{ itemIdentifier: '2' }] });
    expect(events().map((e) => e.sk)).toEqual(['EVENT#e1']);
    // The context built by the first invocation is reused.
    expect(createAwsContext).not.toHaveBeenCalled();
  });

  it('ingestRecord throws on invalid JSON so the batch handler can report it', async () => {
    await expect(ingestRecord(ctx, { messageId: 'x', body: '' })).rejects.toThrow(SyntaxError);
  });
});

describe('stale-run job', () => {
  async function staleSetup(deployment: (md: string) => string) {
    const clock = { at: new Date('2026-12-03T10:00:00Z') };
    const h = await createHarness({ clock: { now: () => clock.at } });
    const manifest = (await configService.getManifest(h.ctx))!;
    const md = deployment((await configService.loadRevision(h.ctx, 'deployment', manifest.documents.deployment!.revision)).markdown);
    const up = await configService.uploadRevision(h.ctx, md, 'admin');
    await configService.activate(h.ctx, [{ docId: 'deployment', revision: up.meta.revision }], manifest.revision, 'admin');
    const s = await governedReleaseScenario(h);
    const run = await h.role(s.prodRoleArn, s.prodRoleId).post('/agent/v1/runs', { idempotencyKey: 'stale:run' });
    expect([200, 201]).toContain(run.status);
    local.ctx = h.ctx;
    vi.mocked(createAwsContext).mockClear();
    const advance = (minutes: number) => (clock.at = new Date(clock.at.getTime() + minutes * 60000));
    return { h, advance };
  }

  it('marks running runs unknown only after the configured stale threshold', async () => {
    const { h, advance } = await staleSetup((md) => md.replace('staleRunMinutes: 30', 'staleRunMinutes: 10'));
    expect((await configService.loadActiveConfig(h.ctx)).deployment.staleRunMinutes).toBe(10);
    const info = vi.spyOn(h.ctx.log, 'info');
    advance(9);
    expect(await staleHandler(undefined, { invokedFunctionArn: ARN })).toEqual({ marked: 0 });
    expect(createAwsContext).toHaveBeenCalledWith(process.env, {}, ARN);
    advance(2);
    expect(await staleHandler(undefined)).toEqual({ marked: 1 });
    expect(info).toHaveBeenLastCalledWith('stale runs', { marked: 1 });
    expect(await staleHandler(undefined)).toEqual({ marked: 0 });
  });

  it('defaults to 30 minutes when the deployment settings omit the threshold', async () => {
    const { h, advance } = await staleSetup((md) => md.replace(/^staleRunMinutes: 30\n/m, ''));
    expect((await configService.loadActiveConfig(h.ctx)).deployment.staleRunMinutes).toBeUndefined();
    advance(29);
    expect(await staleHandler(undefined)).toEqual({ marked: 0 });
    advance(2);
    expect(await staleHandler(undefined)).toEqual({ marked: 1 });
  });
});

describe('telemetry consumer with JSON null bodies', () => {
  it('drops a null or scalar JSON body instead of failing the record', async () => {
    for (const body of ['null', '42', '"x"']) await expect(ingestRecord(ctx, { messageId: 'n', body })).resolves.toBeUndefined();
    expect(await handler({ Records: [{ messageId: 'null', body: 'null' }] })).toEqual({ batchItemFailures: [] });
  });
});
