// SPDX-License-Identifier: Apache-2.0
// The demo entry point: sessions, acting as one of the fictional people, the product API behind it, what the demo
// refuses, and how it behaves when things go wrong.
import { describe, expect, it } from 'vitest';
import { DEMO_ROLES, ROLE_DEFINITIONS, ROUTES, routeKey } from '@acp/contracts';
import { InMemoryBlobStore, InMemoryTableStore } from '@acp/core';
import { DEMO_REFUSED, createDemoApp, normaliseCookiePath, type DemoApp } from '../src/index';
import { browser, content, setup } from './helpers';

const ORIGIN = 'https://demo.example.org';

class ExplodingStore extends InMemoryTableStore {
  explode = false;
  override async get(table: Parameters<InMemoryTableStore['get']>[0], pk: string, sk: string) {
    if (this.explode && pk.startsWith('DEMOSESSION#')) throw new TypeError('unexpected storage shape');
    return super.get(table, pk, sk);
  }
}

function makeApp(opts: { limits?: Record<string, number>; secureCookies?: boolean } = {}) {
  const store = new ExplodingStore();
  const errors: Array<{ msg: string; fields?: Record<string, unknown> }> = [];
  const kill = { on: false };
  const clock = { t: Date.parse('2026-12-02T10:00:00Z') };
  const app: DemoApp = createDemoApp({
    store,
    blobs: new InMemoryBlobStore(),
    log: { info() {}, warn() {}, error: (msg, fields) => void errors.push({ msg, fields }) },
    content: content(),
    release: { version: '0.1.0-test', sourceCommit: null },
    allowedOrigins: [ORIGIN],
    secureCookies: opts.secureCookies ?? false,
    killSwitch: async () => kill.on,
    limits: opts.limits as never,
    now: () => new Date(clock.t),
  });
  return { app, store, errors, kill, clock };
}

const raw = (app: DemoApp, method: string, path: string, headers: Record<string, string> = {}, rawBody?: string, query: Record<string, string> = {}) =>
  app.handle({ method, path, query, headers, rawBody, requestId: 'req-test' });

describe('demo gateway', () => {
  const env = makeApp();

  it('serves only known routes, with the caller request id', async () => {
    for (const [method, path] of [
      ['GET', '/demo/v1/nope'],
      ['PATCH', '/demo/v1/session'],
      ['GET', '/'],
      ['GET', '/api/v2/use-cases'],
      ['GET', '/api/v1/not-a-route'],
      ['DELETE', '/api/v1/use-cases'],
      ['POST', '/api/v1/config/documents'],
      ['POST', '/agent/v1/runs'],
      ['GET', '/demo/v1/simulation'],
      ['POST', '/demo/v1/simulation/tick'],
    ]) {
      const res = await raw(env.app, method!, path!);
      expect(res.status, `${method} ${path}`).toBe(404);
      expect(JSON.parse(res.body).error).toMatchObject({ code: 'not_found', requestId: 'req-test' });
      expect(res.headers['cache-control']).toBe('no-store');
    }
  });

  it('generates a request id when none is supplied', async () => {
    const res = await env.app.handle({ method: 'GET', path: '/nowhere', query: {}, headers: {} });
    expect(JSON.parse(res.body).error.requestId).toMatch(/^demo-[0-9a-z]+$/);
  });

  it('rejects oversize and non-JSON bodies on demo routes', async () => {
    const big = await raw(env.app, 'POST', '/demo/v1/session', {}, JSON.stringify({ pad: 'x'.repeat(5000) }));
    expect(big.status).toBe(413);
    expect(JSON.parse(big.body).error.code).toBe('payload_too_large');
    const bad = await raw(env.app, 'POST', '/demo/v1/session', {}, '{not json');
    expect(bad.status).toBe(422);
    expect(JSON.parse(bad.body).error.message).toBe('request body must be JSON');
  });

  it('requires a session for demo and API routes and clears stale cookies', async () => {
    for (const [method, path] of [
      ['GET', '/demo/v1/session'],
      ['DELETE', '/demo/v1/session'],
      ['GET', '/api/v1/use-cases'],
      ['GET', '/api/v1/me'],
    ]) {
      const res = await raw(env.app, method!, path!, { cookie: 'acp_demo=not-a-real-token-but-long-enough-to-look-plausible-xx' });
      expect(res.status, path).toBe(401);
      expect(JSON.parse(res.body).error).toMatchObject({ code: 'unauthenticated', message: 'No active demo session. Start a new demo.' });
      expect(res.cookies).toEqual(['acp_demo=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0']);
    }
  });

  it('allows non-browser mutations without an Origin header but refuses foreign origins', async () => {
    const res = await raw(env.app, 'POST', '/demo/v1/session/reset', {}, '{"confirm":true}');
    expect(res.status).toBe(401);
    const evil = await raw(env.app, 'DELETE', '/demo/v1/session', { origin: 'https://evil.example' });
    expect(evil.status).toBe(403);
    expect(JSON.parse(evil.body).error.message).toBe('cross-origin request refused');
    expect((await raw(env.app, 'GET', '/demo/v1/session', { origin: 'https://evil.example' })).status).toBe(401);
  });

  it('runs the session lifecycle: start, resume, act as someone else, start fresh and end', async () => {
    const b = browser(env.app);
    const created = await b.post('/demo/v1/session');
    expect(created.status).toBe(201);
    expect(created.cookies[0]).not.toMatch(/Secure/);
    expect(created.body.data).toMatchObject({
      role: 'ceo',
      roleLabel: 'Chief executive',
      actor: { userId: 'demo-ceo', displayName: 'Helen Marsh', title: 'Chief Executive', email: 'helen.marsh@wattlebrook.example' },
      workspace: { generation: 1 },
      release: { version: '0.1.0-test', sourceCommit: null },
      asOf: '2026-12-02T10:00:00.000Z',
    });
    expect(created.body.data.banner).toMatch(/demo/i);

    // Resuming returns the same workspace and does not set a new cookie.
    const resumed = await b.post('/demo/v1/session');
    expect(resumed.status).toBe(200);
    expect(resumed.cookies).toEqual([]);
    expect(resumed.body.data.workspace.createdAt).toBe(created.body.data.workspace.createdAt);

    // The cookie is found among other cookies and malformed parts.
    b.cookie = `junk; =nothing; other=1; ${b.cookie}`;
    const view = await b.get('/demo/v1/session');
    expect(view.status).toBe(200);
    expect(Date.parse(view.body.data.workspace.idleExpiresAt)).toBeLessThanOrEqual(Date.parse(view.body.data.workspace.expiresAt));

    const csrf = b.csrf;
    b.csrf = '';
    expect((await b.put('/demo/v1/session/role', { role: 'cfo' })).status).toBe(403);
    expect((await b.post('/demo/v1/session', { fresh: true })).status).toBe(403);
    b.csrf = csrf;

    const role = await b.put('/demo/v1/session/role', { role: 'cto' });
    expect(role.body.data).toMatchObject({ role: 'cto', roleLabel: 'IT lead', actor: { userId: 'demo-cto', displayName: 'Priya Raman' } });
    expect((await b.put('/demo/v1/session/role', {})).status).toBe(422);
    expect((await b.put('/demo/v1/session/role', { role: 'auditor' })).status).toBe(422);
    // Switching is written to the visitor's own audit trail.
    const switched = (await b.get('/api/v1/audit?limit=100')).body.data.filter((e: { action: string }) => e.action === 'demo.role.switch');
    expect(switched).toHaveLength(1);
    expect(switched[0]).toMatchObject({ actor: { type: 'human', id: 'demo-cto' }, details: { from: 'ceo', to: 'cto' }, at: '2026-12-02T10:00:00.000Z' });

    expect((await b.post('/demo/v1/session/reset', {})).status).toBe(422);
    expect((await b.post('/demo/v1/session/reset', { confirm: 'yes' })).status).toBe(422);
    const fresh = await b.post('/demo/v1/session', { fresh: true });
    expect(fresh.status).toBe(200);
    expect(fresh.body.data.workspace.generation).toBe(2);
    expect(fresh.body.data.role).toBe('cto');
    // The fresh workspace starts from the baseline again: the switch above is not in its audit trail.
    expect((await b.get('/api/v1/audit?limit=100')).body.data.some((e: { action: string }) => e.action === 'demo.role.switch')).toBe(false);
    expect((await b.post('/demo/v1/session/reset', { confirm: true })).body.data.workspace.generation).toBe(3);

    const ended = await b.del('/demo/v1/session');
    expect(ended.status).toBe(200);
    expect(ended.body.data).toEqual({ ended: true });
    expect(ended.cookies[0]).toMatch(/Max-Age=0/);
    expect((await b.get('/demo/v1/session')).status).toBe(401);
    expect((await b.get('/api/v1/use-cases')).status).toBe(401);
  });

  it('answers /me as the fictional person for each role, in the one demo workspace', async () => {
    const b = browser(env.app);
    await b.start();
    const seen = new Set<string>();
    for (const role of DEMO_ROLES) {
      const session = await b.put('/demo/v1/session/role', { role });
      expect(session.body.data).toMatchObject({ role, roleLabel: ROLE_DEFINITIONS[role].label, actor: { userId: `demo-${role}` } });
      const me = (await b.get('/api/v1/me')).body.data;
      const person = content().people.find((p) => p.userId === `demo-${role}`)!;
      expect(me).toMatchObject({ userId: person.userId, email: person.email, invitations: [], service: { name: 'demo', demo: true, version: '0.1.0-test' } });
      expect(me.workspaces).toEqual([{ workspaceId: me.workspace.workspaceId, name: 'Wattlebrook Veterinary Group', roles: [role] }]);
      expect(me.workspace).toMatchObject({ name: 'Wattlebrook Veterinary Group', roles: [role], currency: 'AUD', setupComplete: true });
      expect(me.workspace.permissions).toEqual([...new Set([...ROLE_DEFINITIONS[role].permissions, ...(ROLE_DEFINITIONS[role].ownedPermissions ?? [])])].sort());
      seen.add(me.workspace.workspaceId);
    }
    expect(seen.size).toBe(1);
  });

  it('applies the product’s own permissions to whoever the visitor is acting as', async () => {
    const b = browser(env.app);
    await b.start('ceo');
    expect((await b.put('/api/v1/budgets', { organisationMonthlyLimitMicros: 1 })).status).toBe(403);
    expect((await b.get('/api/v1/audit')).status).toBe(403);
    expect((await b.get('/api/v1/dashboards/cfo')).status).toBe(403);
    expect((await b.get('/api/v1/dashboards/ceo')).status).toBe(200);

    await b.put('/demo/v1/session/role', { role: 'cfo' });
    expect((await b.put('/api/v1/budgets', { organisationMonthlyLimitMicros: 90_000_000_000 })).status).toBe(200);
    expect((await b.get('/api/v1/budgets')).body.data.organisationMonthlyLimitMicros).toBe(90_000_000_000);
    expect((await b.get('/api/v1/benefits')).body.data.length).toBe(content().seed.benefits.length);

    // The owner persona can change the use cases she owns and no others.
    await b.put('/demo/v1/session/role', { role: 'owner' });
    expect((await b.post('/api/v1/use-cases/consult-notes-scribe/review')).status).toBe(200);
    expect((await b.post('/api/v1/use-cases/microsoft-365-copilot/review')).status).toBeGreaterThanOrEqual(403);

    // The administrator sees the people and can take the workspace's data away.
    await b.put('/demo/v1/session/role', { role: 'administrator' });
    const members = (await b.get('/api/v1/members')).body.data;
    expect(members.map((m: { userId: string }) => m.userId).sort()).toEqual(content().people.map((p) => p.userId).sort());
    expect((await b.get('/api/v1/workspace')).body.data).toMatchObject({ name: 'Wattlebrook Veterinary Group', counts: { useCases: content().cards.length, members: content().people.length, pendingInvitations: 0 }, setup: { complete: true } });
    const exported = (await b.get('/api/v1/workspace/export')).body.data;
    expect(exported.useCases).toHaveLength(content().cards.length);
    expect(exported.activity.every((r: { source: string }) => r.source === 'synthetic-demo')).toBe(true);
  });

  it('lets the IT lead load a list from a spreadsheet into the demo workspace, and nobody who only owns use cases', async () => {
    const b = browser(env.app);
    await b.start('cto');
    const row = { card: { name: 'Visitor’s meeting notes', type: 'assistant', provider: 'Example Provider', businessUnitId: content().organisation.businessUnits[0]!.id, risk: 'low', purpose: 'Writes up meeting notes.', dataCategories: ['internal'] }, alreadyInUse: true };
    const checked = await b.post('/api/v1/use-cases/import', { check: true, useCases: [row] });
    expect(checked.status).toBe(200);
    expect(checked.body.data).toMatchObject({ check: true, complete: true, rows: [{ row: 1, outcome: 'ready', useCaseId: 'visitor-s-meeting-notes' }] });
    const imported = await b.post('/api/v1/use-cases/import', { useCases: [row] });
    expect(imported.body.data).toMatchObject({ check: false, imported: 1, complete: true });
    expect((await b.get('/api/v1/use-cases/visitor-s-meeting-notes')).body.data).toMatchObject({ state: 'live', approval: 'none', coverage: 'declared' });
    // A name already in the fictional register is refused, like anywhere else.
    const taken = (await b.get('/api/v1/use-cases/consult-notes-scribe')).body.data.name as string;
    const clash = await b.post('/api/v1/use-cases/import', { check: true, useCases: [{ ...row, card: { ...row.card, name: taken } }] });
    expect(clash.body.data.rows[0]).toMatchObject({ outcome: 'needs_fixing', issues: [{ path: '/name', message: 'a use case with this name is already in the register' }] });
    await b.put('/demo/v1/session/role', { role: 'owner' });
    expect((await b.post('/api/v1/use-cases/import', { check: true, useCases: [row] })).status).toBe(403);
  });

  it('lets a visitor work through an approval as the people who have to sign it', async () => {
    const b = browser(env.app);
    await b.start('compliance');
    const pending = (await b.get('/api/v1/approvals')).body.data.find((a: { useCaseId: string; state: string; kind: string }) => a.useCaseId === 'critical-care-early-warning' && a.state === 'pending');
    const signed = await b.post(`/api/v1/approvals/${pending.approvalId}/decide`, { decision: 'approve', comment: 'Trial hospitals only.' });
    expect(signed.body.data).toMatchObject({ state: 'pending' });
    // The same person cannot sign the Chief executive's line.
    expect((await b.post(`/api/v1/approvals/${pending.approvalId}/decide`, { decision: 'approve' })).status).toBe(403);
    await b.put('/demo/v1/session/role', { role: 'ceo' });
    expect((await b.post(`/api/v1/approvals/${pending.approvalId}/decide`, { decision: 'approve' })).body.data).toMatchObject({ state: 'approved' });
    expect((await b.get('/api/v1/use-cases/critical-care-early-warning')).body.data).toMatchObject({ state: 'approved', approval: 'approved' });
    // The owner who asked for it can now record it as live.
    await b.put('/demo/v1/session/role', { role: 'owner' });
    expect((await b.post('/api/v1/use-cases/critical-care-early-warning/go-live')).body.data).toMatchObject({ state: 'live' });
  });

  it('refuses the product routes that make no sense in a demo, in plain words, whoever asks', async () => {
    const b = browser(env.app);
    await b.start('administrator');
    const calls: Array<[string, string, unknown?]> = [
      ['POST', '/api/v1/workspaces', { name: 'Mine', currency: 'AUD' }],
      ['DELETE', '/api/v1/workspace', { confirmName: 'Wattlebrook Veterinary Group' }],
      ['POST', '/api/v1/invitations', { email: 'someone@example.org', roles: ['owner'] }],
      ['DELETE', '/api/v1/invitations/inv_01abc'],
      ['POST', '/api/v1/invitations/inv_01abc/accept'],
      ['POST', '/api/v1/invitations/inv_01abc/decline'],
      ['PUT', '/api/v1/members/demo-ceo', { roles: ['owner'] }],
      ['DELETE', '/api/v1/members/demo-ceo'],
    ];
    expect(calls.map(([m, p]) => routeKey(ROUTES.find((r) => r.method === m && new RegExp(`^${r.path.replace(/\{\w+\}/g, '[^/]+')}$`).test(p))!)).sort()).toEqual(Object.keys(DEMO_REFUSED).sort());
    for (const [method, path, body] of calls) {
      const res = method === 'POST' ? await b.post(path, body) : method === 'PUT' ? await b.put(path, body) : await b.del(path, body);
      expect(res.status, `${method} ${path}`).toBe(403);
      expect(res.body.error).toMatchObject({ code: 'forbidden' });
      expect(res.body.error.message, `${method} ${path}`).toMatch(/^Not available in the demo/);
    }
    // Nothing changed: the people and the workspace are as they were.
    expect((await b.get('/api/v1/members')).body.data).toHaveLength(content().people.length);
    expect((await b.get('/api/v1/workspace')).status).toBe(200);
    await b.put('/demo/v1/session/role', { role: 'ceo' });
    expect((await b.post('/api/v1/workspaces', { name: 'Mine', currency: 'AUD' })).body.error.message).toMatch(/^Not available in the demo/);
    // Every refused route is a real product route.
    for (const key of Object.keys(DEMO_REFUSED)) expect(ROUTES.map(routeKey), key).toContain(key);
  });

  it('takes the visitor’s identity from the session only, and honours a workspace choice only if it is theirs', async () => {
    const b = browser(env.app);
    await b.start('ceo');
    const me = (await b.get('/api/v1/me', { 'x-acp-dev-user': 'demo-administrator', authorization: 'Bearer forged', 'x-acp-role': 'administrator' })).body.data;
    expect(me.userId).toBe('demo-ceo');
    const id = me.workspace.workspaceId;
    expect((await b.get('/api/v1/use-cases', { 'x-acp-workspace': id })).status).toBe(200);
    expect((await b.get('/api/v1/use-cases', { 'x-acp-workspace': 'a'.repeat(24) })).status).toBe(404);
    expect((await b.get('/api/v1/use-cases', { 'x-acp-workspace': 'not a workspace id' })).status).toBe(422);
  });

  it('requires the CSRF token for product API mutations', async () => {
    const b = browser(env.app);
    await b.start('cto');
    const csrf = b.csrf;
    b.csrf = 'wrong';
    const refused = await b.post('/api/v1/use-cases/microsoft-365-copilot/pause', { reason: 'no token' });
    expect(refused.status).toBe(403);
    expect(refused.body.error.message).toBe('missing or invalid CSRF token');
    b.csrf = csrf;
    expect((await b.get('/api/v1/use-cases/microsoft-365-copilot')).body.data.state).toBe('live');
    const paused = await b.post('/api/v1/use-cases/microsoft-365-copilot/pause', { reason: 'Licence review' });
    expect(paused.body.data.useCase.state).toBe('paused');
    expect(paused.body.data.notice).toMatch(/not connected to the tool/);
  });

  it('switches a simulated AWS agent off for the visitor who paused it, for nobody else, and starting fresh puts it back', async () => {
    const mine = browser(env.app);
    const theirs = browser(env.app);
    await mine.start('cto');
    await theirs.start('cto');
    const entry = '/api/v1/use-cases/client-enquiry-assistant';
    const before = (await mine.get('/api/v1/aws-agents')).body.data;
    expect(before).toMatchObject({ mode: 'full', simulated: true, counts: { found: 2, unregistered: 1, problems: 0 } });

    const paused = await mine.post(`${entry}/pause`, { reason: 'Checking how it answers out-of-hours questions' });
    expect(paused.status).toBe(200);
    expect(paused.body.data).toMatchObject({ atAws: 'applied', useCase: { state: 'paused', coverage: 'enforced', awsAgent: { simulated: true, wanted: 'off', reported: 'off' } } });
    expect(paused.body.data.notice).toMatch(/simulat/i);
    expect((await theirs.get(entry)).body.data).toMatchObject({ state: 'live', awsAgent: { wanted: 'on', reported: 'on' } });
    expect((await theirs.post('/api/v1/aws-agents/refresh')).body.data.counts.problems).toBe(0);
    expect((await theirs.get(entry)).body.data.awsAgent).toMatchObject({ reported: 'on' });

    const resumed = await mine.post(`${entry}/resume`, {});
    expect(resumed.body.meta).toMatchObject({ atAws: 'applied' });
    expect(resumed.body.data).toMatchObject({ state: 'live', awsAgent: { wanted: 'on', reported: 'on' } });
    await mine.post(`${entry}/pause`, { reason: 'Paused again before starting fresh' });
    await mine.post('/demo/v1/session', { fresh: true });
    expect((await mine.get(entry)).body.data).toMatchObject({ state: 'live', coverage: 'enforced', awsAgent: { simulated: true, wanted: 'on', reported: 'on' } });
    expect((await mine.post('/api/v1/aws-agents/refresh')).body.data.counts).toEqual({ found: 2, unregistered: 1, problems: 0 });
  });

  it('lets a visitor add the agent nobody listed to the register, once they say what it is for and how risky it is', async () => {
    const b = browser(env.app);
    await b.start('cto');
    const found = (await b.get('/api/v1/aws-agents')).body.data.agents.find((a: { useCase?: unknown }) => !a.useCase);
    expect(found).toMatchObject({ name: 'after-hours-triage-trial', kind: 'bedrock-agent', canSwitch: true });
    // The agent's name is not enough to list it: the register still asks what it is for and how risky it is.
    expect((await b.post('/api/v1/use-cases', { stage: 'in_use', card: { name: 'After-hours triage trial', type: 'agent', provider: 'Amazon Web Services', businessUnitId: 'corporate-services' }, awsAgentKey: found.agentKey })).status).toBe(422);
    const created = await b.post('/api/v1/use-cases', { stage: 'in_use', card: { name: 'After-hours triage trial', type: 'agent', provider: 'Amazon Web Services', businessUnitId: 'corporate-services', risk: 'medium', purpose: 'Trial: sort after-hours calls by urgency.' }, awsAgentKey: found.agentKey });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect(created.body.data).toMatchObject({ coverage: 'enforced', awsAgent: { simulated: true, name: 'after-hours-triage-trial' } });
    expect((await b.get('/api/v1/aws-agents')).body.data.counts.unregistered).toBe(0);
    // Each demo role that may see the page sees it; the others are refused by the product's own permissions.
    for (const role of DEMO_ROLES) {
      const other = browser(env.app);
      await other.start(role);
      expect((await other.get('/api/v1/aws-agents')).status, role).toBe(ROLE_DEFINITIONS[role].permissions.includes('agents.read') ? 200 : 403);
    }
  });

  it('marks figures a visitor enters as entered by a person, and never lets them claim the synthetic label', async () => {
    const b = browser(env.app);
    await b.start('cfo');
    const forged = await b.put('/api/v1/use-cases/invoice-matching/activity/2026-12', { uses: 1, activeUsers: 1, costMicros: 1, source: 'synthetic-demo' });
    expect(forged.status).toBe(422);
    const entered = await b.put('/api/v1/use-cases/invoice-matching/activity/2026-12', { uses: 3000, activeUsers: 10, costMicros: 2_500_000_000 });
    expect(entered.body.data).toMatchObject({ source: 'manual', recordedBy: 'demo-cfo', version: 2 });
  });

  it('keeps existing sessions readable but refuses everything else under the kill switch', async () => {
    const b = browser(env.app);
    await b.start();
    env.kill.on = true;
    try {
      expect((await b.get('/demo/v1/session')).status).toBe(200);
      for (const res of [await b.put('/demo/v1/session/role', { role: 'cfo' }), await b.post('/demo/v1/session/reset', { confirm: true }), await b.get('/api/v1/use-cases'), await browser(env.app).post('/demo/v1/session')]) {
        expect(res.status).toBe(503);
        expect(res.body.error).toMatchObject({ code: 'dependency_unavailable', message: 'The interactive demo is temporarily unavailable.' });
      }
    } finally {
      env.kill.on = false;
    }
    expect((await b.get('/api/v1/use-cases')).status).toBe(200);
  });

  it('turns unexpected failures into an opaque 500 and logs only the error type', async () => {
    const b = browser(env.app);
    await b.start();
    env.store.explode = true;
    try {
      const res = await b.get('/api/v1/use-cases');
      expect(res.status).toBe(500);
      expect(res.body.error).toMatchObject({ code: 'internal_error', message: 'internal error' });
    } finally {
      env.store.explode = false;
    }
    const last = env.errors.at(-1)!;
    expect(last.msg).toBe('demo request failed');
    expect(last.fields).toMatchObject({ error: 'TypeError' });
    expect(JSON.stringify(last.fields)).not.toContain('unexpected storage shape');
  });
});

describe('demo gateway limits', () => {
  it('rate-limits API requests per visitor', async () => {
    const { app, clock } = makeApp({ limits: { requestsPerMinutePerWorkspace: 2 }, secureCookies: true });
    const b = browser(app);
    const s = await b.post('/demo/v1/session');
    expect(s.cookies[0]).toMatch(/; Secure$/);
    expect((await b.get('/api/v1/use-cases')).status).toBe(200);
    expect((await b.get('/api/v1/use-cases')).status).toBe(200);
    const limited = await b.get('/api/v1/use-cases');
    expect(limited.status).toBe(429);
    expect(limited.body.error).toMatchObject({ code: 'rate_limited', retryable: true });
    // Session routes are not counted, and another visitor has their own budget.
    expect((await b.get('/demo/v1/session')).status).toBe(200);
    const other = browser(app);
    await other.start();
    expect((await other.get('/api/v1/use-cases')).status).toBe(200);
    clock.t += 60_000;
    expect((await b.get('/api/v1/use-cases')).status).toBe(200);
  });

  it('refuses new sessions beyond the workspace and hourly limits', async () => {
    const { app } = makeApp({ limits: { maxActiveWorkspaces: 1 } });
    expect((await browser(app).post('/demo/v1/session')).status).toBe(201);
    const full = await browser(app).post('/demo/v1/session');
    expect(full.status).toBe(429);
    expect(full.body.error.code).toBe('rate_limited');
    const hourly = makeApp({ limits: { newSessionsPerHour: 1 } });
    expect((await browser(hourly.app).post('/demo/v1/session')).status).toBe(201);
    expect((await browser(hourly.app).post('/demo/v1/session')).status).toBe(429);
  });
});

describe('demo cookie path (path-prefix hosting)', () => {
  it('defaults to / and scopes the session cookie to the configured prefix', async () => {
    const root = await browser(setup().app).post('/demo/v1/session');
    expect(root.cookies[0]).toMatch(/; Path=\/; HttpOnly/);
    const b = browser(setup({ cookiePath: '/demo' }).app);
    const s = await b.post('/demo/v1/session');
    expect(s.status).toBe(201);
    expect(s.cookies[0]).toMatch(/^acp_demo=[^;]+; Path=\/demo; HttpOnly; SameSite=Strict; Max-Age=\d+; Secure$/);
  });

  it('rejects paths that could inject cookie attributes', () => {
    expect(normaliseCookiePath(undefined)).toBe('/');
    expect(normaliseCookiePath('/demo')).toBe('/demo');
    for (const bad of ['demo', '/demo; Domain=evil.example', '/de mo', '/demo\n']) expect(() => normaliseCookiePath(bad)).toThrow();
  });
});
