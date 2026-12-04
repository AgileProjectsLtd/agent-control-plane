// SPDX-License-Identifier: Apache-2.0
// Demo entry point edge cases: request validation, session lifecycle routes, kill switch,
// rate limits, origin handling and unexpected failures.
import { describe, expect, it } from 'vitest';
import { InMemoryBlobStore, InMemoryTableStore } from '@acp/core';
import { createDemoApp, type DemoApp } from '../src/index';
import { browser, content } from './helpers';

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
      ['GET', '/api/v2/agents'],
      ['GET', '/api/v1/not-a-route'],
      ['DELETE', '/api/v1/agents'],
      ['POST', '/deploy/v1/agents/x/releases/1/evidence'],
      ['POST', '/agent/v1/runs'],
      ['GET', '/demo/v1/simulation'],
      ['POST', '/demo/v1/simulation/tick'],
      ['GET', '/demo/v1/events'],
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
      ['GET', '/api/v1/agents'],
    ]) {
      const res = await raw(env.app, method!, path!, { cookie: 'acp_demo=not-a-real-token-but-long-enough-to-look-plausible-xx' });
      expect(res.status).toBe(401);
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

  it('runs the session lifecycle: resume, view, role CSRF, reset, audit and end', async () => {
    const b = browser(env.app);
    const created = await b.post('/demo/v1/session');
    expect(created.status).toBe(201);
    expect(created.cookies[0]).not.toMatch(/Secure/);
    expect(created.body.data).toMatchObject({ role: 'ceo', roleLabel: 'CEO', workspace: { generation: 1 }, release: { version: '0.1.0-test', sourceCommit: null } });
    expect(created.body.data.actor.userId).toBe('demo-ceo');
    expect(created.body.data.asOf).toBe(new Date(content().seed.virtualEpoch).toISOString());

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
    expect(role.body.data).toMatchObject({ role: 'cto', roleLabel: 'CTO', actor: { userId: 'demo-cto' } });
    expect((await b.put('/demo/v1/session/role', {})).status).toBe(422);
    expect((await b.put('/demo/v1/session/role', { role: 'administrator' })).status).toBe(422);
    // Role switches are audited in the workspace they happened in, stamped with the workspace's fixed date.
    const switched = (await b.get('/api/v1/audit?limit=100')).body.data.filter((e: { action: string }) => e.action === 'demo.role.switch');
    expect(switched).toHaveLength(1);
    expect(switched[0]).toMatchObject({ actor: { type: 'human', id: 'demo-cto' }, details: { from: 'ceo', to: 'cto' } });
    expect(switched[0].at.slice(0, 10)).toBe(content().seed.virtualEpoch.slice(0, 10));

    expect((await b.post('/demo/v1/session/reset', {})).status).toBe(422);
    expect((await b.post('/demo/v1/session/reset', { confirm: 'yes' })).status).toBe(422);
    const fresh = await b.post('/demo/v1/session', { fresh: true });
    expect(fresh.status).toBe(200);
    expect(fresh.body.data.workspace.generation).toBe(2);
    expect(fresh.body.data.role).toBe('cto');
    // The fresh workspace starts from the baseline again: the switch above is not in its audit trail.
    expect((await b.get('/api/v1/audit?limit=100')).body.data.some((e: { action: string }) => e.action === 'demo.role.switch')).toBe(false);

    const ended = await b.del('/demo/v1/session');
    expect(ended.status).toBe(200);
    expect(ended.body.data).toEqual({ ended: true });
    expect(ended.cookies[0]).toMatch(/Max-Age=0/);
    expect((await b.get('/demo/v1/session')).status).toBe(401);
    expect((await b.get('/api/v1/agents')).status).toBe(401);
  }, 60_000);

  it('never grants a demo visitor administrator rights, whatever role is selected', async () => {
    const b = browser(env.app);
    await b.post('/demo/v1/session');
    for (const role of ['ceo', 'cfo', 'cto', 'compliance']) {
      await b.put('/demo/v1/session/role', { role });
      expect((await b.get('/api/v1/users')).status, role).toBe(403);
      expect((await b.post('/api/v1/users', { email: 'new@example.org', groups: ['acp-administrators'] })).status, role).toBe(403);
    }
  }, 60_000);

  it('requires the CSRF token for product API mutations', async () => {
    const b = browser(env.app);
    await b.post('/demo/v1/session');
    await b.put('/demo/v1/session/role', { role: 'cto' });
    const id = content().cards[0]!.card.id;
    const csrf = b.csrf;
    b.csrf = 'wrong';
    const refused = await b.post(`/api/v1/agents/${id}/suspend`, { reason: 'no token' });
    expect(refused.status).toBe(403);
    expect(refused.body.error.message).toBe('missing or invalid CSRF token');
    b.csrf = csrf;
    expect((await b.get(`/api/v1/agents/${id}`)).body.data.state).toBe('active');
  }, 60_000);

  it('keeps existing sessions readable but refuses everything else under the kill switch', async () => {
    const b = browser(env.app);
    await b.post('/demo/v1/session');
    env.kill.on = true;
    try {
      expect((await b.get('/demo/v1/session')).status).toBe(200);
      for (const res of [await b.put('/demo/v1/session/role', { role: 'cfo' }), await b.post('/demo/v1/session/reset', { confirm: true }), await b.get('/api/v1/agents'), await browser(env.app).post('/demo/v1/session')]) {
        expect(res.status).toBe(503);
        expect(res.body.error).toMatchObject({ code: 'dependency_unavailable', message: 'The interactive demo is temporarily unavailable.' });
      }
    } finally {
      env.kill.on = false;
    }
    expect((await b.get('/api/v1/agents')).status).toBe(200);
  }, 60_000);

  it('turns unexpected failures into an opaque 500 and logs only the error type', async () => {
    const b = browser(env.app);
    await b.post('/demo/v1/session');
    env.store.explode = true;
    try {
      const res = await b.get('/api/v1/agents');
      expect(res.status).toBe(500);
      expect(res.body.error).toMatchObject({ code: 'internal_error', message: 'internal error' });
    } finally {
      env.store.explode = false;
    }
    const last = env.errors.at(-1)!;
    expect(last.msg).toBe('demo request failed');
    expect(last.fields).toMatchObject({ error: 'TypeError' });
    expect(JSON.stringify(last.fields)).not.toContain('unexpected storage shape');
  }, 60_000);
});

describe('demo gateway limits', () => {
  it('rate-limits API requests per workspace', async () => {
    const { app, clock } = makeApp({ limits: { requestsPerMinutePerWorkspace: 2 }, secureCookies: true });
    const b = browser(app);
    const s = await b.post('/demo/v1/session');
    expect(s.cookies[0]).toMatch(/; Secure$/);
    expect((await b.get('/api/v1/agents')).status).toBe(200);
    expect((await b.get('/api/v1/agents')).status).toBe(200);
    const limited = await b.get('/api/v1/agents');
    expect(limited.status).toBe(429);
    expect(limited.body.error).toMatchObject({ code: 'rate_limited', retryable: true });
    // Session routes are not counted, and another visitor has their own budget.
    expect((await b.get('/demo/v1/session')).status).toBe(200);
    const other = browser(app);
    await other.post('/demo/v1/session');
    expect((await other.get('/api/v1/agents')).status).toBe(200);
    clock.t += 60_000;
    expect((await b.get('/api/v1/agents')).status).toBe(200);
  }, 60_000);

  it('refuses new sessions beyond the workspace and hourly limits', async () => {
    const { app } = makeApp({ limits: { maxActiveWorkspaces: 1 } });
    expect((await browser(app).post('/demo/v1/session')).status).toBe(201);
    const full = await browser(app).post('/demo/v1/session');
    expect(full.status).toBe(429);
    expect(full.body.error.code).toBe('rate_limited');
    const hourly = makeApp({ limits: { newSessionsPerHour: 1 } });
    expect((await browser(hourly.app).post('/demo/v1/session')).status).toBe(201);
    expect((await browser(hourly.app).post('/demo/v1/session')).status).toBe(429);
  }, 60_000);
});
