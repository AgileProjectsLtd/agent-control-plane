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
      ['GET', '/demo/v1/simulation'],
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

  it('runs the session lifecycle: resume, view, role CSRF, reset, events and end', async () => {
    const b = browser(env.app);
    const created = await b.post('/demo/v1/session');
    expect(created.status).toBe(201);
    expect(created.cookies[0]).not.toMatch(/Secure/);
    expect(created.body.data).toMatchObject({ role: 'ceo', roleLabel: 'CEO', workspace: { generation: 1 }, release: { version: '0.1.0-test', sourceCommit: null } });
    expect(created.body.data.actor.userId).toBe('demo-ceo');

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

    const role = await b.put('/demo/v1/session/role', { role: 'cfo' });
    expect(role.body.data).toMatchObject({ role: 'cfo', roleLabel: 'CFO', actor: { userId: 'demo-cfo' } });
    expect((await b.put('/demo/v1/session/role', {})).status).toBe(422);

    expect((await b.post('/demo/v1/session/reset', {})).status).toBe(422);
    expect((await b.post('/demo/v1/session/reset', { confirm: 'yes' })).status).toBe(422);
    const fresh = await b.post('/demo/v1/session', { fresh: true });
    expect(fresh.status).toBe(200);
    expect(fresh.body.data.workspace.generation).toBe(2);
    expect(fresh.body.data.role).toBe('cfo');

    // Role switches are recorded in the feed of the workspace they happened in; the fresh one has only baseline events.
    const events = await b.get('/demo/v1/events?limit=abc');
    expect(events.status).toBe(200);
    expect(events.body.data.length).toBeLessThanOrEqual(50);
    expect(events.body.data.some((e: { kind: string }) => e.kind === 'role.switched')).toBe(false);

    const ended = await b.del('/demo/v1/session');
    expect(ended.status).toBe(200);
    expect(ended.body.data).toEqual({ ended: true });
    expect(ended.cookies[0]).toMatch(/Max-Age=0/);
    expect((await b.get('/demo/v1/simulation')).status).toBe(401);
  }, 60_000);

  it('controls and steps the simulation', async () => {
    const b = browser(env.app);
    await b.post('/demo/v1/session');
    const sim = await b.get('/demo/v1/simulation');
    expect(sim.body.data).toMatchObject({ playing: true, speed: 5, eventsGenerated: 0 });
    expect((await b.post('/demo/v1/simulation/control', { action: 'rewind' })).status).toBe(422);
    expect((await b.post('/demo/v1/simulation/step')).status).toBe(409);
    expect((await b.post('/demo/v1/simulation/control', { action: 'pause' })).body.data.playing).toBe(false);
    const idle = await b.post('/demo/v1/simulation/tick');
    expect(idle.body.data).toMatchObject({ newEvents: 0, busy: false });
    const before = Date.parse(sim.body.data.virtualNow);
    const step = await b.post('/demo/v1/simulation/step');
    expect(step.status).toBe(200);
    expect(Date.parse(step.body.data.state.virtualNow) - before).toBe(5 * 60_000);
    expect(step.body.data.events.length).toBe(Math.min(step.body.data.state.eventsGenerated, 20));
    const feed = await b.get('/demo/v1/events?limit=1');
    expect(feed.body.data.length).toBeLessThanOrEqual(1);
  }, 60_000);

  it('keeps existing sessions readable but refuses everything else under the kill switch', async () => {
    const b = browser(env.app);
    await b.post('/demo/v1/session');
    env.kill.on = true;
    try {
      expect((await b.get('/demo/v1/session')).status).toBe(200);
      for (const res of [await b.get('/demo/v1/simulation'), await b.post('/demo/v1/simulation/tick'), await b.get('/api/v1/agents')]) {
        expect(res.status).toBe(503);
        expect(res.body.error).toMatchObject({ code: 'dependency_unavailable', message: 'The interactive demo is temporarily unavailable.' });
      }
    } finally {
      env.kill.on = false;
    }
    expect((await b.get('/demo/v1/simulation')).status).toBe(200);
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
  it('rate-limits API requests and ticks per workspace', async () => {
    const { app, clock } = makeApp({ limits: { requestsPerMinutePerWorkspace: 2, ticksPerMinutePerWorkspace: 1 }, secureCookies: true });
    const b = browser(app);
    const s = await b.post('/demo/v1/session');
    expect(s.cookies[0]).toMatch(/; Secure$/);
    expect((await b.get('/api/v1/agents')).status).toBe(200);
    expect((await b.get('/api/v1/agents')).status).toBe(200);
    const limited = await b.get('/api/v1/agents');
    expect(limited.status).toBe(429);
    expect(limited.body.error).toMatchObject({ code: 'rate_limited', retryable: true });
    expect((await b.post('/demo/v1/simulation/tick')).status).toBe(200);
    expect((await b.post('/demo/v1/simulation/tick')).status).toBe(429);
    clock.t += 60_000;
    expect((await b.get('/api/v1/agents')).status).toBe(200);
  }, 60_000);

  it('defers due runs beyond the per-tick event cap to the next tick and stops at the workspace cap', async () => {
    const { app, clock } = makeApp({ limits: { eventsPerTick: 1, eventsPerWorkspace: 3, ticksPerMinutePerWorkspace: 1000 } });
    const b = browser(app);
    await b.post('/demo/v1/session');
    await b.post('/demo/v1/simulation/control', { action: 'speed', speed: 20 });
    let total = 0;
    let state: any;
    for (let i = 0; i < 20 && !(state && !state.playing); i++) {
      clock.t += 15_000;
      const t = await b.post('/demo/v1/simulation/tick');
      expect(t.status).toBe(200);
      // A tick may overshoot the cap by the events of the run it was processing, but stops further runs.
      total += t.body.data.newEvents;
      state = t.body.data.state;
    }
    expect(state.playing).toBe(false);
    expect(state.eventsGenerated).toBe(total);
    expect(state.eventsGenerated).toBeGreaterThanOrEqual(3);
    expect(state.eventsRemaining).toBe(0);
    // Play cannot restart a spent workspace.
    expect((await b.post('/demo/v1/simulation/control', { action: 'play' })).body.data.playing).toBe(false);
    clock.t += 15_000;
    expect((await b.post('/demo/v1/simulation/tick')).body.data.newEvents).toBe(0);
  }, 120_000);
});
