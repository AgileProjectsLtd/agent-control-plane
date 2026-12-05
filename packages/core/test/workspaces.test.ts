// SPDX-License-Identifier: Apache-2.0
// Creating a workspace, what the signed-in person sees, the setup checklist and the controls kept outside the API.
import { describe, expect, it } from 'vitest';
import { FOUNDER_ROLES, LIMITS, SETUP_STEPS, WORKSPACE_ID_REGEX } from '@acp/contracts';
import * as workspaces from '../src/services/workspaces';
import { listAudit } from '../src/services/audit';
import { StoreUnavailableError } from '../src/errors';
import { scopePrefix } from '../src/scope';
import { errorOf, useCaseBody, world } from './workspace-fixtures';

const claims = (userId: string, email?: string) => ({ userId, claims: { sub: userId, username: userId, token_use: 'access', email } });
const auditActions = async (w: ReturnType<typeof world>, workspaceId: string) => {
  const ws = (await workspaces.getWorkspace(w.root, workspaceId))!;
  return (await listAudit(workspaces.workspaceContext(w.root, ws), { from: '2026-12-01', to: '2026-12-31', limit: 200 })).items.map((e) => e.action);
};

describe('creating a workspace', () => {
  it('creates the record, makes the creator its founder and seeds settings inside the new scope', async () => {
    const w = world();
    w.person('ana', { email: 'Ana@Example.org' });
    const r = await w.as('ana').post('/api/v1/workspaces', { name: '  Wattlebrook Flowers  ', currency: 'NZD' });
    expect(r.status).toBe(201);
    const id = r.body.data.workspaceId as string;
    expect(id).toMatch(/^[a-z0-9]{24}$/);
    expect(WORKSPACE_ID_REGEX.test(id)).toBe(true);
    expect(r.body.data).toEqual({ workspaceId: id, name: 'Wattlebrook Flowers', roles: [...FOUNDER_ROLES] });

    const record = await workspaces.getWorkspace(w.root, id);
    expect(record).toEqual({ workspaceId: id, name: 'Wattlebrook Flowers', status: 'active', generation: 1, createdAt: '2026-12-02T10:00:00.000Z', createdBy: 'ana', revision: 1 });
    expect(await workspaces.listMembers(w.root, id)).toEqual([{ userId: 'ana', email: 'ana@example.org', roles: [...FOUNDER_ROLES], addedAt: '2026-12-02T10:00:00.000Z', addedBy: 'ana' }]);

    // Global records never use a workspace-scoped key; everything else the creation wrote is inside the scope.
    const dump = w.root.store.dump();
    const prefix = scopePrefix(id, 1);
    const global = Object.values(dump).flat().filter((i) => !i.pk.startsWith('WS#'));
    expect(global.map((i) => `${i.pk}|${i.sk}`).sort()).toEqual([`WORKSPACE#${id}|MEMBER#ana`, `WORKSPACE#${id}|META`]);
    expect(Object.values(dump).flat().filter((i) => i.pk.startsWith('WS#')).every((i) => i.pk.startsWith(prefix) && i.wspk === prefix)).toBe(true);
    expect([...w.root.blobs.objects.keys()].every((k) => k.startsWith(`workspaces/WS_${id}_1_`))).toBe(true);

    const view = await w.as('ana', id).get('/api/v1/workspace');
    expect(view.status).toBe(200);
    expect(view.body.data).toMatchObject({ workspaceId: id, name: 'Wattlebrook Flowers', organisation: { name: 'Wattlebrook Flowers', currency: 'NZD' }, organisationRevision: 1, counts: { useCases: 0, members: 1, pendingInvitations: 0 } });
    expect(await auditActions(w, id)).toContain('workspace.create');
  });

  it.each([
    ['a missing name', { currency: 'AUD' }],
    ['an empty name', { name: '   ', currency: 'AUD' }],
    ['a name that is too long', { name: 'x'.repeat(101), currency: 'AUD' }],
    ['a name with control characters', { name: 'a\u0007b', currency: 'AUD' }],
    ['a name that is not text', { name: 7, currency: 'AUD' }],
    ['an unknown currency', { name: 'Org', currency: 'XYZ' }],
    ['no currency', { name: 'Org' }],
  ])('refuses %s', async (_label, body) => {
    const w = world();
    w.person('ana');
    const r = await w.as('ana').post('/api/v1/workspaces', body);
    expect(r.status).toBe(422);
    expect(w.root.store.dump().registry ?? []).toEqual([]);
  });

  it('needs an address the sign-in service has verified, and ignores what the token claims', async () => {
    const w = world();
    w.person('unverified', { verified: false });
    for (const who of ['unverified', 'stranger']) {
      const e = await errorOf(workspaces.createWorkspace(w.root, { name: 'Org', currency: 'AUD' }, claims(who, 'boss@example.org')));
      expect(e).toMatchObject({ code: 'forbidden', status: 403 });
    }
    w.root.directory.users.get('unverified')!.enabled = false;
    w.root.directory.users.get('unverified')!.emailVerified = true;
    expect(await errorOf(workspaces.createWorkspace(w.root, { name: 'Org', currency: 'AUD' }, claims('unverified')))).toMatchObject({ code: 'forbidden' });
    expect(w.root.store.dump().registry ?? []).toEqual([]);
  });

  it('falls back to the token only where there is no sign-in service at all', async () => {
    const w = world();
    const local = { ...w.root, directory: undefined };
    expect(await workspaces.verifiedEmail(local, { sub: 'dev', email: ' Dev@Example.org ' })).toBe('dev@example.org');
    expect(await workspaces.verifiedEmail(local, { sub: 'dev' })).toBeUndefined();
    const made = await workspaces.createWorkspace(local, { name: 'Local', currency: 'USD' }, claims('dev', 'dev@example.org'));
    expect(made.member.email).toBe('dev@example.org');
  });

  it('limits how many workspaces one person can create or administer', async () => {
    const w = world();
    w.person('ana');
    const ids: string[] = [];
    for (let i = 0; i < LIMITS.workspacesPerUser; i++) ids.push(await w.workspace('ana', `Org ${i}`));
    const over = await w.as('ana').post('/api/v1/workspaces', { name: 'One too many', currency: 'AUD' });
    expect(over.status).toBe(409);
    expect(new Set(ids).size).toBe(LIMITS.workspacesPerUser);
    // Being an ordinary member elsewhere does not count; a deleted workspace frees its place.
    const other = await w.workspace('ben');
    await w.join(other, 'ben', 'cat');
    expect((await w.as('cat').post('/api/v1/workspaces', { name: 'Cat org', currency: 'AUD' })).status).toBe(201);
    expect((await w.as('ana', ids[0]).del('/api/v1/workspace', { confirmName: 'Org 0' })).status).toBe(200);
    expect((await w.as('ana').post('/api/v1/workspaces', { name: 'Replacement', currency: 'AUD' })).status).toBe(201);
  });

  it('leaves nothing behind when creation fails part-way', async () => {
    const w = world();
    w.person('ana');
    const transact = w.root.store.transact.bind(w.root.store);
    w.root.store.transact = async (ops) => {
      if (ops.some((op) => op.type === 'put' && op.item.sk === 'META' && op.item.pk.startsWith('WORKSPACE#'))) throw new StoreUnavailableError();
      return transact(ops);
    };
    expect((await w.as('ana').post('/api/v1/workspaces', { name: 'Org', currency: 'AUD' })).status).toBe(503);
    expect(Object.values(w.root.store.dump()).flat()).toEqual([]);
    expect(w.root.blobs.objects.size).toBe(0);
    w.root.store.transact = transact;
    expect((await w.as('ana').post('/api/v1/workspaces', { name: 'Org', currency: 'AUD' })).status).toBe(201);
  });

  it('leaves what it could not clear to housekeeping when it may not delete', async () => {
    const w = world();
    w.person('ana');
    const { transact } = w.root.store;
    const del = w.root.store.delete.bind(w.root.store);
    w.root.store.transact = async (ops) => {
      if (ops.some((op) => op.type === 'put' && op.item.sk === 'META' && op.item.pk.startsWith('WORKSPACE#'))) throw new StoreUnavailableError();
      return transact.call(w.root.store, ops);
    };
    // The API function has no permission to delete from the config, ledger or audit tables.
    w.root.store.delete = async (table, ...rest) => {
      if (table !== 'registry') throw new Error('AccessDenied');
      return del(table, ...rest);
    };
    expect((await w.as('ana').post('/api/v1/workspaces', { name: 'Org', currency: 'AUD' })).status).toBe(503);
    w.root.store.transact = transact;
    w.root.store.delete = del;

    const [marker] = await workspaces.listWorkspaces(w.root, 'deleting');
    expect(marker).toMatchObject({ name: '', createdBy: '', status: 'deleting', deletionRequestedBy: 'operator', deletionReason: 'creation did not complete' });
    expect((await w.as('ana').get('/api/v1/me')).body.data.workspaces).toEqual([]);
    expect(Object.values(w.root.store.dump()).flat().length).toBeGreaterThan(1);
    w.clock.advance(16 * 60_000);
    expect(await workspaces.purgeDeleted(w.root)).toMatchObject({ workspaces: 1, pending: 0 });
    expect(Object.values(w.root.store.dump()).flat().map((i) => i.status)).toEqual(['deleted']);
    expect(w.root.blobs.objects.size).toBe(0);
  });
});

describe('GET /me', () => {
  it('describes a person with no workspace, then their workspaces and the one they chose', async () => {
    const w = world();
    w.person('ana');
    const empty = await w.as('ana').get('/api/v1/me');
    expect(empty.status).toBe(200);
    expect(empty.body.data).toMatchObject({ userId: 'ana', email: 'ana@example.org', workspaces: [], invitations: [], service: { demo: false } });
    expect(empty.body.data.workspace).toBeUndefined();

    const one = await w.workspace('ana', 'First');
    const only = (await w.as('ana').get('/api/v1/me')).body.data;
    expect(only.workspaces).toEqual([{ workspaceId: one, name: 'First', roles: [...FOUNDER_ROLES] }]);
    expect(only.workspace).toMatchObject({ workspaceId: one, name: 'First', currency: 'AUD', setupComplete: false });
    expect(only.workspace.permissions).toEqual(expect.arrayContaining(['members.admin', 'workspace.admin', 'usecases.read']));

    const two = await w.workspace('ana', 'Second');
    const both = (await w.as('ana').get('/api/v1/me')).body.data;
    expect(both.workspaces.map((x: { workspaceId: string }) => x.workspaceId).sort()).toEqual([one, two].sort());
    expect(both.workspace).toBeUndefined(); // ambiguous: nothing is chosen for them
    expect((await w.as('ana', two).get('/api/v1/me')).body.data.workspace).toMatchObject({ workspaceId: two, name: 'Second' });
  });

  it('does not fail on a stale or malformed workspace choice, and never describes a workspace the person is not in', async () => {
    const w = world();
    const mine = await w.workspace('ana');
    const theirs = await w.workspace('ben');
    for (const chosen of [theirs, 'z'.repeat(24), 'not a workspace id']) {
      const r = await w.as('ana', chosen).get('/api/v1/me');
      expect(r.status).toBe(200);
      expect(r.body.data.workspaces.map((x: { workspaceId: string }) => x.workspaceId)).toEqual([mine]);
      if (r.body.data.workspace) expect(r.body.data.workspace.workspaceId).toBe(mine);
      expect(JSON.stringify(r.body)).not.toContain(theirs);
    }
    // A member's permissions follow their own roles.
    await w.join(mine, 'ana', 'cat', ['owner']);
    const cat = (await w.as('cat').get('/api/v1/me')).body.data;
    expect(cat.workspace.roles).toEqual(['owner']);
    expect(cat.workspace.permissions).not.toContain('members.admin');
  });
});

describe('setup checklist', () => {
  it('derives steps from what the workspace holds, accepts manual marks and stays complete', async () => {
    const w = world();
    const id = await w.workspace('ana');
    const api = w.as('ana', id);
    const steps = async () => Object.fromEntries(((await api.get('/api/v1/workspace')).body.data.setup.steps as Array<{ id: string; completed: boolean }>).map((s) => [s.id, s.completed]));
    expect(Object.keys(await steps())).toEqual([...SETUP_STEPS]);
    expect(Object.values(await steps())).toEqual([false, false, false, false, false]);

    expect((await api.post('/api/v1/use-cases', useCaseBody('helper'))).status).toBe(201);
    expect(await steps()).toMatchObject({ 'first-use-case': true, invite: false });
    expect((await api.post('/api/v1/invitations', { email: 'cat@example.org', roles: ['owner'] })).status).toBe(201);
    expect(await steps()).toMatchObject({ 'first-use-case': true, invite: true, organisation: false });

    expect((await api.post('/api/v1/setup/steps/not-a-step')).status).toBe(422);
    const marked = await api.post('/api/v1/setup/steps/organisation');
    expect(marked.status).toBe(200);
    expect(marked.body.data.complete).toBe(false);
    for (const s of ['rules', 'budget']) expect((await api.post(`/api/v1/setup/steps/${s}`)).status).toBe(200);
    expect((await api.post('/api/v1/setup/steps/budget')).body.data.complete).toBe(true); // repeating is harmless
    expect((await api.get('/api/v1/me')).body.data.workspace.setupComplete).toBe(true);
    expect((await auditActions(w, id)).filter((a) => a === 'setup.step')).toHaveLength(3);
  });

  it('only an administrator can mark a step', async () => {
    const w = world();
    const id = await w.workspace('ana');
    await w.join(id, 'ana', 'cat', ['cfo']);
    expect((await w.as('cat', id).post('/api/v1/setup/steps/rules')).status).toBe(403);
    expect((await w.as('cat', id).get('/api/v1/workspace')).status).toBe(200);
  });
});

describe('operator controls', () => {
  it('lists, suspends and restores workspaces, recording it in the workspace audit trail', async () => {
    const w = world();
    const a = await w.workspace('ana');
    const b = await w.workspace('ben');
    expect((await workspaces.listWorkspaces(w.root)).map((x) => x.workspaceId).sort()).toEqual([a, b].sort());
    expect(await errorOf(workspaces.suspendWorkspace(w.root, a, ''))).toMatchObject({ code: 'validation_failed' });
    expect(await errorOf(workspaces.suspendWorkspace(w.root, 'q'.repeat(24), 'no such'))).toMatchObject({ code: 'not_found' });

    expect(await workspaces.suspendWorkspace(w.root, a, 'payment dispute')).toMatchObject({ status: 'suspended', suspendedReason: 'payment dispute' });
    expect(await errorOf(workspaces.suspendWorkspace(w.root, a, 'again'))).toMatchObject({ code: 'conflict' });
    expect((await workspaces.listWorkspaces(w.root, 'suspended')).map((x) => x.workspaceId)).toEqual([a]);
    expect((await workspaces.listWorkspaces(w.root, 'active')).map((x) => x.workspaceId)).toEqual([b]);
    expect((await w.as('ana', a).get('/api/v1/workspace')).status).toBe(404);
    expect((await w.as('ana').get('/api/v1/me')).body.data.workspaces).toEqual([]);

    const restored = await workspaces.restoreWorkspace(w.root, a);
    expect(restored.status).toBe('active');
    expect(restored.suspendedReason).toBeUndefined();
    expect(await errorOf(workspaces.restoreWorkspace(w.root, a))).toMatchObject({ code: 'conflict' });
    expect((await w.as('ana', a).get('/api/v1/workspace')).status).toBe(200);
    expect(await auditActions(w, a)).toEqual(expect.arrayContaining(['workspace.suspend', 'workspace.restore']));
  });

  it('renames the record, and only while the workspace is active', async () => {
    const w = world();
    const a = await w.workspace('ana', 'Old name');
    expect((await workspaces.renameWorkspace(w.root, a, ' New name ')).name).toBe('New name');
    expect((await workspaces.renameWorkspace(w.root, a, 'New name')).revision).toBe(2); // no change, no write
    expect((await w.as('ana').get('/api/v1/me')).body.data.workspaces[0].name).toBe('New name');
    expect(await errorOf(workspaces.renameWorkspace(w.root, a, ''))).toMatchObject({ code: 'validation_failed' });
    await workspaces.suspendWorkspace(w.root, a, 'held');
    expect(await errorOf(workspaces.renameWorkspace(w.root, a, 'Other'))).toMatchObject({ code: 'not_found' });
  });
});
