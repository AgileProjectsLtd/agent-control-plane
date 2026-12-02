// Runs core governance flows through DynamoDbTableStore (command emulator for transactions).
import { describe, expect, it } from 'vitest';
import { approvalService, budgetService, configService, type TableStore } from '@acp/core';
import type { BudgetsDocument } from '@acp/contracts';
import { DynamoDbTableStore } from '../src/index';
import { FakeDocumentClient } from './fake-dynamodb';
import { createHarness, DEFAULTS_DIR } from '../../../scripts/local/harness';
import { externalAgentRun, governedReleaseScenario } from '../../../scripts/local/scenario';
import { seedFromDirectory } from '@acp/core';

async function dynamoHarness(opts: { queue?: boolean } = {}) {
  const fake = new FakeDocumentClient();
  const h = await createHarness({ seed: false, queue: opts.queue });
  (h.ctx as { store: TableStore }).store = new DynamoDbTableStore({ tablePrefix: 'acp-acp-', client: fake });
  await seedFromDirectory(h.ctx, DEFAULTS_DIR);
  return { h, fake };
}

describe('core services on DynamoDbTableStore', () => {
  it('seeding is idempotent and never overwrites customer edits', async () => {
    const { h, fake } = await dynamoHarness();
    const m1 = await configService.getManifest(h.ctx);
    const again = await seedFromDirectory(h.ctx, DEFAULTS_DIR);
    expect(again.seeded).toEqual([]);
    expect((await configService.getManifest(h.ctx))!.revision).toBe(m1!.revision);
    expect([...fake.tables.keys()]).toEqual(expect.arrayContaining(['acp-acp-audit', 'acp-acp-config']));
  });

  it('runs the full governed release, controlled run and approval flow', async () => {
    const { h, fake } = await dynamoHarness();
    const s = await governedReleaseScenario(h);
    const run = await externalAgentRun(h, s.prodRoleArn, s.prodRoleId, 'ddb-1');
    const ap = await h.as('approver').get(`/api/v1/approvals/${run.approvalId}`);
    const dec = await h.as('approver').post(`/api/v1/approvals/${run.approvalId}/decision`, { decision: 'approve', payloadHash: ap.body.data.payloadHash });
    expect(dec.status, dec.text).toBe(200);
    const action = await h.role(s.prodRoleArn, s.prodRoleId).get(`/agent/v1/runs/${run.runId}/actions/${run.approvalActionId}`);
    expect(action.body.data.status).toBe('succeeded');
    expect(fake.calls).toContain('TransactWriteCommand');
  });

  it('concurrent budget reservations cannot exceed the admission limit (A13)', async () => {
    const { h } = await dynamoHarness();
    const budgets: BudgetsDocument = {
      kind: 'Budgets', schemaVersion: 1, confirmedByAdministrator: true, organisationMonthlyLimitMicroUsd: 1_000_000,
      defaults: { production: { monthlyLimitMicroUsd: 500_000 }, sandbox: { monthlyLimitMicroUsd: 500_000 } },
      perRun: { maxModelCalls: 10, maxToolCalls: 10, maxTotalTokens: 1000, timeoutSeconds: 60 }, maxConcurrentRunsPerAgentStage: 5,
    };
    const results = await Promise.allSettled(Array.from({ length: 12 }, (_, i) => budgetService.reserve(h.ctx, budgets, { agentId: 'a', stage: 'production' }, 100_000, { runId: `r${i}`, actionId: `x${i}` })));
    const ok = results.filter((r) => r.status === 'fulfilled');
    expect(ok.length).toBeLessThanOrEqual(5);
    const snap = await budgetService.budgetSnapshot(h.ctx, new Date().toISOString().slice(0, 7));
    expect(snap[0]!.reservedMicroUsd).toBe(ok.length * 100_000);
    expect(snap[0]!.reservedMicroUsd).toBeLessThanOrEqual(500_000);
    // Settle and release are idempotent.
    const first = (ok[0] as PromiseFulfilledResult<{ reservationId: string }>).value.reservationId;
    const ev = { eventId: 'u1', agentId: 'a', stage: 'production' };
    expect(await budgetService.settle(h.ctx, first, { actualMicroUsd: 40_000, usageEvent: ev })).toBe('settled');
    expect(await budgetService.settle(h.ctx, first, { actualMicroUsd: 40_000, usageEvent: ev })).toBe('already_settled');
    const after = (await budgetService.budgetSnapshot(h.ctx, new Date().toISOString().slice(0, 7)))[0]!;
    expect(after.spentMicroUsd).toBe(40_000);
    expect(after.reservedMicroUsd).toBe((ok.length - 1) * 100_000);
  });

  it('duplicate dispatch deliveries execute the approved action once (A19)', async () => {
    const { h } = await dynamoHarness({ queue: true });
    const s = await governedReleaseScenario(h);
    const run = await externalAgentRun(h, s.prodRoleArn, s.prodRoleId, 'ddb-2');
    const ap = await h.as('approver').get(`/api/v1/approvals/${run.approvalId}`);
    await h.as('approver').post(`/api/v1/approvals/${run.approvalId}/decision`, { decision: 'approve', payloadHash: ap.body.data.payloadHash });
    const msgs = h.ctx.collectingQueue!.drain('approvals');
    expect(msgs.length).toBe(1);
    const outcomes = await Promise.all([approvalService.dispatchApproval(h.ctx, run.approvalId!), approvalService.dispatchApproval(h.ctx, run.approvalId!), approvalService.dispatchApproval(h.ctx, run.approvalId!)]);
    expect(outcomes.filter((o) => o === 'dispatched').length).toBe(1);
    expect(outcomes.filter((o) => o === 'skipped').length).toBe(2);
  });

  it('fails closed when the authoritative store is unavailable (A26)', async () => {
    const { h, fake } = await dynamoHarness();
    const s = await governedReleaseScenario(h);
    fake.failNext = { name: 'ServiceUnavailableException' };
    const r = await h.role(s.prodRoleArn, s.prodRoleId).post('/agent/v1/runs', { idempotencyKey: 'down-1' });
    expect(r.status).toBe(503);
    expect(r.body.error.code).toBe('dependency_unavailable');
  });
});
