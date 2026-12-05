// SPDX-License-Identifier: Apache-2.0
// An installation is one organisation's own: only the administrator named at install can set it up, it holds one
// organisation, and everyone else joins by invitation. The real router and handlers over the in-memory store,
// with a stand-in for the sign-in service. Nothing here is AWS evidence.
import { describe, expect, it } from 'vitest';
import { FOUNDER_ROLES } from '@acp/contracts';
import * as workspaces from '../src/services/workspaces';
import { listAudit } from '../src/services/audit';
import { errorOf, useCaseBody, world, type World } from './workspace-fixtures';

const ADMIN = 'ana@example.org';
/** A world configured the way every installation is. */
const installed = (): World => {
  const w = world();
  w.root.installation.singleOrganisation = { adminEmail: 'Ana@Example.org' };
  w.person('ana', { email: ADMIN });
  return w;
};
const setUp = async (w: World, name = 'Wattlebrook Flowers') => {
  const r = await w.as('ana').post('/api/v1/workspaces', { name, currency: 'NZD' });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.data.workspaceId as string;
};
const claims = (userId: string, email?: string) => ({ userId, claims: { sub: userId, username: userId, token_use: 'access', email } });

describe('setting the organisation up', () => {
  it('is open only to the administrator named at install, who then holds every role but owner', async () => {
    const w = installed();
    expect((await w.as('ana').get('/api/v1/me')).body.data).toMatchObject({ email: ADMIN, workspaces: [], invitations: [], canCreateWorkspace: true });
    const id = await setUp(w);
    expect(await workspaces.listMembers(w.root, id)).toMatchObject([{ userId: 'ana', email: ADMIN, roles: [...FOUNDER_ROLES] }]);
    expect((await workspaces.organisationOf(w.root))?.workspaceId).toBe(id);
    expect((await w.as('ana').get('/api/v1/me')).body.data).toMatchObject({ canCreateWorkspace: false, workspaces: [{ workspaceId: id }] });
  });

  it('refuses a stranger: someone with an account, no invitation and a different address can do nothing', async () => {
    const w = installed();
    w.person('stranger', { email: 'stranger@example.net' });
    const before = await w.as('stranger').post('/api/v1/workspaces', { name: 'Mine now', currency: 'AUD' });
    expect(before.status).toBe(403);
    expect(before.body.error.message).toMatch(/administrator named when this was installed/);
    expect(w.root.store.dump().registry ?? []).toEqual([]);

    const id = await setUp(w);
    expect((await w.as('ana', id).post('/api/v1/use-cases', useCaseBody('copilot'))).status).toBe(201);
    const me = (await w.as('stranger').get('/api/v1/me')).body.data;
    expect(me).toMatchObject({ workspaces: [], invitations: [], canCreateWorkspace: false });
    expect(me.workspace).toBeUndefined();
    expect((await w.as('stranger').post('/api/v1/workspaces', { name: 'Mine now', currency: 'AUD' })).status).toBe(403);
    // Naming the organisation's workspace gets them nowhere: it is not found for them, on every kind of route.
    for (const path of ['/api/v1/use-cases', '/api/v1/workspace', '/api/v1/members', '/api/v1/invitations', '/api/v1/audit', '/api/v1/workspace/export']) {
      expect((await w.as('stranger', id).get(path)).status, path).toBe(404);
      expect((await w.as('stranger').get(path)).status, path).toBe(400);
    }
    expect((await w.as('stranger', id).post('/api/v1/invitations', { email: 'stranger@example.net', roles: ['administrator'] })).status).toBe(404);
    expect((await w.as('stranger', id).del('/api/v1/workspace', { confirmName: 'Wattlebrook Flowers' })).status).toBe(404);
    // Someone the sign-in service has never heard of is refused too, whatever their token says.
    expect((await w.as('nobody').post('/api/v1/workspaces', { name: 'Mine now', currency: 'AUD' })).status).toBe(403);
  });

  it('takes the address from the sign-in service, never from what a token claims', async () => {
    const w = installed();
    w.person('mallory', { email: 'mallory@example.net' });
    expect(await errorOf(workspaces.createWorkspace(w.root, { name: 'Org', currency: 'AUD' }, claims('mallory', ADMIN)))).toMatchObject({ code: 'forbidden', status: 403 });
    // The administrator's own account, before its address is verified or once it is disabled, is refused as well.
    w.root.directory.users.get('ana')!.emailVerified = false;
    expect(await errorOf(workspaces.createWorkspace(w.root, { name: 'Org', currency: 'AUD' }, claims('ana', ADMIN)))).toMatchObject({ code: 'forbidden' });
    expect(await workspaces.canCreateWorkspace(w.root, undefined)).toBe(false);
    expect((await w.as('ana').get('/api/v1/me')).body.data.canCreateWorkspace).toBe(false);
    expect(w.root.store.dump().registry ?? []).toEqual([]);
  });

  it('holds exactly one organisation: a second is refused, also when two are attempted at the same moment', async () => {
    const w = installed();
    const both = await Promise.all([w.as('ana').post('/api/v1/workspaces', { name: 'First', currency: 'AUD' }), w.as('ana').post('/api/v1/workspaces', { name: 'Second', currency: 'AUD' })]);
    expect(both.map((r) => r.status).sort()).toEqual([201, 409]);
    const made = both.find((r) => r.status === 201)!.body.data.workspaceId as string;
    const lost = both.find((r) => r.status === 409)!;
    expect(lost.body.error.message).toMatch(/already has its organisation/);
    expect((await workspaces.listWorkspaces(w.root)).map((x) => x.workspaceId)).toEqual([made]);
    // Nothing of the attempt that lost is left behind in storage.
    const scoped = Object.values(w.root.store.dump()).flat().filter((i) => i.pk.startsWith('WS#'));
    expect(scoped.length).toBeGreaterThan(0);
    expect(scoped.every((i) => i.pk.startsWith(`WS#${made}#`))).toBe(true);
    expect([...w.root.blobs.objects.keys()].every((k) => k.includes(made))).toBe(true);

    const again = await w.as('ana').post('/api/v1/workspaces', { name: 'Third', currency: 'AUD' });
    expect(again.status).toBe(409);
    // Being an administrator of the organisation does not let a colleague make another one.
    await w.join(made, 'ana', 'ben', ['administrator']);
    expect((await w.as('ben').post('/api/v1/workspaces', { name: 'Ben’s own', currency: 'AUD' })).status).toBe(403);
    expect((await workspaces.listWorkspaces(w.root)).length).toBe(1);
  });

  it('lets the administrator named at install start again once the organisation has been deleted', async () => {
    const w = installed();
    const first = await setUp(w);
    expect((await w.as('ana', first).del('/api/v1/workspace', { confirmName: 'Wattlebrook Flowers' })).status).toBe(200);
    expect(await workspaces.organisationOf(w.root)).toBeUndefined();
    expect((await w.as('ana').get('/api/v1/me')).body.data.canCreateWorkspace).toBe(true);
    const second = await setUp(w, 'Wattlebrook Flowers again');
    expect(second).not.toBe(first);
    expect((await workspaces.organisationOf(w.root))?.workspaceId).toBe(second);
    expect((await w.as('ana').post('/api/v1/workspaces', { name: 'One more', currency: 'AUD' })).status).toBe(409);
  });

  it('keeps the claim on the organisation outside every workspace’s own storage', async () => {
    const w = installed();
    const id = await setUp(w);
    const global = Object.values(w.root.store.dump()).flat().filter((i) => !i.pk.startsWith('WS#'));
    expect(global.map((i) => `${i.pk}|${i.sk}`).sort()).toEqual(['INSTALLATION|ORGANISATION', `WORKSPACE#${id}|MEMBER#ana`, `WORKSPACE#${id}|META`]);
    // A suspended organisation still holds the claim.
    await workspaces.suspendWorkspace(w.root, id, 'held');
    expect((await workspaces.organisationOf(w.root))?.status).toBe('suspended');
    expect(await errorOf(workspaces.createWorkspace(w.root, { name: 'Other', currency: 'AUD' }, claims('ana')))).toMatchObject({ code: 'conflict' });
  });

  it('applies only to an installation: the demo and the local harness keep many workspaces', async () => {
    const w = world();
    w.person('ana');
    expect((await w.as('ana').get('/api/v1/me')).body.data.canCreateWorkspace).toBe(true);
    await w.workspace('ana', 'One');
    await w.workspace('ana', 'Two');
    expect(await workspaces.organisationOf(w.root)).toBeUndefined();
    w.root.installation.demo = true;
    expect((await w.as('ana').get('/api/v1/me')).body.data.canCreateWorkspace).toBe(false);
  });
});

describe('joining by invitation', () => {
  it('asks the sign-in service for an account at the invited address, which is how the colleague is emailed', async () => {
    const w = installed();
    const id = await setUp(w);
    const inv = await w.as('ana', id).post('/api/v1/invitations', { email: ' Ben@Example.org ', roles: ['owner'] });
    expect(inv.status).toBe(201);
    expect(inv.body.data).toMatchObject({ email: 'ben@example.org', status: 'pending', account: 'created' });
    expect(w.root.directory.accountRequests).toEqual([{ email: 'ben@example.org', outcome: 'created' }]);
    // What is stored is the invitation; what the sign-in service did is only reported back.
    expect((await workspaces.listInvitations(w.root, id))[0]).not.toHaveProperty('account');

    // Ben signs in with the account made for him and finds the invitation waiting.
    w.person('ben', { email: 'ben@example.org' });
    const me = (await w.as('ben').get('/api/v1/me')).body.data;
    expect(me).toMatchObject({ workspaces: [], canCreateWorkspace: false, invitations: [{ workspaceId: id, roles: ['owner'] }] });
    expect((await w.as('ben').post(`/api/v1/invitations/${me.invitations[0].invitationId}/accept`)).status).toBe(200);
    expect((await w.as('ben', id).get('/api/v1/use-cases')).status).toBe(200);

    // Someone who already signs in is not emailed again.
    w.person('cat', { email: 'cat@example.org' });
    expect((await w.as('ana', id).post('/api/v1/invitations', { email: 'cat@example.org', roles: ['owner'] })).body.data.account).toBe('exists');
  });

  it('sends a fresh temporary password when an invitation is revoked and made again', async () => {
    const w = installed();
    const id = await setUp(w);
    const first = await w.as('ana', id).post('/api/v1/invitations', { email: 'ben@example.org', roles: ['owner'] });
    // A second invitation while one waits is refused before anything is asked of the sign-in service.
    expect((await w.as('ana', id).post('/api/v1/invitations', { email: 'ben@example.org', roles: ['owner'] })).status).toBe(409);
    expect(w.root.directory.accountRequests).toHaveLength(1);
    expect((await w.as('ana', id).del(`/api/v1/invitations/${first.body.data.invitationId}`)).status).toBe(200);
    expect((await w.as('ana', id).post('/api/v1/invitations', { email: 'ben@example.org', roles: ['owner'] })).body.data.account).toBe('resent');
  });

  it('records nothing when the account cannot be made, and says so', async () => {
    const w = installed();
    const id = await setUp(w);
    w.root.directory.failNextAccount = true;
    const r = await w.as('ana', id).post('/api/v1/invitations', { email: 'ben@example.org', roles: ['owner'] });
    expect(r.status).toBe(503);
    expect(r.body.error).toMatchObject({ code: 'dependency_unavailable', retryable: true });
    expect(r.body.error.message).toMatch(/could not be emailed/);
    expect(await workspaces.listInvitations(w.root, id)).toEqual([]);
    const ws = (await workspaces.getWorkspace(w.root, id))!;
    const actions = (await listAudit(workspaces.workspaceContext(w.root, ws), { from: '2026-12-01', to: '2026-12-31', limit: 200 })).items.map((e) => e.action);
    expect(actions).not.toContain('invitation.create');
    // Trying again works.
    expect((await w.as('ana', id).post('/api/v1/invitations', { email: 'ben@example.org', roles: ['owner'] })).status).toBe(201);
  });

  it('only an administrator of the organisation can cause that email', async () => {
    const w = installed();
    const id = await setUp(w);
    await w.join(id, 'ana', 'ben', ['owner']);
    w.root.directory.accountRequests.length = 0;
    expect((await w.as('ben', id).post('/api/v1/invitations', { email: 'victim@example.net', roles: ['owner'] })).status).toBe(403);
    w.person('stranger', { email: 'stranger@example.net' });
    expect((await w.as('stranger', id).post('/api/v1/invitations', { email: 'victim@example.net', roles: ['owner'] })).status).toBe(404);
    expect(w.root.directory.accountRequests).toEqual([]);
  });

  it('emails nobody where there is no installation (demo, local harness)', async () => {
    const w = world();
    const id = await w.workspace('ana');
    const inv = await w.as('ana', id).post('/api/v1/invitations', { email: 'ben@example.org', roles: ['owner'] });
    expect(inv.status).toBe(201);
    expect(inv.body.data).not.toHaveProperty('account');
    expect(w.root.directory.accountRequests).toEqual([]);
  });
});
