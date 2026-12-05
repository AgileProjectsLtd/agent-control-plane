// SPDX-License-Identifier: Apache-2.0
// Each visitor has a private copy of the demo workspace: nothing one does is visible to another, everything they
// write sits under their own scope with an expiry, and an ended or expired session cannot reach it again.
import { describe, expect, it } from 'vitest';
import { scopePrefix, silentLogger, workspaceService, type AppContext, type Item } from '@acp/core';
import { visitorContext } from '../src/index';
import { RELEASE, START, browser, content, setup } from './helpers';

const MIN = 60_000;
const isDemoBookkeeping = (i: Item) => /^DEMO(ADMIT|SLOT|WS|SESSION|RATE)#/.test(i.pk);
const allItems = (store: ReturnType<typeof setup>['store']) => Object.values(store.dump()).flat();

describe('visitor isolation', () => {
  it('keeps what one visitor changes away from every other visitor', async () => {
    const { app } = setup();
    const a = browser(app);
    const b = browser(app);
    await a.start('cto');
    await b.start('cto');

    const created = await a.post('/api/v1/use-cases', { card: { name: 'Visitor A experiment', type: 'assistant', provider: 'Example vendor', businessUnitId: 'laboratory', risk: 'low', purpose: 'Trying the register.', dataCategories: ['internal'] } });
    expect(created.status).toBe(201);
    expect((await a.post('/api/v1/use-cases/rostering-suggestions/pause', { reason: 'Checking something' })).status).toBe(200);
    await a.put('/demo/v1/session/role', { role: 'administrator' });
    expect((await a.put('/api/v1/organisation', { name: 'Wattlebrook Veterinary Group (edited by A)' })).status).toBe(200);

    const listA = (await a.get('/api/v1/use-cases')).body.data;
    const listB = (await b.get('/api/v1/use-cases')).body.data;
    expect(listA).toHaveLength(content().cards.length + 1);
    expect(listB).toHaveLength(content().cards.length);
    expect(listB.find((u: { useCaseId: string }) => u.useCaseId === 'rostering-suggestions').state).toBe('live');
    expect((await b.get('/api/v1/use-cases/visitor-a-experiment')).status).toBe(404);
    expect((await b.get('/api/v1/audit?limit=200')).body.data.some((e: { useCaseId?: string }) => e.useCaseId === 'visitor-a-experiment')).toBe(false);
    expect((await b.get('/api/v1/me')).body.data.workspace.name).toBe('Wattlebrook Veterinary Group');
    expect((await a.get('/api/v1/me')).body.data.workspace.name).toBe('Wattlebrook Veterinary Group (edited by A)');

    // A third visitor, arriving later, still gets the untouched workspace.
    const c = browser(app);
    await c.start();
    expect((await c.get('/api/v1/use-cases')).body.data).toHaveLength(content().cards.length);
  });

  it('gives a visitor no way to reach another visitor’s session or data', async () => {
    const { app } = setup();
    const a = browser(app);
    const b = browser(app);
    await a.start('cto');
    await b.start('cto');
    // B's CSRF token does not work with A's cookie.
    const stolen = browser(app);
    stolen.cookie = a.cookie;
    stolen.csrf = b.csrf;
    expect((await stolen.post('/api/v1/use-cases/rostering-suggestions/pause', { reason: 'cross-session' })).status).toBe(403);
    // A guessed or altered cookie is no session at all.
    const guess = browser(app);
    guess.cookie = `${a.cookie.slice(0, -4)}AAAA`;
    expect((await guess.get('/api/v1/use-cases')).status).toBe(401);
    expect((await a.get('/api/v1/use-cases/rostering-suggestions')).body.data.state).toBe('live');
  });

  it('stores everything a visitor has under their own scope, with an expiry', async () => {
    const { app, store, blobs, clock } = setup();
    const a = browser(app);
    const started = await a.start('cto');
    await a.post('/api/v1/use-cases/rostering-suggestions/pause', { reason: 'Scope check' });
    const b = browser(app);
    await b.start();

    const records = allItems(store).filter((i) => i.pk.startsWith('DEMOWS#'));
    expect(records).toHaveLength(2);
    const prefixes = records.map((r) => scopePrefix(r.workspaceId as string, r.generation as number));
    const data = allItems(store).filter((i) => !isDemoBookkeeping(i));
    expect(data.length).toBeGreaterThan(400);
    const expiry = Math.floor(Date.parse(started.body.data.workspace.expiresAt) / 1000) + 86_400;
    for (const item of data) {
      const mine = prefixes.find((p) => item.pk.startsWith(p));
      expect(mine, item.pk).toBeDefined();
      expect(item.wspk).toBe(mine);
      expect(item.ttl).toBeLessThanOrEqual(expiry);
      expect(item.ttl).toBeGreaterThan(clock.t / 1000);
      for (const k of ['gsi1pk', 'gsi2pk'] as const) if (item[k] !== undefined) expect(String(item[k]).startsWith(mine!), `${item.pk} ${k}`).toBe(true);
    }
    // The two visitors hold the same number of items apart from what A added.
    const count = (p: string) => data.filter((i) => i.pk.startsWith(p)).length;
    expect(Math.abs(count(prefixes[0]!) - count(prefixes[1]!))).toBeLessThanOrEqual(3);
    // Stored documents sit under the visitor's scope too.
    for (const key of blobs.objects.keys()) expect(prefixes.some((p) => key.startsWith(`workspaces/${p.replace(/#/g, '_')}`)), key).toBe(true);
    // Session records keep only hashes of the cookie token.
    const cookieToken = a.cookie.split('=')[1]!;
    expect(JSON.stringify(allItems(store))).not.toContain(cookieToken);
  });

  it('pages through a visitor’s workspace, and refuses a page marker from anywhere else', async () => {
    // A workspace's storage sits inside the visitor's scope, so its page markers carry both prefixes.
    const { store, blobs } = setup();
    const visitor = (id: string) => visitorContext({ store, blobs, log: silentLogger, workspaceId: id, generation: 1, people: content().people, release: RELEASE, now: () => new Date(START) });
    const workspace = (root: AppContext) => workspaceService.workspaceContext(root, { workspaceId: 'w'.repeat(24), name: 'Inner', generation: 1 });
    const mine = workspace(visitor('a'.repeat(24)));
    const theirs = workspace(visitor('b'.repeat(24)));
    for (const ctx of [mine, theirs]) for (let i = 0; i < 5; i++) await ctx.store.put('registry', { pk: 'THINGS', sk: `T#${i}`, n: i });

    const first = await mine.store.query('registry', { pk: 'THINGS', limit: 2 });
    expect(first.items.map((i) => i.n)).toEqual([0, 1]);
    const second = await mine.store.query('registry', { pk: 'THINGS', limit: 2, cursor: first.cursor });
    expect(second.items.map((i) => i.n)).toEqual([2, 3]);
    expect(second.items[0]).toEqual({ pk: 'THINGS', sk: 'T#2', n: 2 });

    // The same workspace id in another visitor's scope is a different place: its marker is not accepted here.
    const foreign = await theirs.store.query('registry', { pk: 'THINGS', limit: 2 });
    await expect(mine.store.query('registry', { pk: 'THINGS', limit: 2, cursor: foreign.cursor })).rejects.toMatchObject({ code: 'validation_failed', message: 'pagination cursor does not belong to this workspace' });
    // Nor is one that names the workspace without the visitor's scope in front of it.
    const bare = Buffer.from(JSON.stringify({ pk: `${scopePrefix('w'.repeat(24), 1)}THINGS`, sk: 'T#1' })).toString('base64url');
    await expect(mine.store.query('registry', { pk: 'THINGS', limit: 2, cursor: bare })).rejects.toMatchObject({ message: 'pagination cursor does not belong to this workspace' });
  });

  it('pages through the audit trail over the API', async () => {
    const { app } = setup();
    const b = browser(app);
    await b.start('cto');
    const first = await b.get('/api/v1/audit?limit=5&from=2026-06-01&to=2026-12-02');
    expect(first.body.data).toHaveLength(5);
    const cursor = first.body.meta.cursor ?? first.body.meta.nextCursor;
    expect(cursor).toBeTruthy();
    const second = await b.get(`/api/v1/audit?limit=5&from=2026-06-01&to=2026-12-02&cursor=${encodeURIComponent(cursor)}`);
    expect(second.status).toBe(200);
    expect(second.body.data).toHaveLength(5);
    expect(second.body.data[0].eventId).not.toBe(first.body.data[0].eventId);
  });
});

describe('expiry', () => {
  it('ends a session after 30 minutes without activity', async () => {
    const { app, clock } = setup();
    const b = browser(app);
    await b.start();
    clock.advance(29 * MIN);
    expect((await b.get('/api/v1/use-cases')).status).toBe(200);
    clock.advance(31 * MIN);
    const expired = await b.get('/api/v1/use-cases');
    expect(expired.status).toBe(401);
    expect(expired.body.error.message).toBe('No active demo session. Start a new demo.');
    expect((await b.get('/demo/v1/session')).status).toBe(401);
    // Starting again gives a new workspace, not the old one back.
    const again = await b.start();
    expect(again.status).toBe(201);
    expect(again.body.data.workspace.generation).toBe(1);
  });

  it('ends a session two hours after it started, however active it is', async () => {
    const { app, clock } = setup();
    const b = browser(app);
    const started = await b.start();
    expect(Date.parse(started.body.data.workspace.expiresAt) - clock.t).toBe(120 * MIN);
    for (let i = 0; i < 11; i++) {
      clock.advance(10 * MIN);
      expect((await b.get('/demo/v1/session')).status, `after ${(i + 1) * 10} minutes`).toBe(200);
    }
    clock.advance(11 * MIN);
    expect((await b.get('/demo/v1/session')).status).toBe(401);
    expect((await b.get('/api/v1/me')).status).toBe(401);
  });

  it('cannot reach a workspace again after starting fresh or ending the session', async () => {
    const { app, store } = setup();
    const b = browser(app);
    await b.start('cto');
    await b.post('/api/v1/use-cases/rostering-suggestions/pause', { reason: 'Before the reset' });
    const oldCookie = b.cookie;
    const first = allItems(store).find((i) => i.pk.startsWith('DEMOWS#'))!;

    const fresh = await b.post('/demo/v1/session/reset', { confirm: true });
    expect(fresh.body.data.workspace.generation).toBe(2);
    expect((await b.get('/api/v1/use-cases/rostering-suggestions')).body.data.state).toBe('live');
    expect(allItems(store).find((i) => i.pk === first.pk)!.status).toBe('revoked');

    await b.del('/demo/v1/session');
    const late = browser(app);
    late.cookie = oldCookie;
    expect((await late.get('/api/v1/use-cases')).status).toBe(401);
    expect(allItems(store).filter((i) => i.pk.startsWith('DEMOWS#')).every((i) => i.status === 'revoked')).toBe(true);
  });

  it('rebuilds the starting workspace when the day changes, so its figures stay current', async () => {
    const { app, clock } = setup({ start: '2026-12-31T23:50:00Z' });
    const before = browser(app);
    await before.start('cfo');
    expect((await before.get('/api/v1/budgets')).body.data.month).toBe('2026-12');
    clock.advance(20 * MIN);
    const after = browser(app);
    await after.start('cfo');
    const budgets = (await after.get('/api/v1/budgets')).body.data;
    expect(budgets.month).toBe('2027-01');
    expect(budgets.organisationSpentMicros).toBeGreaterThan(0);
    expect((await after.get('/demo/v1/session')).body.data.asOf).toBe('2027-01-01T00:10:00.000Z');
  });
});
