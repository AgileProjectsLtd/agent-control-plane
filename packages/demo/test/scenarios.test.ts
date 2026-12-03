// Interactive demo acceptance tests, executed locally against the
// in-memory store. They exercise the real product services through the demo entry point.
import { describe, expect, it } from 'vitest';
import { ROUTES } from '@acp/contracts';
import { reportingService } from '@acp/core';
import { scopePrefix, workspaceContext } from '../src/index';
import { browser, content, setup } from './helpers';

type B = ReturnType<typeof browser>;

async function start(b: B, role?: string) {
  const s = await b.post('/demo/v1/session');
  expect([200, 201]).toContain(s.status);
  if (role) expect((await b.put('/demo/v1/session/role', { role })).status).toBe(200);
}

async function run(b: B, clock: { advance(ms: number): void }, ticks: number, speed = 20) {
  await b.post('/demo/v1/simulation/control', { action: 'speed', speed });
  let events = 0;
  for (let i = 0; i < ticks; i++) {
    clock.advance(10_000);
    const t = await b.post('/demo/v1/simulation/tick');
    expect(t.status, JSON.stringify(t.body).slice(0, 300)).toBe(200);
    events += t.body.data.newEvents;
  }
  return events;
}

async function feed(b: B, limit = 200) {
  return (await b.get(`/demo/v1/events?limit=${limit}`)).body.data as Array<{ agentId: string; kind: string; summary: string; reason?: string; virtualAt: string }>;
}

async function editPolicy(b: B, transform: (md: string) => string) {
  const cur = await b.get('/api/v1/config/policy.enterprise-baseline');
  expect(cur.status).toBe(200);
  const up = await b.post('/api/v1/config/policy.enterprise-baseline/revisions', { markdown: transform(cur.body.data.markdown) });
  expect(up.status, JSON.stringify(up.body).slice(0, 400)).toBe(201);
  const act = await b.post('/api/v1/config/policy.enterprise-baseline/activate', { revision: up.body.data.meta.revision, expectedManifestRevision: cur.body.data.manifestRevision });
  expect(act.status, JSON.stringify(act.body).slice(0, 400)).toBe(200);
}

const addRules = (rules: string) => (md: string) => md.replace(/\nrules:\n/, `\nrules:\n${rules}`);

describe('demo roles and authorisation', () => {
  it('CEO cannot mutate policy, CFO cannot suspend, forbidden calls fail regardless of UI', async () => {
    const { app } = setup();
    const b = browser(app);
    await start(b);
    expect((await b.post('/api/v1/config/policy.enterprise-baseline/revisions', { markdown: 'x' })).status).toBe(403);
    await b.put('/demo/v1/session/role', { role: 'cfo' });
    expect((await b.post('/api/v1/agents/sales-proposal-assistant/suspend', { reason: 'test' })).status).toBe(403);
    expect((await b.get('/api/v1/users')).status).toBe(403);
    expect((await b.put('/demo/v1/session/role', { role: 'administrator' })).status).toBe(422);
    // Role switch keeps the workspace and is audited under the new fictional user.
    await b.put('/demo/v1/session/role', { role: 'compliance' });
    const audit = await b.get('/api/v1/audit?action=demo.role.switch');
    expect(audit.body.data.map((e: any) => e.actor.id)).toContain('demo-compliance');
    // Machine and deployment APIs do not exist in demo mode.
    expect((await b.post('/agent/v1/runs', { idempotencyKey: 'x' })).status).toBe(404);
    expect((await b.get('/deploy/v1/agents/x/releases/1/manifest')).status).toBe(404);
  });
  it('mutations need the CSRF token and an allowed origin; production routes contain no demo endpoints', async () => {
    const { app } = setup();
    const b = browser(app);
    await start(b, 'cto');
    const csrf = b.csrf;
    b.csrf = 'wrong';
    expect((await b.post('/api/v1/agents/sales-proposal-assistant/suspend', { reason: 'test' })).status).toBe(403);
    b.csrf = csrf;
    expect((await b.post('/api/v1/agents/sales-proposal-assistant/suspend', { reason: 'test' }, { origin: 'https://evil.example' })).status).toBe(403);
    expect(ROUTES.some((r) => r.path.startsWith('/demo/'))).toBe(false);
  });
});

describe('demo scenarios', () => {
  it('suspending the sales proposal agent blocks new runs (CTO)', async () => {
    const { app, clock } = setup();
    const b = browser(app);
    await start(b, 'cto');
    const before = (await b.get('/demo/v1/simulation')).body.data.virtualNow as string;
    const s = await b.post('/api/v1/agents/sales-proposal-assistant/suspend', { reason: 'Demo: investigating proposal quality' });
    expect(s.status).toBe(200);
    expect(s.body.data.notice).toMatch(/cannot terminate external runtimes/);
    await run(b, clock, 12);
    const ev = (await feed(b)).filter((e) => e.agentId === 'sales-proposal-assistant' && e.virtualAt >= before);
    expect(ev.some((e) => e.kind === 'run.started')).toBe(false);
    expect(ev.some((e) => e.reason === 'agent_suspended')).toBe(true);
    expect((await b.get('/api/v1/agents/sales-proposal-assistant')).body.data.state).toBe('suspended');
  });

  it('requiring approval for all outbound email queues the exact request; approval dispatches once, replay is refused', async () => {
    const { app, clock } = setup();
    const b = browser(app);
    await start(b, 'compliance');
    await editPolicy(b, addRules('  - id: approve-all-email\n    action: tool.invoke\n    match: {capability: external_email}\n    effect: require_approval\n    approverRole: approver\n'));
    await run(b, clock, 30);
    const queued = await b.get('/api/v1/approvals?state=pending&limit=100');
    const ar = queued.body.data.filter((a: any) => a.agentId === 'accounts-receivable');
    expect(ar.length).toBeGreaterThan(0);
    const first = ar[0];
    const ok = await b.post(`/api/v1/approvals/${first.approvalId}/decision`, { decision: 'approve', payloadHash: first.payloadHash, comment: 'fine' });
    expect(ok.status, JSON.stringify(ok.body).slice(0, 300)).toBe(200);
    expect((await b.post(`/api/v1/approvals/${first.approvalId}/decision`, { decision: 'approve', payloadHash: first.payloadHash })).body.error.code).toBe('approval_not_pending');
    if (ar[1]) expect((await b.post(`/api/v1/approvals/${ar[1].approvalId}/decision`, { decision: 'reject', payloadHash: ar[1].payloadHash })).status).toBe(200);
    await run(b, clock, 4);
    const ev = await feed(b, 200);
    const dispatched = ev.filter((e) => e.kind === 'action.approved_dispatch' && e.agentId === 'accounts-receivable');
    expect(dispatched.length).toBeGreaterThanOrEqual(1);
    if (ar[1]) expect(ev.some((e) => e.kind === 'action.rejected' && e.agentId === 'accounts-receivable')).toBe(true);
    // Tampered payload hash is refused.
    const another = (await b.get('/api/v1/approvals?state=pending&limit=100')).body.data[0];
    if (another) expect((await b.post(`/api/v1/approvals/${another.approvalId}/decision`, { decision: 'approve', payloadHash: 'f'.repeat(64) })).body.error.code).toBe('approval_payload_mismatch');
  }, 60_000);

  it('denying ERP writes keeps reads working and makes dependent steps fail with a policy reason', async () => {
    const { app, clock } = setup();
    const b = browser(app);
    await start(b, 'compliance');
    await editPolicy(b, addRules('  - id: deny-erp-write\n    action: tool.invoke\n    match: {toolId: erp-write}\n    effect: deny\n'));
    await run(b, clock, 30);
    const ev = (await feed(b, 200)).filter((e) => e.agentId === 'invoice-processing' || e.agentId === 'purchase-order-assistant');
    expect(ev.some((e) => e.kind === 'action.denied' && /erp-write/.test(e.summary) && e.reason === 'policy_denied')).toBe(true);
    expect(ev.some((e) => e.kind === 'action.allowed' && /erp-write/.test(e.summary))).toBe(false);
    expect(ev.some((e) => e.kind === 'action.allowed' && /erp-read/.test(e.summary))).toBe(true);
  }, 60_000);

  it('banning closed-weight models denies inference; only preconfigured fallbacks are used', async () => {
    const { app, clock } = setup();
    const b = browser(app);
    await start(b, 'compliance');
    await editPolicy(b, addRules('  - id: open-weights-only\n    action: model.invoke\n    match: {modelWeightAvailability: {notIn: [open]}}\n    effect: deny\n'));
    await run(b, clock, 30);
    const ev = await feed(b, 200);
    const profiles = new Map(content().profiles.map((p) => [p.agentId, p]));
    const denied = ev.filter((e) => e.kind === 'action.denied' && /^Model /.test(e.summary));
    expect(denied.length).toBeGreaterThan(0);
    for (const f of ev.filter((e) => e.kind === 'model.fallback')) expect(profiles.get(f.agentId)!.model.allowFallback).toBe(true);
    // No agent without an approved fallback reports a successful outcome after its model was denied.
    for (const d of denied) {
      const p = profiles.get(d.agentId)!;
      if (!p.model.allowFallback) expect(ev.some((e) => e.agentId === d.agentId && e.kind === 'model.fallback')).toBe(false);
    }
  }, 60_000);

  it('reducing the monthly budget denies further requests atomically (CFO)', async () => {
    const { app, clock } = setup();
    const b = browser(app);
    await start(b, 'cfo');
    const cur = await b.get('/api/v1/config/budgets');
    const md = (cur.body.data.markdown as string).replace(/organisationMonthlyLimitMicroUsd: \d+/, 'organisationMonthlyLimitMicroUsd: 1');
    const up = await b.post('/api/v1/config/budgets/revisions', { markdown: md });
    expect(up.status).toBe(201);
    expect((await b.post('/api/v1/config/budgets/activate', { revision: up.body.data.meta.revision, expectedManifestRevision: cur.body.data.manifestRevision })).status).toBe(200);
    await run(b, clock, 10);
    const ev = await feed(b, 200);
    expect(ev.some((e) => e.kind === 'budget.denied')).toBe(true);
    expect(ev.some((e) => e.kind === 'outcome.success')).toBe(false);
  }, 60_000);

  it('candidate release: CTO approves, simulated pipeline reports labelled evidence, CTO activates', async () => {
    const { app, clock } = setup();
    const b = browser(app);
    await start(b, 'cto');
    const versions = await b.get('/api/v1/agents/invoice-processing/versions');
    const cand = versions.body.data.find((v: any) => v.version === '1.1.0');
    expect(cand.state).toBe('submitted');
    expect((await b.post('/api/v1/agents/invoice-processing/versions/1.1.0/approve', { decision: 'approve', comment: 'evaluation acceptable' })).status).toBe(200);
    expect((await b.post('/api/v1/agents/invoice-processing/versions/1.1.0/activate')).status).toBe(409); // not yet deployed/verified
    await run(b, clock, 1);
    const v = (await b.get('/api/v1/agents/invoice-processing/versions/1.1.0')).body.data;
    expect(v.deployment.verified).toBe(true);
    expect(v.deployment.verificationMethod).toBe('simulated');
    expect((await b.post('/api/v1/agents/invoice-processing/versions/1.1.0/activate')).status).toBe(200);
    expect((await b.get('/api/v1/agents/invoice-processing')).body.data.activeVersion).toBe('1.1.0');
  }, 60_000);
});

describe('isolation, lifecycle and integrity', () => {
  it('two browser contexts are fully isolated across views, exports, audit and cursors', async () => {
    const { app, clock } = setup();
    const a = browser(app);
    const b = browser(app);
    await start(a, 'cto');
    await start(b, 'cto');
    expect((await a.post('/api/v1/agents/sales-proposal-assistant/suspend', { reason: 'A only' })).status).toBe(200);
    await a.put('/demo/v1/session/role', { role: 'compliance' });
    await editPolicy(a, addRules('  - id: deny-erp-write\n    action: tool.invoke\n    match: {toolId: erp-write}\n    effect: deny\n'));
    const pending = (await a.get('/api/v1/approvals?state=pending')).body.data;
    if (pending[0]) await a.post(`/api/v1/approvals/${pending[0].approvalId}/decision`, { decision: 'approve', payloadHash: pending[0].payloadHash });
    await run(a, clock, 3);
    // B still sees the baseline.
    expect((await b.get('/api/v1/agents/sales-proposal-assistant')).body.data.state).toBe('production_active');
    const bPolicy = (await b.get('/api/v1/config/policy.enterprise-baseline')).body.data;
    expect(bPolicy.manifestRevision).toBe(1);
    expect(bPolicy.data.rules.some((r: any) => r.id === 'deny-erp-write')).toBe(false);
    const aPolicy = (await a.get('/api/v1/config/policy.enterprise-baseline')).body.data;
    expect(aPolicy.data.rules.some((r: any) => r.id === 'deny-erp-write')).toBe(true);
    if (pending[0]) expect((await b.get(`/api/v1/approvals/${pending[0].approvalId}`)).body.data.state).toBe('pending');
    const bAudit = await b.get('/api/v1/audit?limit=200&from=2026-10-01&to=2026-12-31');
    expect(JSON.stringify(bAudit.body)).not.toContain('A only');
    const bExport = await b.get('/api/v1/config-export?format=json');
    const aExport = await a.get('/api/v1/config-export?format=json');
    const rev = (x: any) => x.body.data.find((d: any) => d.docId === 'policy.enterprise-baseline').revision;
    expect([rev(bExport), rev(aExport)]).toEqual([1, 2]);
    expect((await b.get('/demo/v1/events?limit=200')).body.data.some((e: any) => /suspended/.test(e.reason ?? ''))).toBe(false);
    // A's pagination cursor cannot be replayed in B.
    await a.put('/demo/v1/session/role', { role: 'cto' });
    let cursor: string | undefined;
    for (const id of ['customer-support-triage', 'sales-lead-qualification', 'it-service-desk', 'invoice-processing']) {
      cursor ??= (await a.get(`/api/v1/agents/${id}/runs?stage=production&limit=1`)).body.meta?.nextCursor;
    }
    expect(cursor).toBeTruthy();
    expect((await b.get(`/api/v1/agents/invoice-processing/runs?limit=1&cursor=${cursor}`)).status).toBe(422);
    // Spoofed identity headers are ignored; the role comes from the server-side session only.
    expect((await b.post('/api/v1/agents/sales-proposal-assistant/suspend', { reason: 'B suspends its own copy' }, { 'x-acp-dev-user': 'admin', 'x-acp-role': 'cto' })).status).toBe(200);
  }, 60_000);

  it('expired sessions are rejected on every route; reset creates a clean workspace', async () => {
    const { app, clock } = setup();
    const b = browser(app);
    await start(b, 'cto');
    await b.post('/api/v1/agents/sales-proposal-assistant/suspend', { reason: 'before reset' });
    const r = await b.post('/demo/v1/session/reset', { confirm: true });
    expect(r.status).toBe(200);
    expect((await b.get('/api/v1/agents/sales-proposal-assistant')).body.data.state).toBe('production_active');
    clock.advance(31 * 60_000);
    expect((await b.get('/api/v1/agents')).status).toBe(401);
    expect((await b.post('/demo/v1/simulation/tick')).status).toBe(401);
  });

  it('parallel ticks and retries never duplicate charges or outcomes', async () => {
    const { app, clock, store } = setup();
    const b = browser(app);
    await start(b);
    await b.post('/demo/v1/simulation/control', { action: 'speed', speed: 20 });
    clock.advance(10_000);
    const [t1, t2] = await Promise.all([b.post('/demo/v1/simulation/tick'), b.post('/demo/v1/simulation/tick')]);
    expect([t1.body.data.busy, t2.body.data.busy].filter(Boolean).length).toBe(1);
    const usage = Object.values(store.dump().ledger ?? []).filter((i: any) => i.pk.includes('#USAGE#'));
    const ids = usage.map((u: any) => u.eventId);
    expect(new Set(ids).size).toBe(ids.length);
    const outcomes = (store.dump().runs ?? []).filter((i: any) => /#RUN#/.test(i.pk) && /^OUTCOME#/.test(i.sk));
    expect(new Set(outcomes.map((o: any) => o.pk + o.sk)).size).toBe(outcomes.length);
  });

  it('dashboard totals reconcile to the workspace ledger; simulated IAM is never reported as verified', async () => {
    const { app, clock, store, blobs } = setup();
    const b = browser(app);
    await start(b, 'cto');
    await run(b, clock, 6);
    const st = (await b.get('/demo/v1/simulation')).body.data;
    // Locate this workspace's scope from its session-bound data (test-only introspection).
    const ws = (store.dump().registry ?? []).find((i: any) => i.pk.startsWith('DEMOWS#'))!;
    const ctx = workspaceContext({ store, blobs, log: { info() {}, warn() {}, error() {} }, prefix: scopePrefix(ws.workspaceId as string, ws.generation as number), virtualNow: new Date(st.virtualNow), people: content().people, release: { version: 't', sourceCommit: null } });
    const rec = await reportingService.reconcileDay(ctx, st.virtualNow.slice(0, 10));
    expect(rec.consistent).toBe(true);
    const agent = (await b.get('/api/v1/agents/invoice-processing')).body.data;
    expect(agent.coverage.overall).not.toBe('managed');
    expect(agent.coverage.limitations.join(' ')).toMatch(/simulated controller/);
  }, 60_000);

  it('uses only simulated adapters: no model, email, IAM or deployment calls can reach AWS', () => {
    const { store, blobs } = setup();
    const ctx = workspaceContext({ store, blobs, log: { info() {}, warn() {}, error() {} }, prefix: scopePrefix('a'.repeat(24), 1), virtualNow: new Date(), people: [], release: { version: 't', sourceCommit: null } });
    expect((ctx as unknown as Record<string, unknown>).models).toBeUndefined();
    expect(ctx.bedrockLogging).toBeUndefined();
    expect(ctx.email).toBeUndefined();
    expect(ctx.iam?.simulated).toBe(true);
    expect(ctx.deployments?.simulated).toBe(true);
    expect(ctx.directory?.simulated).toBe(true);
    expect(ctx.installation.demo).toBe(true);
  });

  it('enforces capacity, admission and the operator kill switch', async () => {
    const kill = { on: false };
    const { app } = setup({ limits: { maxActiveWorkspaces: 2 }, kill });
    expect((await browser(app).post('/demo/v1/session')).status).toBe(201);
    expect((await browser(app).post('/demo/v1/session')).status).toBe(201);
    expect((await browser(app).post('/demo/v1/session')).status).toBe(429);
    kill.on = true;
    const b = browser(app);
    expect((await b.post('/demo/v1/session')).status).toBe(503);
  });
});

describe('origin policy fails closed', () => {
  it('refuses browser mutations when no allowed origins are configured', async () => {
    const { InMemoryBlobStore, InMemoryTableStore, silentLogger } = await import('@acp/core');
    const { createDemoApp } = await import('../src/index');
    const app = createDemoApp({ store: new InMemoryTableStore(), blobs: new InMemoryBlobStore(), log: silentLogger, content: content(), release: { version: 't', sourceCommit: null }, allowedOrigins: [], secureCookies: true });
    const res = await app.handle({ method: 'POST', path: '/demo/v1/session', query: {}, headers: { origin: 'https://demo.example.org' }, rawBody: '{}' });
    expect(res.status).toBe(403);
  });
});
