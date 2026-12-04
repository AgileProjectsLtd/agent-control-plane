// Runs core flows through DynamoDbTableStore (command emulator for transactions).
import { describe, expect, it } from 'vitest';
import { budgetService, configService, importService, reportingService, seedFromDirectory, type TableStore } from '@acp/core';
import type { BudgetsDocument } from '@acp/contracts';
import { DynamoDbTableStore } from '../src/index';
import { FakeDocumentClient } from './fake-dynamodb';
import { createHarness, DEFAULTS_DIR } from '../../../scripts/local/harness';
import { registerActiveAgent } from '../../../scripts/local/scenario';

async function dynamoHarness() {
  const fake = new FakeDocumentClient();
  const h = await createHarness({ seed: false });
  (h.ctx as { store: TableStore }).store = new DynamoDbTableStore({ tablePrefix: 'acp-acp-', client: fake });
  await seedFromDirectory(h.ctx, DEFAULTS_DIR);
  return { h, fake };
}

const summary = (agentId: string, day: string, costMicroUsd: number): importService.DailySummaryImport => ({
  agentId,
  businessUnitId: 'finance',
  stage: 'production',
  day,
  source: 'external-import',
  runs: { started: 10, succeeded: 8, failed: 2, cancelled: 0, withIntervention: 1 },
  functional: { evaluated: 8, passed: 7 },
  business: { verified: 8, success: 5 },
  usage: { modelCalls: 20, inputTokens: 20_000, outputTokens: 4_000, costMicroUsd, modelRef: 'demo-model' },
});

describe('core services on DynamoDbTableStore', () => {
  it('seeding is idempotent and never overwrites customer edits', async () => {
    const { h, fake } = await dynamoHarness();
    const m1 = await configService.getManifest(h.ctx);
    const again = await seedFromDirectory(h.ctx, DEFAULTS_DIR);
    expect(again.seeded).toEqual([]);
    expect((await configService.getManifest(h.ctx))!.revision).toBe(m1!.revision);
    expect([...fake.tables.keys()]).toEqual(expect.arrayContaining(['acp-acp-audit', 'acp-acp-config']));
  });

  it('registers, activates, suspends and resumes an entry, recording each decision in the audit trail', async () => {
    const { h } = await dynamoHarness();
    const agentId = await registerActiveAgent(h);
    const active = await h.as('cto').get(`/api/v1/agents/${agentId}`);
    expect(active.body.data).toMatchObject({ state: 'active', coverage: 'declared' });
    const suspended = await h.as('cto').post(`/api/v1/agents/${agentId}/suspend`, { reason: 'supplier review' });
    expect(suspended.status, suspended.text).toBe(200);
    expect((await h.as('cto').get(`/api/v1/agents/${agentId}`)).body.data.state).toBe('suspended');
    expect((await h.as('cto').post(`/api/v1/agents/${agentId}/resume`)).status).toBe(200);
    expect((await h.as('cto').get(`/api/v1/agents/${agentId}`)).body.data.state).toBe('active');
    const audit = await h.as('cto').get(`/api/v1/audit?agentId=${agentId}`);
    expect(audit.body.data.map((e: { action: string }) => e.action)).toEqual(expect.arrayContaining(['agent.register', 'agent.activate', 'agent.suspend', 'agent.resume']));
  });

  it('imports a daily summary once (transaction), then aggregates it into the dashboards', async () => {
    const { h, fake } = await dynamoHarness();
    const agentId = await registerActiveAgent(h);
    const day = new Date(Date.now() - 86400_000).toISOString().slice(0, 10);
    expect(await importService.importDailySummary(h.ctx, summary(agentId, day, 0))).toBe('imported');
    expect(await importService.importDailySummary(h.ctx, summary(agentId, day, 0))).toBe('duplicate');
    expect(fake.calls).toContain('TransactWriteCommand');
    await reportingService.runAggregation(h.ctx, 3);
    const runs = await h.as('cto').get('/api/v1/metrics/run_count?period=last_7_days&groupBy=agent');
    expect(runs.status, runs.text).toBe(200);
    expect(JSON.stringify(runs.body.data)).toContain(agentId);
    expect((await h.as('cto').get(`/api/v1/agents/${agentId}`)).body.data.lastActivityDay).toBe(day);
  });

  it('concurrent spend records never lose an update', async () => {
    const { h } = await dynamoHarness();
    const budgets: BudgetsDocument = {
      kind: 'Budgets',
      schemaVersion: 1,
      organisationMonthlyLimitMicroUsd: 1_000_000,
      defaults: { production: { monthlyLimitMicroUsd: 500_000 }, sandbox: { monthlyLimitMicroUsd: 500_000 } },
    };
    const period = new Date().toISOString().slice(0, 7);
    for (let batch = 0; batch < 3; batch++) {
      await Promise.all(Array.from({ length: 4 }, () => budgetService.recordSpend(h.ctx, budgets, { agentId: 'a', stage: 'production' }, period, 10_000)));
    }
    expect(await budgetService.budgetSnapshot(h.ctx, period)).toEqual([{ agentId: 'a', stage: 'production', limitMicroUsd: 500_000, spentMicroUsd: 120_000 }]);
    expect(await budgetService.orgCounter(h.ctx, period)).toEqual({ limitMicroUsd: 1_000_000, spentMicroUsd: 120_000 });
  });

  it('fails closed when the authoritative store is unavailable', async () => {
    const { h, fake } = await dynamoHarness();
    const agentId = await registerActiveAgent(h);
    fake.failNext = { name: 'ServiceUnavailableException' };
    const r = await h.as('cto').get(`/api/v1/agents/${agentId}`);
    // The first read of every request is the active configuration (roles), so that is what reports the outage.
    expect(r.status).toBe(503);
    expect(r.body.error.code).toBe('config_unavailable');
    expect(r.body.error.retryable).toBe(true);
    expect((await h.as('cto').get(`/api/v1/agents/${agentId}`)).status).toBe(200);
  });
});
