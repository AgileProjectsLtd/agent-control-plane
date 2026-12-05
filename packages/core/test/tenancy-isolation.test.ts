// SPDX-License-Identifier: Apache-2.0
// Tenancy: which workspace a request runs in, and adversarial checks that one organisation can never read,
// change, page into or delete another's data.
import { describe, expect, it } from 'vitest';
import { ROUTES, WORKSPACE_HEADER } from '@acp/contracts';
import { hostedTenancy } from '../src/tenancy';
import { createRouter } from '../src/http';
import { handlers } from '../src/api/handlers';
import { accountHandlers } from '../src/api/account-handlers';
import * as workspaces from '../src/services/workspaces';
import { scopePrefix } from '../src/scope';
import { useCaseBody, world, type World } from './workspace-fixtures';

const claims = (userId: string) => ({ sub: userId, username: userId, token_use: 'access' });
const resolve = (w: World, userId: string, requested?: string) => hostedTenancy().resolve(w.root, claims(userId), requested);

describe('hostedTenancy', () => {
  it('resolves a named workspace only for its members, with their roles and recorded address', async () => {
    const w = world();
    const a = await w.workspace('ana', 'Wattlebrook');
    await w.join(a, 'ana', 'cat', ['cfo']);
    const binding = await resolve(w, 'cat', a);
    expect(binding).toMatchObject({ roles: ['cfo'], email: 'cat@example.org' });
    expect(binding!.ctx.workspace).toEqual({ workspaceId: a, name: 'Wattlebrook' });
    expect(binding!.ctx.directory).toBeUndefined(); // work inside a workspace cannot reach the sign-in service
    w.person('stranger');
    expect(await resolve(w, 'stranger', a)).toBeUndefined();
    expect(await resolve(w, 'cat', 'q'.repeat(24))).toBeUndefined();
    expect(await resolve(w, 'cat', 'WORKSPACE#x')).toBeUndefined();
    expect(await resolve(w, 'cat', `${a}#`)).toBeUndefined();
  });

  it('with nothing named, answers only when the person has exactly one active workspace', async () => {
    const w = world();
    w.person('ana');
    expect(await resolve(w, 'ana')).toBeUndefined();
    const a = await w.workspace('ana', 'First');
    expect((await resolve(w, 'ana'))!.ctx.workspace.workspaceId).toBe(a);
    const b = await w.workspace('ana', 'Second');
    expect(await resolve(w, 'ana')).toBeUndefined();
    await workspaces.suspendWorkspace(w.root, b, 'held');
    expect((await resolve(w, 'ana'))!.ctx.workspace.workspaceId).toBe(a);
    expect(await resolve(w, 'ana', b)).toBeUndefined();
  });

  it('reads membership from the base records on every request, never from the index or a cache', async () => {
    const w = world();
    const a = await w.workspace('ana');
    await w.join(a, 'ana', 'cat');
    const tenancy = hostedTenancy();
    expect(await tenancy.resolve(w.root, claims('cat'), a)).toBeDefined();
    // The membership is deleted but a stale index entry survives (as an eventually consistent index would show).
    const member = (await w.root.store.get('registry', `WORKSPACE#${a}`, 'MEMBER#cat'))!;
    await w.root.store.delete('registry', member.pk, member.sk);
    await w.root.store.put('registry', { pk: 'STALE', sk: 'INDEX', gsi1pk: 'USER#cat', gsi1sk: `WORKSPACE#${a}`, workspaceId: a, userId: 'cat', roles: ['administrator'] });
    expect(await tenancy.resolve(w.root, claims('cat'), a)).toBeUndefined();
    expect(await tenancy.resolve(w.root, claims('cat'), undefined)).toBeUndefined();
    expect((await w.as('cat').get('/api/v1/me')).body.data.workspaces).toEqual([]);
  });

  it('fails closed when storage is unavailable', async () => {
    const w = world();
    const a = await w.workspace('ana');
    w.root.store.unavailable = true;
    const r = await w.as('ana', a).get('/api/v1/use-cases');
    expect(r.status).toBe(503);
    expect(r.body.error.code).toBe('dependency_unavailable');
  });
});

describe('every workspace route', () => {
  it('is implemented for the account and workspace-administration routes this module owns', () => {
    const mine = ['/api/v1/me', '/api/v1/workspaces', '/api/v1/invitations', '/api/v1/workspace', '/api/v1/setup/', '/api/v1/members'];
    const expected = ROUTES.filter((r) => mine.some((p) => r.path === p || r.path.startsWith(`${p}/`) || (p.endsWith('/') && r.path.startsWith(p)))).map((r) => `${r.method} ${r.path}`);
    expect(Object.keys(accountHandlers).sort()).toEqual(expected.sort());
  });

  it('refuses a stranger, another organisation’s member and an unnamed workspace, before any handler runs', async () => {
    const w = world();
    const a = await w.workspace('ana');
    const b = await w.workspace('ben');
    w.person('stranger');
    const reached: string[] = [];
    const spying = Object.fromEntries(Object.entries(handlers).map(([k, h]) => [k, async (rc: Parameters<typeof h>[0]) => (reached.push(`${rc.account.userId} ${k}`), h(rc))]));
    const handle = createRouter(w.root, { handlers: spying, tenancy: hostedTenancy() });
    const call = async (userId: string, route: (typeof ROUTES)[number], workspaceId?: string) =>
      handle({ method: route.method, path: route.path.replace(/\{\w+\}/g, 'x'), query: {}, headers: workspaceId ? { [WORKSPACE_HEADER]: workspaceId } : {}, rawBody: route.method === 'GET' ? undefined : '{}', claims: claims(userId) });
    const scoped = ROUTES.filter((r) => r.scope === 'workspace');
    expect(scoped.length).toBeGreaterThan(30);
    for (const route of scoped) {
      const label = `${route.method} ${route.path}`;
      expect((await call('ben', route, a)).status, `${label} as another organisation's member`).toBe(404);
      expect((await call('stranger', route, a)).status, `${label} as a stranger`).toBe(404);
      expect((await call('stranger', route)).status, `${label} with no workspace`).toBe(400);
      expect((await call('ana', route, 'not-an-id')).status, `${label} with a malformed id`).toBe(422);
      const anonymous = await handle({ method: route.method, path: route.path.replace(/\{\w+\}/g, 'x'), query: {}, headers: { [WORKSPACE_HEADER]: a } });
      expect(anonymous.status, `${label} signed out`).toBe(401);
    }
    expect(reached).toEqual([]);
    // Both workspaces are untouched by all of that.
    for (const id of [a, b]) expect((await workspaces.getWorkspace(w.root, id))!.status).toBe('active');
    expect((await workspaces.listMembers(w.root, a)).map((m) => m.userId)).toEqual(['ana']);
  });
});

describe('isolation between workspaces', () => {
  /** Two organisations that both registered a use case called `helper`, with different figures. */
  async function twoOrganisations() {
    const w = world();
    const a = await w.workspace('ana', 'Wattlebrook');
    const b = await w.workspace('ben', 'Hillside');
    expect((await w.as('ana', a).post('/api/v1/use-cases', useCaseBody('helper', { name: 'Wattlebrook helper', purpose: 'Wattlebrook purpose text.' }))).status).toBe(201);
    expect((await w.as('ben', b).post('/api/v1/use-cases', useCaseBody('helper', { name: 'Hillside helper', purpose: 'Hillside purpose text.', risk: 'high' }))).status).toBe(201);
    expect((await w.as('ana', a).put('/api/v1/use-cases/helper/activity/2026-11', { uses: 11, costMicros: 1_000_000 })).status).toBe(200);
    expect((await w.as('ben', b).put('/api/v1/use-cases/helper/activity/2026-11', { uses: 99, costMicros: 9_000_000 })).status).toBe(200);
    return { w, a, b };
  }

  it('two workspaces with the same use-case id never see each other’s data', async () => {
    const { w, a, b } = await twoOrganisations();
    const mine = await w.as('ana', a).get('/api/v1/use-cases/helper');
    const theirs = await w.as('ben', b).get('/api/v1/use-cases/helper');
    expect(mine.body.data).toMatchObject({ name: 'Wattlebrook helper', risk: 'low' });
    expect(theirs.body.data).toMatchObject({ name: 'Hillside helper', risk: 'high' });
    expect((await w.as('ana', a).get('/api/v1/use-cases/helper/card')).status).toBe(200);
    expect((await w.as('ana', a).get('/api/v1/use-cases/helper/activity')).body.data).toMatchObject([{ uses: 11, costMicros: 1_000_000 }]);
    expect((await w.as('ben', b).get('/api/v1/use-cases/helper/activity')).body.data).toMatchObject([{ uses: 99, costMicros: 9_000_000 }]);

    // Every read route Ana can reach, searched for anything of Hillside's.
    const reads = ROUTES.filter((r) => r.method === 'GET' && r.scope === 'workspace' && !/\{(?!id\})/.test(r.path));
    expect(reads.length).toBeGreaterThan(8);
    for (const route of reads) {
      const r = await w.as('ana', a).get(route.path.replace('{id}', 'helper'));
      const text = r.text;
      for (const foreign of ['Hillside', b, 'ben@example.org', '9000000', '"uses":99']) expect(text, `${route.path} leaked ${foreign}`).not.toContain(foreign);
    }
    // A change in one is invisible in the other.
    expect((await w.as('ana', a).post('/api/v1/use-cases/helper/retire', {})).status).toBeLessThan(500);
    expect((await w.as('ben', b).get('/api/v1/use-cases/helper')).body.data).toEqual(theirs.body.data);
    // The audit trail is per workspace too.
    const audit = JSON.stringify((await w.as('ben', b).get('/api/v1/audit')).body);
    expect(audit).not.toContain('ana');
    expect(audit).not.toContain(a);
  });

  it('naming another workspace in the header gets nothing, whoever asks and whatever they send', async () => {
    const { w, a, b } = await twoOrganisations();
    const attacker = w.as('ben', a);
    expect((await attacker.get('/api/v1/use-cases')).status).toBe(404);
    expect((await attacker.get('/api/v1/use-cases/helper')).status).toBe(404);
    expect((await attacker.get('/api/v1/members')).status).toBe(404);
    expect((await attacker.get('/api/v1/workspace/export')).status).toBe(404);
    expect((await attacker.put('/api/v1/members/ben', { roles: ['administrator'] })).status).toBe(404);
    expect((await attacker.post('/api/v1/invitations', { email: 'ben@example.org', roles: ['administrator'] })).status).toBe(404);
    expect((await attacker.del('/api/v1/workspace', { confirmName: 'Wattlebrook' })).status).toBe(404);
    expect((await attacker.put('/api/v1/use-cases/helper/activity/2026-11', { uses: 0, costMicros: 0 })).status).toBe(404);
    // The error says nothing about whether the workspace exists.
    const real = await attacker.get('/api/v1/use-cases');
    const made = await w.as('ben', 'z'.repeat(24)).get('/api/v1/use-cases');
    expect({ ...real.body.error, requestId: '' }).toEqual({ ...made.body.error, requestId: '' });
    // Ids from one workspace mean nothing in the other: Ben cannot remove Ana using his own workspace, either.
    expect((await w.as('ben', b).del('/api/v1/members/ana')).status).toBe(404);
    expect((await w.as('ben', b).put('/api/v1/members/ana', { roles: ['owner'] })).status).toBe(404);
    const invite = (await w.as('ana', a).post('/api/v1/invitations', { email: 'cat@example.org', roles: ['owner'] })).body.data.invitationId;
    expect((await w.as('ben', b).del(`/api/v1/invitations/${invite}`)).status).toBe(404);
    expect((await workspaces.listInvitations(w.root, a))[0]!.status).toBe('pending');
    expect((await w.as('ana', a).get('/api/v1/use-cases/helper/activity')).body.data).toMatchObject([{ uses: 11 }]);
    expect((await workspaces.getWorkspace(w.root, a))!.status).toBe('active');
  });

  it('a pagination cursor from one workspace is refused in another, and a forged one cannot leave the workspace', async () => {
    const { w, a, b } = await twoOrganisations();
    for (const id of ['second', 'third']) await w.as('ana', a).post('/api/v1/use-cases', useCaseBody(id));
    // A real storage cursor for Ana's workspace, as a store hands them out.
    const ctxA = workspaces.workspaceContext(w.root, (await workspaces.getWorkspace(w.root, a))!);
    const ctxB = workspaces.workspaceContext(w.root, (await workspaces.getWorkspace(w.root, b))!);
    const page = await ctxA.store.query('registry', { index: 'gsi1', pk: 'USECASES', limit: 1 });
    expect(page.cursor).toBeDefined();
    expect((await ctxA.store.query('registry', { index: 'gsi1', pk: 'USECASES', limit: 1, cursor: page.cursor })).items).toHaveLength(1);
    await expect(ctxB.store.query('registry', { index: 'gsi1', pk: 'USECASES', cursor: page.cursor })).rejects.toMatchObject({ code: 'validation_failed', message: 'pagination cursor does not belong to this workspace' });
    // Forged cursors pointing at the other workspace, at global records, or at nothing in particular.
    const forge = (keys: unknown) => Buffer.from(JSON.stringify(keys)).toString('base64url');
    for (const keys of [{ pk: `${scopePrefix(a, 1)}USECASE#helper`, sk: 'META' }, { pk: `WORKSPACE#${a}`, sk: 'META' }, { pk: 'USECASE#helper', sk: 'META' }, { pk: `${scopePrefix(b, 1)}X`, sk: 'META', gsi1pk: `${scopePrefix(a, 1)}USECASES` }]) {
      await expect(ctxB.store.query('registry', { pk: 'USECASE#helper', cursor: forge(keys) })).rejects.toMatchObject({ code: 'validation_failed' });
    }
    // Through the API a foreign or forged cursor never yields another workspace's rows.
    for (const cursor of [page.cursor!, forge({ pk: `${scopePrefix(a, 1)}USECASE#helper`, sk: 'META' })]) {
      for (const path of ['/api/v1/use-cases', '/api/v1/audit']) {
        const r = await w.as('ben', b).get(`${path}?cursor=${cursor}`);
        expect(r.status).toBeLessThan(500);
        expect(JSON.stringify(r.body)).not.toContain('Wattlebrook');
      }
    }
  });

  it('a workspace context cannot reach global records or another scope, even by naming their keys', async () => {
    const { w, a, b } = await twoOrganisations();
    const ctxB = workspaces.workspaceContext(w.root, (await workspaces.getWorkspace(w.root, b))!);
    expect(await ctxB.store.get('registry', `WORKSPACE#${a}`, 'META')).toBeUndefined();
    expect(await ctxB.store.get('registry', `WORKSPACE#${b}`, 'META')).toBeUndefined();
    expect(await ctxB.store.get('registry', `${scopePrefix(a, 1)}USECASE#helper`, 'META')).toBeUndefined();
    expect((await ctxB.store.query('registry', { index: 'gsi1', pk: 'USER#ana' })).items).toEqual([]);
    expect((await ctxB.store.query('registry', { index: 'gsi1', pk: 'WORKSPACES#active' })).items).toEqual([]);
    // Writing a "membership" from inside a workspace lands in its own scope and grants nothing.
    await ctxB.store.put('registry', { pk: `WORKSPACE#${a}`, sk: 'MEMBER#ben', gsi1pk: 'USER#ben', gsi1sk: `WORKSPACE#${a}`, workspaceId: a, userId: 'ben', email: 'ben@example.org', roles: ['administrator'], revision: 1 });
    await ctxB.store.delete('registry', `WORKSPACE#${a}`, 'META');
    expect((await w.as('ben', a).get('/api/v1/workspace')).status).toBe(404);
    expect((await w.as('ben').get('/api/v1/me')).body.data.workspaces.map((x: { workspaceId: string }) => x.workspaceId)).toEqual([b]);
    expect((await workspaces.getWorkspace(w.root, a))!.status).toBe('active');
    // Blobs: the other workspace's objects are out of reach, and traversal is refused.
    const foreign = [...w.root.blobs.objects.keys()].find((k) => k.includes(a))!;
    expect(await ctxB.blobs.get(foreign)).toBeUndefined();
    expect(() => ctxB.blobs.get(`../${foreign.split('/').slice(1).join('/')}`)).toThrow('invalid blob key');
    expect(await ctxB.blobs.deletePrefix('workspaces/')).toBe(0);
    expect(w.root.blobs.objects.has(foreign)).toBe(true);
  });

  it('suspended and deleting workspaces are closed to their own members, and reopening one restores exactly its data', async () => {
    const { w, a, b } = await twoOrganisations();
    await workspaces.suspendWorkspace(w.root, a, 'held');
    for (const path of ['/api/v1/workspace', '/api/v1/use-cases', '/api/v1/members', '/api/v1/workspace/export']) expect((await w.as('ana', a).get(path)).status).toBe(404);
    expect((await w.as('ana', a).post('/api/v1/use-cases', useCaseBody('sneaky'))).status).toBe(404);
    expect((await w.as('ana', a).del('/api/v1/workspace', { confirmName: 'Wattlebrook' })).status).toBe(404);
    expect((await w.as('ana').get('/api/v1/use-cases')).status).toBe(400);
    await workspaces.restoreWorkspace(w.root, a);
    expect((await w.as('ana', a).get('/api/v1/use-cases')).body.data.map((u: { useCaseId: string }) => u.useCaseId)).toEqual(['helper']);

    expect((await w.as('ana', a).del('/api/v1/workspace', { confirmName: 'Wattlebrook' })).status).toBe(200);
    for (const path of ['/api/v1/workspace', '/api/v1/use-cases', '/api/v1/workspace/export']) expect((await w.as('ana', a).get(path)).status).toBe(404);
    expect((await w.as('ana', a).post('/api/v1/use-cases', useCaseBody('late'))).status).toBe(404);
    // Purging the deleted workspace leaves the other one whole: same items, same figures.
    const before = JSON.stringify(Object.values(w.root.store.dump()).flat().filter((i) => i.pk.startsWith(scopePrefix(b, 1))));
    w.clock.advance(60 * 60_000);
    expect(await workspaces.purgeDeleted(w.root)).toMatchObject({ workspaces: 1 });
    expect(JSON.stringify(Object.values(w.root.store.dump()).flat().filter((i) => i.pk.startsWith(scopePrefix(b, 1))))).toBe(before);
    expect((await w.as('ben', b).get('/api/v1/use-cases/helper')).body.data).toMatchObject({ name: 'Hillside helper' });
    expect((await w.as('ben', b).get('/api/v1/use-cases/helper/activity')).body.data).toMatchObject([{ uses: 99 }]);
    expect(Object.values(w.root.store.dump()).flat().some((i) => i.pk.startsWith(scopePrefix(a, 1)))).toBe(false);
  });

  it('a person in two workspaces acts only in the one they name, with that workspace’s roles', async () => {
    const { w, a, b } = await twoOrganisations();
    await w.join(b, 'ben', 'ana', ['owner']);
    expect((await w.as('ana', a).get('/api/v1/members')).body.data.map((m: { userId: string }) => m.userId)).toEqual(['ana']);
    expect((await w.as('ana', b).get('/api/v1/members')).body.data.map((m: { userId: string }) => m.userId).sort()).toEqual(['ana', 'ben']);
    expect((await w.as('ana', b).put('/api/v1/members/ben', { roles: ['owner'] })).status).toBe(403); // administrator in A, only an owner in B
    expect((await w.as('ana', b).del('/api/v1/workspace', { confirmName: 'Hillside' })).status).toBe(403);
    expect((await w.as('ana').get('/api/v1/use-cases')).status).toBe(400); // two workspaces: must choose
    expect((await w.as('ana', b).get('/api/v1/use-cases/helper')).body.data.name).toBe('Hillside helper');
    expect((await w.as('ana', a).get('/api/v1/use-cases/helper')).body.data.name).toBe('Wattlebrook helper');
  });
});
