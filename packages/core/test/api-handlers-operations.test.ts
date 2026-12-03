// SPDX-License-Identifier: Apache-2.0
// Route-handler tests for runs, approvals, reporting, benefits, audit and the machine/deployment
// APIs. Workloads are simulated assumed-role callers in-process: nothing here is AWS evidence.
import { beforeAll, describe, expect, it } from 'vitest';
import { addScopedUsers, benefitBody, createHarness, externalAgentRun, extraCard, governedReleaseScenario, type Harness } from './api-fixtures';
import type { ScenarioResult } from '../../../scripts/local/scenario';
import { reportingService } from '@acp/core';

const FIXED = new Date('2026-12-02T10:00:00Z');

interface World {
  h: Harness;
  s: ScenarioResult;
  run: { runId: string; approvalActionId?: string; approvalId?: string };
}

/** Production release with one external run, telemetry, an outcome and a pending approval; plus an ops agent. */
async function world(): Promise<World> {
  const h = await createHarness({ clock: { now: () => FIXED } });
  await addScopedUsers(h);
  const s = await governedReleaseScenario(h);
  const run = await externalAgentRun(h, s.prodRoleArn, s.prodRoleId, 'w1');
  const agent = h.role(s.prodRoleArn, s.prodRoleId);
  const hb = await agent.post(`/agent/v1/runs/${run.runId}/heartbeat`, { events: [{ eventId: 'ev-1', type: 'step', at: FIXED.toISOString(), attributes: { step: 'fetch' } }] });
  expect(hb.status, hb.text).toBe(202);
  const out = await agent.post(`/agent/v1/runs/${run.runId}/outcomes`, { outcomeId: 'oc-1', type: 'invoice_reviewed', success: true });
  expect(out.status, out.text).toBe(201);
  expect((await h.as('cto').post('/api/v1/agents', { markdown: extraCard('ops-bot', { businessUnitId: 'operations' }) })).status).toBe(201);
  return { h, s, run };
}

describe('runs', () => {
  let w: World;
  beforeAll(async () => {
    w = await world();
  });

  it('lists runs per stage with paging metadata', async () => {
    const prod = await w.h.as('cto').get('/api/v1/agents/invoice-review/runs');
    expect(prod.status).toBe(200);
    expect(prod.body.data.map((r: any) => r.runId)).toEqual([w.run.runId]);
    expect(prod.body.data[0]).toMatchObject({ agentId: 'invoice-review', stage: 'production' });
    expect(prod.body.meta.count).toBe(1);
    const sbx = await w.h.as('cto').get('/api/v1/agents/invoice-review/runs?stage=sandbox&limit=5');
    expect(sbx.status).toBe(200);
    expect(sbx.body.data).toEqual([]);
    expect((await w.h.as('cto').get('/api/v1/agents/invoice-review/runs?limit=500')).status).toBe(422);
    expect((await w.h.as('ops-cto').get('/api/v1/agents/invoice-review/runs')).status).toBe(404);
    expect((await w.h.as('ceo').get('/api/v1/agents/invoice-review/runs')).status).toBe(403);
  });

  it('shows run detail with actions, events and outcomes to agent writers', async () => {
    const r = await w.h.as('cto').get(`/api/v1/runs/${w.run.runId}`);
    expect(r.status).toBe(200);
    expect(r.body.data.run).toMatchObject({ runId: w.run.runId, agentId: 'invoice-review', stage: 'production' });
    const fixture = r.body.data.actions.find((a: any) => a.target === 'fixture-invoices');
    expect(fixture.status).toBe('succeeded');
    expect(fixture.result).toBeDefined();
    expect(r.body.data.events).toEqual([{ eventId: 'ev-1', type: 'step', at: FIXED.toISOString(), attributes: { step: 'fetch' }, selfReported: true }]);
    expect(r.body.data.outcomes).toEqual([expect.objectContaining({ outcomeId: 'oc-1', type: 'invoice_reviewed', success: true })]);
  });

  it('redacts tool results for readers who cannot write the agent', async () => {
    const r = await w.h.as('auditor').get(`/api/v1/runs/${w.run.runId}`);
    expect(r.status).toBe(200);
    expect(r.body.data.actions.length).toBeGreaterThan(0);
    for (const a of r.body.data.actions) expect(a).not.toHaveProperty('result');
  });

  it('returns 404 for unknown or out-of-scope runs', async () => {
    expect((await w.h.as('cto').get('/api/v1/runs/run_missing')).status).toBe(404);
    const scoped = await w.h.as('ops-cto').get(`/api/v1/runs/${w.run.runId}`);
    expect(scoped.status).toBe(404);
    expect(scoped.body.error.message).toBe('run not found');
  });
});

describe('approvals', () => {
  let w: World;
  beforeAll(async () => {
    w = await world();
  });

  it('lists the scoped inbox with payload visibility by role', async () => {
    const mine = await w.h.as('approver').get('/api/v1/approvals');
    expect(mine.status).toBe(200);
    expect(mine.body.data.map((a: any) => a.approvalId)).toEqual([w.run.approvalId]);
    expect(mine.body.data[0].payload.recipient).toBe('ap@example.org');
    expect(mine.body.data[0]).not.toHaveProperty('requester');
    // Compliance without the approver role still sees the exact payload.
    const auditor = await w.h.as('auditor').get('/api/v1/approvals?state=pending');
    expect(auditor.body.data[0].payload.recipient).toBe('ap@example.org');
    expect((await w.h.as('ops-approver').get('/api/v1/approvals')).body.data).toEqual([]);
    expect((await w.h.as('approver').get('/api/v1/approvals?agentId=ops-bot')).body.data).toEqual([]);
    expect((await w.h.as('approver').get('/api/v1/approvals?agentId=invoice-review&limit=1')).body.data).toHaveLength(1);
    expect((await w.h.as('approver').get('/api/v1/approvals?state=approved')).body.data).toEqual([]);
    expect((await w.h.as('cto').get('/api/v1/approvals')).status).toBe(403);
  });

  it('returns the exact action with decision capability and authority recheck', async () => {
    const id = w.run.approvalId!;
    const approver = await w.h.as('approver').get(`/api/v1/approvals/${id}`);
    expect(approver.status).toBe(200);
    expect(approver.body.data).toMatchObject({ approvalId: id, state: 'pending', canDecide: true, currentlyPermitted: { ok: true } });
    const auditor = await w.h.as('auditor').get(`/api/v1/approvals/${id}`);
    expect(auditor.status).toBe(200);
    expect(auditor.body.data.canDecide).toBe(false);
    expect(auditor.body.data.payload.subject).toBe('Invoice inv-1001 exceptions');
    expect((await w.h.as('ops-approver').get(`/api/v1/approvals/${id}`)).status).toBe(404);
    expect((await w.h.as('approver').get('/api/v1/approvals/apr_missing')).status).toBe(404);
    const dec = await w.h.as('approver').post(`/api/v1/approvals/${id}/decision`, { decision: 'reject', payloadHash: approver.body.data.payloadHash, comment: 'not now' });
    expect(dec.status, dec.text).toBe(200);
    const closed = await w.h.as('approver').get(`/api/v1/approvals/${id}`);
    expect(closed.body.data).toMatchObject({ state: 'rejected', canDecide: false, currentlyPermitted: null });
    expect((await w.h.as('approver').get('/api/v1/approvals?state=rejected')).body.data.map((a: any) => a.approvalId)).toEqual([id]);
  });
});

describe('dashboards, metrics and exports', () => {
  let w: World;
  beforeAll(async () => {
    w = await world();
    await reportingService.runAggregation(w.h.ctx);
  });

  it('serves role dashboards only to holders of the matching permission', async () => {
    const unknown = await w.h.as('cfo').get('/api/v1/dashboards/janitor');
    expect(unknown.status).toBe(404);
    expect(unknown.body.error.message).toBe('dashboard not found');
    const other = await w.h.as('cfo').get('/api/v1/dashboards/cto');
    expect(other.status).toBe(403);
    expect(other.body.error.message).toBe('missing permission dashboards.cto');
    const cfo = await w.h.as('cfo').get('/api/v1/dashboards/cfo');
    expect(cfo.status).toBe(200);
    expect(cfo.body.data).toMatchObject({ dashboardId: 'cfo', demo: expect.any(Boolean) });
    expect(cfo.body.data.widgets.length).toBeGreaterThan(0);
    const custom = await w.h.as('cto').get('/api/v1/dashboards/cto?from=2026-11-01&to=2026-12-02&stage=combined');
    expect(custom.body.data).toMatchObject({ stage: 'combined', period: { from: '2026-11-01', to: '2026-12-02', preset: 'custom' } });
    expect((await w.h.as('cto').get('/api/v1/dashboards/cto?preset=forever')).status).toBe(422);
    expect((await w.h.as('owner').get('/api/v1/dashboards/ceo')).status).toBe(403);
  });

  it('drills into a metric with any dashboard permission', async () => {
    const r = await w.h.as('cto').get('/api/v1/metrics/run_count?groupBy=agent&stage=production');
    expect(r.status).toBe(200);
    expect(r.body.data).toMatchObject({ groupBy: 'agent', stage: 'production', metric: { id: 'run_count' } });
    expect(r.body.data.total.value).toBe(1);
    const byAgent = Object.fromEntries(r.body.data.series.map((s: any) => [s.key, s.values[0].value]));
    expect(byAgent['invoice-review']).toBe(1);
    // The ops-scoped CTO sees only operations agents in the drill-down.
    const scoped = await w.h.as('ops-cto').get('/api/v1/metrics/run_count?groupBy=agent');
    expect(scoped.body.data.total.value).toBe(0);
    expect(scoped.body.data.series.map((s: any) => s.key)).not.toContain('invoice-review');
    expect((await w.h.as('cto').get('/api/v1/metrics/not_a_metric')).status).toBe(404);
    expect((await w.h.as('cto').get('/api/v1/metrics/run_count?groupBy=model')).status).toBe(422);
    const none = await w.h.as('owner').get('/api/v1/metrics/run_count');
    expect(none.status).toBe(403);
    expect(none.body.error.message).toBe('a dashboard permission is required');
  });

  it('exports dashboard metrics as CSV', async () => {
    const claims = { sub: 'cfo', username: 'cfo', token_use: 'access', groups: ['acp-cfo'] };
    const res = await w.h.handle({ method: 'GET', path: '/api/v1/metrics-export', query: { dashboard: 'cfo' }, headers: {}, claims });
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('text/csv; charset=utf-8');
    expect(res.headers['content-disposition']).toMatch(/^attachment; filename="acp-cfo-\d{4}-\d{2}-\d{2}-\d{4}-\d{2}-\d{2}\.csv"$/);
    expect(res.body.endsWith('\r\n')).toBe(true);
    expect(res.body.split('\r\n')[0]).toBe('dashboard,widget,group,metric,value,unit,complete,period_from,period_to,stage');
    expect(res.body).toContain('\r\ncfo,');
    expect((await w.h.as('cfo').get('/api/v1/metrics-export')).status).toBe(403);
    expect((await w.h.as('cfo').get('/api/v1/metrics-export?dashboard=cto')).status).toBe(403);
    expect((await w.h.as('cfo').get('/api/v1/metrics-export?dashboard=janitor')).status).toBe(403);
  });
});

describe('benefits', () => {
  let w: World;
  beforeAll(async () => {
    w = await world();
  });

  it('records, lists, validates and realises a benefit within scope', async () => {
    const owner = w.h.as('owner');
    const bad = await owner.post('/api/v1/agents/invoice-review/benefits', benefitBody('ref-bad', { type: 'magic' }));
    expect(bad.status).toBe(422);
    const created = await owner.post('/api/v1/agents/invoice-review/benefits', benefitBody('ref-1'));
    expect(created.status, created.text).toBe(201);
    const b = created.body.data;
    expect(b).toMatchObject({ agentId: 'invoice-review', businessUnitId: 'finance', state: 'claimed', amountMicroUsd: 20_000_000, monetary: true });
    expect((await owner.post('/api/v1/agents/invoice-review/benefits', benefitBody('ref-1'))).status).toBe(409);
    expect((await w.h.as('cto').post('/api/v1/agents/invoice-review/benefits', benefitBody('ref-2'))).status).toBe(403);

    const perAgent = await w.h.as('ceo').get('/api/v1/agents/invoice-review/benefits');
    expect(perAgent.body.data.map((x: any) => x.benefitId)).toEqual([b.benefitId]);
    expect((await w.h.as('ops-cto').get('/api/v1/agents/invoice-review/benefits')).status).toBe(404);

    const cfo = w.h.as('cfo');
    expect((await cfo.get('/api/v1/benefits')).body.data.map((x: any) => x.benefitId)).toEqual([b.benefitId]);
    expect((await cfo.get('/api/v1/benefits?state=claimed')).body.data).toHaveLength(1);
    expect((await cfo.get('/api/v1/benefits?state=validated')).body.data).toEqual([]);
    expect((await w.h.as('ops-cfo').get('/api/v1/benefits')).body.data).toEqual([]);
    expect((await w.h.as('ceo').get('/api/v1/benefits')).status).toBe(403);

    expect((await w.h.as('ops-cfo').post(`/api/v1/benefits/${b.benefitId}/validate`, { decision: 'approve' })).status).toBe(404);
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
});

describe('audit', () => {
  let w: World;
  beforeAll(async () => {
    w = await world();
  });

  it('validates date filters', async () => {
    for (const q of ['from=2026-1-01', 'to=yesterday', 'from=2026-12-01&to=12/02/2026']) {
      const r = await w.h.as('admin').get(`/api/v1/audit?${q}`);
      expect(r.status).toBe(422);
      expect(r.body.error.message).toBe('from/to must be YYYY-MM-DD');
    }
    expect((await w.h.as('owner').get('/api/v1/audit')).status).toBe(403);
  });

  it('shows everything to unscoped auditors and only in-scope agent events to scoped ones', async () => {
    const all = await w.h.as('admin').get('/api/v1/audit?limit=200');
    expect(all.status).toBe(200);
    const actions = new Set(all.body.data.map((e: any) => e.action));
    expect(actions.has('config.activate')).toBe(true);
    expect(actions.has('agent.register')).toBe(true);
    expect(all.body.data.some((e: any) => e.agentId === 'invoice-review')).toBe(true);
    const scoped = await w.h.as('ops-cto').get('/api/v1/audit?limit=200');
    expect(scoped.status).toBe(200);
    expect(scoped.body.data.length).toBeGreaterThan(0);
    expect(scoped.body.data.every((e: any) => e.agentId === 'ops-bot')).toBe(true);
  });

  it('filters by agent and action and pages with a cursor', async () => {
    const byAgent = await w.h.as('cto').get('/api/v1/audit?agentId=ops-bot&from=2026-12-02&to=2026-12-02');
    expect(byAgent.body.data.map((e: any) => e.action)).toEqual(['agent.register']);
    const byAction = await w.h.as('cto').get('/api/v1/audit?action=agent.register');
    expect(byAction.body.data.map((e: any) => e.agentId).sort()).toEqual(['invoice-review', 'ops-bot']);
    const p1 = await w.h.as('cto').get('/api/v1/audit?limit=2');
    expect(p1.body.data).toHaveLength(2);
    expect(p1.body.meta.count).toBe(2);
    expect(typeof p1.body.meta.nextCursor).toBe('string');
    const p2 = await w.h.as('cto').get(`/api/v1/audit?limit=2&cursor=${p1.body.meta.nextCursor}`);
    expect(p2.body.data).toHaveLength(2);
    const firstIds = new Set(p1.body.data.map((e: any) => e.eventId));
    expect(p2.body.data.some((e: any) => firstIds.has(e.eventId))).toBe(false);
    // An empty window returns no events and no cursor.
    const empty = await w.h.as('cto').get('/api/v1/audit?from=2020-01-01&to=2020-01-02');
    expect(empty.body.data).toEqual([]);
    expect(empty.body.meta.nextCursor).toBeUndefined();
  });

  it('exports scoped audit events as CSV', async () => {
    const claims = (sub: string, groups: string[]) => ({ sub, username: sub, token_use: 'access', groups });
    const res = await w.h.handle({ method: 'GET', path: '/api/v1/audit-export', query: { agentId: 'ops-bot' }, headers: {}, claims: claims('compliance', ['acp-compliance']) });
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('text/csv; charset=utf-8');
    expect(res.headers['content-disposition']).toBe('attachment; filename="acp-audit.csv"');
    const lines = res.body.trim().split('\r\n');
    expect(lines[0]).toBe('eventId,at,actorType,actorId,action,targetType,targetId,outcome,reason,agentId,stage,beforeHash,afterHash,policyRevision');
    expect(lines).toHaveLength(2);
    expect(lines[1]).toContain(',human,cto,agent.register,agent,ops-bot,success,');
    const scoped = await w.h.handle({ method: 'GET', path: '/api/v1/audit-export', query: {}, headers: {}, claims: claims('ops-cto', ['acp-ops-cto']) });
    const rows = scoped.body.trim().split('\r\n').slice(1);
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((l) => l.includes(',ops-bot,'))).toBe(true);
    const bad = await w.h.handle({ method: 'GET', path: '/api/v1/audit-export', query: { from: 'bad' }, headers: {}, claims: claims('admin', ['acp-administrators']) });
    expect(bad.status).toBe(422);
  });
});

describe('machine and deployment APIs', () => {
  let w: World;
  beforeAll(async () => {
    w = await world();
  });

  it('returns the approved configuration for the bound agent and stage', async () => {
    const r = await w.h.role(w.s.prodRoleArn, w.s.prodRoleId).get('/agent/v1/config');
    expect(r.status, r.text).toBe(200);
    expect(r.body.data).toMatchObject({ agentId: 'invoice-review', stage: 'production', releaseId: w.s.releaseId });
    expect(r.body.data.models).toEqual([{ id: 'demo-model', provider: 'synthetic-demo', maxOutputTokens: 1024, enabled: true }]);
    expect(r.body.data.tools.map((t: any) => t.id)).toEqual(['fixture-invoices', 'draft-email', 'simulated-email', 'record-write']);
    expect(r.body.data.tools[0]).toEqual({ id: 'fixture-invoices', adapter: 'fixture-read', capability: 'read_only', inputSchemaRef: 'fixture-read-input' });
    expect(typeof r.body.data.configRevision).toBe('number');
    expect(r.body.data.limits).toBeDefined();
  });

  it('reports no release and no grants when nothing is eligible yet', async () => {
    const applied = await w.h.as('admin').post('/api/v1/agents/ops-bot/permissions/apply', { stage: 'sandbox', mode: 'create' });
    expect(applied.status, applied.text).toBe(202);
    const b = applied.body.data.binding;
    const r = await w.h.role(b.roleArn, b.roleId).get('/agent/v1/config');
    expect(r.status, r.text).toBe(200);
    expect(r.body.data).toMatchObject({ agentId: 'ops-bot', stage: 'sandbox', releaseId: null, models: [], tools: [] });
    const stranger = await w.h.role('arn:aws:iam::111111111111:role/unbound-role', 'AROAOTHER00000000001').get('/agent/v1/config');
    expect(stranger.status).toBe(403);
    expect(stranger.body.error.code).toBe('unregistered_principal');
  });

  it('replays idempotent tool results, including stored denials', async () => {
    const agent = w.h.role(w.s.prodRoleArn, w.s.prodRoleId);
    const again = await agent.post(`/agent/v1/runs/${w.run.runId}/tools/fixture-invoices`, { input: { resourceId: 'inv-1001' }, idempotencyKey: 'w1:fixture' });
    expect(again.status).toBe(200);
    expect(again.body.meta).toEqual({ replayed: true });
    const denied = await agent.post(`/agent/v1/runs/${w.run.runId}/tools/record-write`, { input: { recordId: 'inv-1001', fields: { paid: true } }, idempotencyKey: 'w1:write' });
    expect(denied.status).toBe(403);
    expect(denied.body.error).toMatchObject({ code: 'policy_denied', retryable: false });
    const replayRun = await agent.post('/agent/v1/runs', { idempotencyKey: 'w1:run' });
    expect(replayRun.status).toBe(200);
    expect(replayRun.body.meta).toEqual({ replayed: true });
    expect(replayRun.body.data.runId).toBe(w.run.runId);
  });

  it('accepts a heartbeat without events', async () => {
    const r = await w.h.role(w.s.prodRoleArn, w.s.prodRoleId).post(`/agent/v1/runs/${w.run.runId}/heartbeat`);
    expect(r.status).toBe(202);
    expect(r.body.data).toEqual({ accepted: 0 });
  });

  it('refuses deployment routes to identities that are not the bound deployer', async () => {
    const r = await w.h.role(w.s.prodRoleArn, w.s.prodRoleId).get('/deploy/v1/agents/invoice-review/releases/1.0.0/manifest');
    expect(r.status).toBe(403);
    expect(r.body.error.code).toBe('unregistered_principal');
    const anon = await w.h.handle({ method: 'GET', path: '/deploy/v1/agents/invoice-review/releases/1.0.0/manifest', query: {}, headers: {} });
    expect(anon.status).toBe(401);
    expect(JSON.parse(anon.body).error.message).toBe('AWS SigV4 workload authentication required');
  });
});
