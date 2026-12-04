// SPDX-License-Identifier: Apache-2.0
// Route-handler tests for dashboards, metric drill-down, exports, benefits and audit, over activity
// recorded as daily summaries (in-process, in-memory store: nothing here is AWS evidence).
import { beforeAll, describe, expect, it } from 'vitest';
import { importService, reportingService } from '@acp/core';
import { addScopedUsers, agentCardMarkdown, benefitBody, createHarness, registerActiveAgent, summary, type Harness } from './api-fixtures';

const FIXED = new Date('2026-12-02T10:00:00Z');

/**
 * An active finance agent with two recorded days (one in the previous month), a draft operations
 * agent with one recorded day, and rollups computed for the period.
 */
async function world(): Promise<Harness> {
  const h = await createHarness({ clock: { now: () => FIXED } });
  await addScopedUsers(h);
  await registerActiveAgent(h);
  const ops = await h.as('cto').post('/api/v1/agents', { markdown: agentCardMarkdown({ id: 'ops-bot', businessUnitId: 'operations', businessOwner: 'cto', technicalOwner: 'cto' }) });
  expect(ops.status, ops.text).toBe(201);
  await importService.importDailySummary(h.ctx, summary('invoice-review', '2026-11-30'));
  await importService.importDailySummary(h.ctx, summary('invoice-review', '2026-12-01'));
  await importService.importDailySummary(
    h.ctx,
    summary('ops-bot', '2026-12-01', {
      businessUnitId: 'operations',
      runs: { started: 5, succeeded: 5, failed: 0, cancelled: 0, withIntervention: 0 },
      functional: { evaluated: 5, passed: 5 },
      business: { verified: 0, success: 0 },
      usage: { modelCalls: 5, inputTokens: 500, outputTokens: 100, costMicroUsd: 100_000, modelRef: 'demo-model' },
    }),
  );
  await reportingService.runAggregation(h.ctx, 5);
  return h;
}

const kpi = (dashboard: any, metric: string) => dashboard.widgets.find((w: any) => w.type === 'kpi' && w.metrics[0] === metric).values[0];

describe('dashboards, metrics and exports', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await world();
  });

  it('serves role dashboards only to holders of the matching permission', async () => {
    const unknown = await h.as('cfo').get('/api/v1/dashboards/janitor');
    expect(unknown.status).toBe(404);
    expect(unknown.body.error.message).toBe('dashboard not found');
    const other = await h.as('cfo').get('/api/v1/dashboards/cto');
    expect(other.status).toBe(403);
    expect(other.body.error.message).toBe('missing permission dashboards.cto');
    const cfo = await h.as('cfo').get('/api/v1/dashboards/cfo');
    expect(cfo.status).toBe(200);
    expect(cfo.body.data).toMatchObject({ dashboardId: 'cfo', stage: 'production', demo: false, freshness: { computedAt: FIXED.toISOString(), stale: false } });
    expect(kpi(cfo.body.data, 'model_cost_usd')).toMatchObject({ value: 600_000, unit: 'micro_usd', complete: true });
    const custom = await h.as('cto').get('/api/v1/dashboards/cto?from=2026-11-01&to=2026-12-02&stage=combined');
    expect(custom.body.data).toMatchObject({ stage: 'combined', period: { from: '2026-11-01', to: '2026-12-02', preset: 'custom' } });
    expect((await h.as('cto').get('/api/v1/dashboards/cto?preset=forever')).status).toBe(422);
    expect((await h.as('cto').get('/api/v1/dashboards/cto?stage=staging')).status).toBe(422);
    expect((await h.as('cto').get('/api/v1/dashboards/cto?from=2026-11-01&to=tomorrow')).status).toBe(422);
    expect((await h.as('owner').get('/api/v1/dashboards/ceo')).status).toBe(403);
  });

  it('computes register and activity figures from recorded summaries', async () => {
    const cto = (await h.as('cto').get('/api/v1/dashboards/cto?preset=last_30_days')).body.data;
    expect(kpi(cto, 'active_production_agents').value).toBe(1);
    expect(kpi(cto, 'draft_agents').value).toBe(1);
    expect(kpi(cto, 'suspended_agents').value).toBe(0);
    // 21 succeeded of 23 finished (cancelled runs are excluded).
    expect(kpi(cto, 'technical_success_rate')).toMatchObject({ value: 91.3, note: '2 cancelled runs excluded' });
    const compliance = (await h.as('compliance').get('/api/v1/dashboards/compliance')).body.data;
    // Nothing is connected to a provider, so connected coverage is zero of two registered agents.
    expect(kpi(compliance, 'compliance_coverage').value).toBe(0);
    expect(kpi(compliance, 'human_intervention_rate').value).toBe(16);
    expect(compliance.completeness.notes[0]).toMatch(/recorded daily summaries/);
    expect(compliance.completeness.notes.join(' ')).not.toMatch(/synthetic/i);
    expect(compliance.completeness.benefitDataAvailable).toBe(false);
    for (const w of compliance.widgets) expect(typeof w.alternativeText).toBe('string');
  });

  it('counts only current-month spend towards budget utilisation', async () => {
    const r = await h.as('cfo').get('/api/v1/metrics/budget_utilisation?groupBy=agent');
    expect(r.status, r.text).toBe(200);
    // 350,000 recorded in December against two 10 USD limits; the November day is not in this period.
    expect(r.body.data.total.value).toBe(1.75);
    const byAgent = Object.fromEntries(r.body.data.series.map((s: any) => [s.key, s.values[0].value]));
    expect(byAgent).toEqual({ 'invoice-review': 2.5, 'ops-bot': 1 });
  });

  it('drills into a metric with any dashboard permission, within the caller scope', async () => {
    const r = await h.as('cto').get('/api/v1/metrics/run_count?groupBy=agent&stage=production');
    expect(r.status).toBe(200);
    expect(r.body.data).toMatchObject({ groupBy: 'agent', stage: 'production', metric: { id: 'run_count' }, period: { from: '2026-11-03', to: '2026-12-02' } });
    expect(r.body.data.total.value).toBe(25);
    const byAgent = Object.fromEntries(r.body.data.series.map((s: any) => [s.key, s.values[0].value]));
    expect(byAgent).toEqual({ 'invoice-review': 20, 'ops-bot': 5 });
    const byDay = await h.as('cto').get('/api/v1/metrics/run_count?groupBy=day&preset=last_7_days');
    expect(Object.fromEntries(byDay.body.data.series.map((s: any) => [s.key, s.values[0].value]))).toEqual({ '2026-11-30': 10, '2026-12-01': 15 });
    const byModel = await h.as('cfo').get('/api/v1/metrics/model_cost_usd?groupBy=model');
    expect(byModel.body.data.series).toEqual([{ key: 'demo-model', values: [expect.objectContaining({ metric: 'model_cost_usd', value: 600_000 })] }]);
    expect((await h.as('cto').get('/api/v1/metrics/run_count?stage=sandbox')).body.data.total.value).toBe(0);
    // The ops-scoped CTO sees only operations agents in the drill-down.
    const scoped = await h.as('ops-cto').get('/api/v1/metrics/run_count?groupBy=agent');
    expect(scoped.body.data.total.value).toBe(5);
    expect(scoped.body.data.series.map((s: any) => s.key)).toEqual(['ops-bot']);
    expect((await h.as('cto').get('/api/v1/metrics/not_a_metric')).status).toBe(404);
    expect((await h.as('cto').get('/api/v1/metrics/run_count?groupBy=model')).status).toBe(422);
    expect((await h.as('cto').get('/api/v1/metrics/run_count?groupBy=reason')).status).toBe(422);
    expect((await h.as('cto').get('/api/v1/metrics/run_count?preset=forever')).status).toBe(422);
    const none = await h.as('owner').get('/api/v1/metrics/run_count');
    expect(none.status).toBe(403);
    expect(none.body.error.message).toBe('a dashboard permission is required');
  });

  it('exports dashboard metrics as CSV', async () => {
    const claims = { sub: 'cfo', username: 'cfo', token_use: 'access', groups: ['acp-cfo'] };
    const res = await h.handle({ method: 'GET', path: '/api/v1/metrics-export', query: { dashboard: 'cfo' }, headers: {}, claims });
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('text/csv; charset=utf-8');
    expect(res.headers['content-disposition']).toBe('attachment; filename="acp-cfo-2026-11-03-2026-12-02.csv"');
    expect(res.body.endsWith('\r\n')).toBe(true);
    const lines = res.body.split('\r\n');
    expect(lines[0]).toBe('dashboard,widget,group,metric,value,unit,complete,period_from,period_to,stage');
    expect(lines).toContain('cfo,AI running cost (recorded),,model_cost_usd,600000,micro_usd,true,2026-11-03,2026-12-02,production');
    expect(lines).toContain('cfo,Validated benefit,,verified_gross_benefit_usd,N/A,micro_usd,true,2026-11-03,2026-12-02,production');
    expect((await h.as('cfo').get('/api/v1/metrics-export')).status).toBe(403);
    expect((await h.as('cfo').get('/api/v1/metrics-export?dashboard=cto')).status).toBe(403);
    expect((await h.as('cfo').get('/api/v1/metrics-export?dashboard=janitor')).status).toBe(403);
  });
});

describe('benefits', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await world();
  });

  it('records, lists, validates and realises a benefit within scope', async () => {
    const owner = h.as('owner');
    const bad = await owner.post('/api/v1/agents/invoice-review/benefits', benefitBody('ref-bad', { type: 'magic' }));
    expect(bad.status).toBe(422);
    const created = await owner.post('/api/v1/agents/invoice-review/benefits', benefitBody('ref-1'));
    expect(created.status, created.text).toBe(201);
    const b = created.body.data;
    expect(b).toMatchObject({ agentId: 'invoice-review', businessUnitId: 'finance', state: 'claimed', amountMicroUsd: 20_000_000, monetary: true });
    expect((await owner.post('/api/v1/agents/invoice-review/benefits', benefitBody('ref-1'))).status).toBe(409);
    expect((await h.as('cto').post('/api/v1/agents/invoice-review/benefits', benefitBody('ref-2'))).status).toBe(403);
    // Owners enter evidence only for entries that name them.
    expect((await owner.post('/api/v1/agents/ops-bot/benefits', benefitBody('ref-3'))).status).toBe(404);

    const perAgent = await h.as('ceo').get('/api/v1/agents/invoice-review/benefits');
    expect(perAgent.body.data.map((x: any) => x.benefitId)).toEqual([b.benefitId]);
    expect((await h.as('ops-cto').get('/api/v1/agents/invoice-review/benefits')).status).toBe(404);

    const cfo = h.as('cfo');
    expect((await cfo.get('/api/v1/benefits')).body.data.map((x: any) => x.benefitId)).toEqual([b.benefitId]);
    expect((await cfo.get('/api/v1/benefits?state=claimed')).body.data).toHaveLength(1);
    expect((await cfo.get('/api/v1/benefits?state=validated')).body.data).toEqual([]);
    expect((await h.as('ops-cfo').get('/api/v1/benefits')).body.data).toEqual([]);
    expect((await h.as('ceo').get('/api/v1/benefits')).status).toBe(403);

    expect((await h.as('ops-cfo').post(`/api/v1/benefits/${b.benefitId}/validate`, { decision: 'approve' })).status).toBe(404);
    expect((await cfo.post(`/api/v1/benefits/${b.benefitId}/validate`, { decision: 'maybe' })).status).toBe(422);
    expect((await cfo.post(`/api/v1/benefits/${b.benefitId}/realise`, {})).status).toBe(409);
    const v = await cfo.post(`/api/v1/benefits/${b.benefitId}/validate`, { decision: 'approve', comment: 'checked' });
    expect(v.status, v.text).toBe(200);
    expect(v.body.data).toMatchObject({ state: 'validated', validation: { by: 'cfo', decision: 'approve' } });
    expect((await cfo.get('/api/v1/benefits?state=validated')).body.data).toHaveLength(1);
    const real = await cfo.post(`/api/v1/benefits/${b.benefitId}/realise`, { comment: 'booked' });
    expect(real.status).toBe(200);
    expect(real.body.data).toMatchObject({ state: 'realised', realisation: { by: 'cfo', comment: 'booked' } });
    expect((await cfo.post(`/api/v1/benefits/${b.benefitId}/realise`, {})).status).toBe(409);
    expect((await cfo.post('/api/v1/benefits/ben_missing/validate', { decision: 'approve' })).status).toBe(404);
  });

  it('shows a validated benefit against recorded cost on the CFO dashboard', async () => {
    const cfo = (await h.as('cfo').get('/api/v1/dashboards/cfo')).body.data;
    expect(cfo.completeness.benefitDataAvailable).toBe(true);
    expect(kpi(cfo, 'verified_gross_benefit_usd').value).toBe(20_000_000);
    // (20,000,000 - 600,000) / 600,000; provisional while fewer than seven days are recorded.
    expect(kpi(cfo, 'operating_roi')).toMatchObject({ value: 3233.33, provisional: true });
  });
});

describe('audit', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await world();
  });

  it('validates date filters', async () => {
    for (const q of ['from=2026-1-01', 'to=yesterday', 'from=2026-12-01&to=12/02/2026']) {
      const r = await h.as('admin').get(`/api/v1/audit?${q}`);
      expect(r.status).toBe(422);
      expect(r.body.error.message).toBe('from/to must be YYYY-MM-DD');
    }
    expect((await h.as('owner').get('/api/v1/audit')).status).toBe(403);
  });

  it('shows everything to unscoped auditors and only in-scope agent events to scoped ones', async () => {
    const all = await h.as('admin').get('/api/v1/audit?limit=200');
    expect(all.status).toBe(200);
    const actions = new Set(all.body.data.map((e: any) => e.action));
    for (const a of ['config.activate', 'agent.register', 'agent.activate', 'activity.import']) expect(actions.has(a), a).toBe(true);
    expect(all.body.data.some((e: any) => e.agentId === 'invoice-review')).toBe(true);
    const scoped = await h.as('ops-cto').get('/api/v1/audit?limit=200');
    expect(scoped.status).toBe(200);
    expect(scoped.body.data.length).toBeGreaterThan(0);
    expect(scoped.body.data.every((e: any) => e.agentId === 'ops-bot')).toBe(true);
  });

  it('records imported activity as a system event with its source and day', async () => {
    const r = await h.as('cto').get('/api/v1/audit?agentId=ops-bot&action=activity.import');
    expect(r.body.data).toEqual([expect.objectContaining({ actor: { type: 'system', id: 'system' }, target: { type: 'agent', id: 'ops-bot' }, stage: 'production', outcome: 'success' })]);
    expect(r.body.data[0].details).toMatchObject({ day: '2026-12-01' });
  });

  it('filters by agent and action and pages with a cursor', async () => {
    const byAgent = await h.as('cto').get('/api/v1/audit?agentId=ops-bot&from=2026-12-02&to=2026-12-02');
    expect(byAgent.body.data.map((e: any) => e.action).sort()).toEqual(['activity.import', 'agent.register']);
    const byAction = await h.as('cto').get('/api/v1/audit?action=agent.register');
    expect(byAction.body.data.map((e: any) => e.agentId).sort()).toEqual(['invoice-review', 'ops-bot']);
    const p1 = await h.as('cto').get('/api/v1/audit?limit=2');
    expect(p1.body.data).toHaveLength(2);
    expect(p1.body.meta.count).toBe(2);
    expect(typeof p1.body.meta.nextCursor).toBe('string');
    const p2 = await h.as('cto').get(`/api/v1/audit?limit=2&cursor=${p1.body.meta.nextCursor}`);
    expect(p2.body.data).toHaveLength(2);
    const firstIds = new Set(p1.body.data.map((e: any) => e.eventId));
    expect(p2.body.data.some((e: any) => firstIds.has(e.eventId))).toBe(false);
    // An empty window returns no events and no cursor.
    const empty = await h.as('cto').get('/api/v1/audit?from=2020-01-01&to=2020-01-02');
    expect(empty.body.data).toEqual([]);
    expect(empty.body.meta.nextCursor).toBeUndefined();
  });

  it('exports scoped audit events as CSV', async () => {
    const claims = (sub: string, groups: string[]) => ({ sub, username: sub, token_use: 'access', groups });
    const res = await h.handle({ method: 'GET', path: '/api/v1/audit-export', query: { agentId: 'ops-bot', action: 'agent.register' }, headers: {}, claims: claims('compliance', ['acp-compliance']) });
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('text/csv; charset=utf-8');
    expect(res.headers['content-disposition']).toBe('attachment; filename="acp-audit.csv"');
    const lines = res.body.trim().split('\r\n');
    expect(lines[0]).toBe('eventId,at,actorType,actorId,action,targetType,targetId,outcome,reason,agentId,stage,beforeHash,afterHash,configRevision');
    expect(lines).toHaveLength(2);
    expect(lines[1]).toContain(',human,cto,agent.register,agent,ops-bot,success,');
    const scoped = await h.handle({ method: 'GET', path: '/api/v1/audit-export', query: {}, headers: {}, claims: claims('ops-cto', ['acp-ops-cto']) });
    const rows = scoped.body.trim().split('\r\n').slice(1);
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((l) => l.includes(',ops-bot,'))).toBe(true);
    const bad = await h.handle({ method: 'GET', path: '/api/v1/audit-export', query: { from: 'bad' }, headers: {}, claims: claims('admin', ['acp-administrators']) });
    expect(bad.status).toBe(422);
  });
});
