// SPDX-License-Identifier: Apache-2.0
// Members and invitations: who can change them, the last-administrator rule, caps and the email check on accepting.
import { describe, expect, it } from 'vitest';
import { BUILTIN_ROLES, FOUNDER_ROLES, LIMITS } from '@acp/contracts';
import * as workspaces from '../src/services/workspaces';
import { listAudit } from '../src/services/audit';
import { DAY_MS, errorOf, world, type World } from './workspace-fixtures';

const auditOf = async (w: World, workspaceId: string) => {
  const ws = (await workspaces.getWorkspace(w.root, workspaceId))!;
  return (await listAudit(workspaces.workspaceContext(w.root, ws), { from: '2026-12-01', to: '2027-06-30', limit: 500 })).items;
};
const account = (userId: string) => ({ userId, claims: { sub: userId, username: userId, token_use: 'access' } });

describe('members', () => {
  it('lists members to any member, and lets only an administrator change them', async () => {
    const w = world();
    const id = await w.workspace('ana');
    await w.join(id, 'ana', 'cat', ['cfo']);
    const list = await w.as('cat', id).get('/api/v1/members');
    expect(list.status).toBe(200);
    expect(list.body.data.map((m: { userId: string; roles: string[] }) => [m.userId, m.roles])).toEqual([['ana', [...FOUNDER_ROLES]], ['cat', ['cfo']]]);
    expect(list.body.data[1]).toEqual({ userId: 'cat', email: 'cat@example.org', roles: ['cfo'], addedAt: '2026-12-02T10:00:00.000Z', addedBy: 'ana@example.org' });

    expect((await w.as('cat', id).put('/api/v1/members/ana', { roles: ['owner'] })).status).toBe(403);
    expect((await w.as('cat', id).del('/api/v1/members/ana')).status).toBe(403);
    expect((await w.as('cat', id).get('/api/v1/invitations')).status).toBe(403);
    expect((await w.as('cat', id).post('/api/v1/invitations', { email: 'dan@example.org', roles: ['owner'] })).status).toBe(403);
  });

  it('changes roles, in a fixed order, and audits each real change once', async () => {
    const w = world();
    const id = await w.workspace('ana');
    await w.join(id, 'ana', 'cat');
    const api = w.as('ana', id);
    const set = await api.put('/api/v1/members/cat', { roles: ['compliance', 'ceo', 'ceo'] });
    expect(set.status).toBe(200);
    expect(set.body.data.roles).toEqual(['ceo', 'compliance']);
    expect((await api.put('/api/v1/members/cat', { roles: ['ceo', 'compliance'] })).status).toBe(200); // no change
    expect((await auditOf(w, id)).filter((e) => e.action === 'member.roles')).toMatchObject([{ actor: { type: 'human', id: 'ana' }, target: { type: 'member', id: 'cat' }, details: { roles: 'ceo,compliance' } }]);
    // The new roles apply on the very next request.
    expect((await w.as('cat', id).get('/api/v1/me')).body.data.workspace.roles).toEqual(['ceo', 'compliance']);

    for (const roles of [[], ['superuser'], 'administrator', undefined, [null], ['owner', 'nope']]) {
      expect((await api.put('/api/v1/members/cat', { roles })).status).toBe(422);
    }
    expect((await api.put('/api/v1/members/ghost', { roles: ['owner'] })).status).toBe(404);
    expect((await api.del('/api/v1/members/ghost')).status).toBe(404);
  });

  it('always keeps at least one administrator', async () => {
    const w = world();
    const id = await w.workspace('ana');
    const api = w.as('ana', id);
    expect((await api.put('/api/v1/members/ana', { roles: ['ceo'] })).status).toBe(409);
    expect((await api.del('/api/v1/members/ana')).status).toBe(409);
    await w.join(id, 'ana', 'ben', ['administrator']);
    // With a second administrator either may step down, but not both.
    expect((await api.put('/api/v1/members/ana', { roles: ['ceo'] })).status).toBe(200);
    expect((await w.as('ben', id).put('/api/v1/members/ben', { roles: ['owner'] })).status).toBe(409);
    expect((await w.as('ben', id).del('/api/v1/members/ben')).status).toBe(409);
    expect((await w.as('ben', id).del('/api/v1/members/ana')).status).toBe(200);
    expect((await workspaces.listMembers(w.root, id)).map((m) => m.userId)).toEqual(['ben']);
  });

  it('two administrators demoting each other at the same moment cannot leave none', async () => {
    const w = world();
    const id = await w.workspace('ana');
    await w.join(id, 'ana', 'ben', ['administrator']);
    for (let round = 0; round < 5; round++) {
      const results = await Promise.all([w.as('ana', id).put('/api/v1/members/ben', { roles: ['owner'] }), w.as('ben', id).put('/api/v1/members/ana', { roles: ['owner'] }), w.as('ana', id).del('/api/v1/members/ben')]);
      expect(results.every((r) => [200, 403, 404, 409].includes(r.status))).toBe(true);
      const members = await workspaces.listMembers(w.root, id);
      expect(members.filter((m) => m.roles.includes('administrator')).length).toBeGreaterThanOrEqual(1);
      // Put both back for the next round, as whoever is still an administrator.
      const admin = members.find((m) => m.roles.includes('administrator'))!.userId;
      for (const who of ['ana', 'ben']) {
        if (members.some((m) => m.userId === who)) await w.as(admin, id).put(`/api/v1/members/${who}`, { roles: ['administrator'] });
        else await w.join(id, admin, who, ['administrator']);
      }
    }
  });

  it('a removed member loses access at once and is audited', async () => {
    const w = world();
    const id = await w.workspace('ana');
    await w.join(id, 'ana', 'cat', ['cto']);
    expect((await w.as('cat', id).get('/api/v1/use-cases')).status).toBe(200);
    expect((await w.as('ana', id).del('/api/v1/members/cat')).status).toBe(200);
    expect((await w.as('cat', id).get('/api/v1/use-cases')).status).toBe(404);
    expect((await w.as('cat').get('/api/v1/use-cases')).status).toBe(400);
    expect((await w.as('cat').get('/api/v1/me')).body.data.workspaces).toEqual([]);
    expect((await auditOf(w, id)).map((e) => e.action)).toContain('member.remove');
  });
});

describe('invitations', () => {
  it('creates an invitation that waits for that address, without sending anything', async () => {
    const w = world();
    const id = await w.workspace('ana', 'Wattlebrook');
    const api = w.as('ana', id);
    const made = await api.post('/api/v1/invitations', { email: ' Cat@Example.org ', roles: ['compliance', 'cfo'] });
    expect(made.status).toBe(201);
    const inv = made.body.data;
    expect(inv).toEqual({ invitationId: inv.invitationId, email: 'cat@example.org', roles: ['cfo', 'compliance'], invitedBy: 'ana@example.org', invitedAt: '2026-12-02T10:00:00.000Z', expiresAt: new Date(new Date('2026-12-02T10:00:00.000Z').getTime() + LIMITS.invitationDays * DAY_MS).toISOString(), status: 'pending' });
    expect((await api.get('/api/v1/invitations')).body.data).toEqual([inv]);
    expect((await api.get('/api/v1/workspace')).body.data.counts.pendingInvitations).toBe(1);

    // Cat signs up later with that address: the invitation is waiting. Nobody else sees it.
    w.person('cat', { email: 'CAT@example.org' });
    w.person('dan');
    const mine = (await w.as('cat').get('/api/v1/me')).body.data.invitations;
    expect(mine).toEqual([{ invitationId: inv.invitationId, workspaceId: id, workspaceName: 'Wattlebrook', email: 'cat@example.org', roles: ['cfo', 'compliance'], invitedBy: 'ana@example.org', invitedAt: inv.invitedAt, expiresAt: inv.expiresAt }]);
    expect((await w.as('dan').get('/api/v1/me')).body.data.invitations).toEqual([]);

    const accepted = await w.as('cat').post(`/api/v1/invitations/${inv.invitationId}/accept`);
    expect(accepted.status).toBe(200);
    expect(accepted.body.data).toEqual({ workspaceId: id, name: 'Wattlebrook', roles: ['cfo', 'compliance'] });
    expect((await w.as('cat', id).get('/api/v1/members')).status).toBe(200);
    expect((await api.get('/api/v1/invitations')).body.data[0].status).toBe('accepted');
    expect((await w.as('cat').get('/api/v1/me')).body.data.invitations).toEqual([]);
    expect((await w.as('cat').post(`/api/v1/invitations/${inv.invitationId}/accept`)).status).toBe(409);
    expect((await auditOf(w, id)).map((e) => e.action)).toEqual(expect.arrayContaining(['invitation.create', 'invitation.accept']));
  });

  it.each([
    ['no address', { roles: ['owner'] }],
    ['a malformed address', { email: 'not-an-email', roles: ['owner'] }],
    ['an over-long address', { email: `${'a'.repeat(250)}@example.org`, roles: ['owner'] }],
    ['no roles', { email: 'cat@example.org' }],
    ['an empty role list', { email: 'cat@example.org', roles: [] }],
    ['an unknown role', { email: 'cat@example.org', roles: ['owner', 'root'] }],
  ])('refuses an invitation with %s', async (_label, body) => {
    const w = world();
    const id = await w.workspace('ana');
    expect((await w.as('ana', id).post('/api/v1/invitations', body)).status).toBe(422);
    expect(await workspaces.listInvitations(w.root, id)).toEqual([]);
  });

  it('refuses to invite a member or an address already waiting, and caps what can wait', async () => {
    const w = world();
    const id = await w.workspace('ana');
    const api = w.as('ana', id);
    expect((await api.post('/api/v1/invitations', { email: 'ANA@example.org', roles: ['owner'] })).status).toBe(409);
    expect((await api.post('/api/v1/invitations', { email: 'cat@example.org', roles: ['owner'] })).status).toBe(201);
    expect((await api.post('/api/v1/invitations', { email: 'Cat@Example.org', roles: ['cfo'] })).status).toBe(409);
    for (let i = 1; i < LIMITS.pendingInvitationsPerWorkspace; i++) await workspaces.createInvitation(w.root, id, { email: `p${i}@example.org`, roles: ['owner'] }, { userId: 'ana' });
    const full = await api.post('/api/v1/invitations', { email: 'last@example.org', roles: ['owner'] });
    expect(full.status).toBe(409);
    expect(full.body.error.message).toContain(String(LIMITS.pendingInvitationsPerWorkspace));
  });

  it('accepting needs the same verified address, case-insensitively', async () => {
    const w = world();
    const id = await w.workspace('ana');
    const inv = (await w.as('ana', id).post('/api/v1/invitations', { email: 'cat@example.org', roles: ['administrator'] })).body.data;
    const path = `/api/v1/invitations/${inv.invitationId}/accept`;

    // Someone else, who knows the id: there is no such invitation for them.
    w.person('mallory');
    expect((await w.as('mallory').post(path)).status).toBe(404);
    expect((await w.as('mallory').post(`/api/v1/invitations/${inv.invitationId}/decline`)).status).toBe(404);
    // Someone whose account has the invited address but who has not proved they own it.
    w.person('squatter', { email: 'cat@example.org', verified: false });
    const squat = await w.as('squatter').post(path);
    expect(squat.status).toBe(403);
    expect((await w.as('squatter').get('/api/v1/me')).body.data).toMatchObject({ invitations: [] });
    expect((await w.as('squatter').get('/api/v1/me')).body.data.email).toBeUndefined();
    // A token that merely claims the address, for a person the sign-in service does not know.
    expect(await errorOf(workspaces.acceptInvitation(w.root, inv.invitationId, { userId: 'ghost', claims: { sub: 'ghost', email: 'cat@example.org' } }))).toMatchObject({ code: 'forbidden' });
    // A disabled account.
    w.person('disabled', { email: 'cat@example.org' });
    w.root.directory.users.get('disabled')!.enabled = false;
    expect((await w.as('disabled').post(path)).status).toBe(403);
    expect((await workspaces.listMembers(w.root, id)).map((m) => m.userId)).toEqual(['ana']);
    expect((await workspaces.listInvitations(w.root, id))[0]!.status).toBe('pending');

    w.person('cat', { email: 'Cat@EXAMPLE.org' });
    expect((await w.as('cat').post(path)).status).toBe(200);
    expect((await workspaces.getMembership(w.root, id, 'cat'))!.roles).toEqual(['administrator']);
  });

  it('an invitation cannot be used after it is revoked, declined or expired, or twice at once', async () => {
    const w = world();
    const id = await w.workspace('ana');
    const api = w.as('ana', id);
    w.person('cat');
    const invite = async () => (await api.post('/api/v1/invitations', { email: 'cat@example.org', roles: ['owner'] })).body.data.invitationId as string;

    const revoked = await invite();
    expect((await w.as('ana', id).del(`/api/v1/invitations/${revoked}`)).body.data.status).toBe('revoked');
    expect((await w.as('ana', id).del(`/api/v1/invitations/${revoked}`)).status).toBe(409);
    expect((await w.as('ana', id).del('/api/v1/invitations/inv_nope')).status).toBe(404);
    expect((await w.as('cat').post(`/api/v1/invitations/${revoked}/accept`)).status).toBe(409);
    expect((await w.as('cat').get('/api/v1/me')).body.data.invitations).toEqual([]);

    const declined = await invite();
    expect((await w.as('cat').post(`/api/v1/invitations/${declined}/decline`)).status).toBe(200);
    expect((await w.as('cat').post(`/api/v1/invitations/${declined}/accept`)).status).toBe(409);
    expect((await w.as('cat').post(`/api/v1/invitations/${declined}/decline`)).status).toBe(409);

    const expired = await invite();
    w.clock.advance(LIMITS.invitationDays * DAY_MS);
    expect((await w.as('cat').get('/api/v1/me')).body.data.invitations).toEqual([]);
    expect((await w.as('cat').post(`/api/v1/invitations/${expired}/accept`)).status).toBe(409);
    expect((await api.get('/api/v1/workspace')).body.data.counts.pendingInvitations).toBe(0);

    // An expired invitation does not block a new one. Two accepts at once make one member.
    const fresh = await invite();
    const both = await Promise.all([w.as('cat').post(`/api/v1/invitations/${fresh}/accept`), w.as('cat').post(`/api/v1/invitations/${fresh}/accept`)]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    expect((await workspaces.listMembers(w.root, id)).filter((m) => m.userId === 'cat')).toHaveLength(1);
    const all = await workspaces.listInvitations(w.root, id);
    expect(all[0]!.status).toBe('accepted'); // newest first
    expect(all.map((i) => i.status).sort()).toEqual(['accepted', 'declined', 'pending', 'revoked']);
    expect((await auditOf(w, id)).map((e) => e.action)).toEqual(expect.arrayContaining(['invitation.revoke', 'invitation.decline']));
  });

  it('invitations to a suspended workspace are neither shown nor usable', async () => {
    const w = world();
    const id = await w.workspace('ana');
    w.person('cat');
    const inv = (await w.as('ana', id).post('/api/v1/invitations', { email: 'cat@example.org', roles: ['owner'] })).body.data.invitationId;
    await workspaces.suspendWorkspace(w.root, id, 'held');
    expect((await w.as('cat').get('/api/v1/me')).body.data.invitations).toEqual([]);
    expect((await w.as('cat').post(`/api/v1/invitations/${inv}/accept`)).status).toBe(404);
    await workspaces.restoreWorkspace(w.root, id);
    expect((await w.as('cat').post(`/api/v1/invitations/${inv}/accept`)).status).toBe(200);
  });

  it('holds at most the member cap, and drops long-closed invitations when a new one is sent', async () => {
    const w = world();
    const id = await w.workspace('ana');
    const old = await workspaces.createInvitation(w.root, id, { email: 'old@example.org', roles: ['owner'] }, { userId: 'ana' });
    await workspaces.revokeInvitation(w.root, id, old.invitationId, { userId: 'ana' });
    w.clock.advance((LIMITS.invitationDays + 91) * DAY_MS);
    await workspaces.createInvitation(w.root, id, { email: 'new@example.org', roles: ['owner'] }, { userId: 'ana' });
    expect((await workspaces.listInvitations(w.root, id)).map((i) => i.email)).toEqual(['new@example.org']);

    // Fill the workspace directly, then try to add one more both ways.
    const ws = (await workspaces.getWorkspace(w.root, id))!;
    for (let i = 1; i < LIMITS.membersPerWorkspace; i++) {
      await w.root.store.put('registry', { pk: `WORKSPACE#${id}`, sk: `MEMBER#m${i}`, gsi1pk: `USER#m${i}`, gsi1sk: `WORKSPACE#${id}`, workspaceId: id, userId: `m${i}`, email: `m${i}@example.org`, roles: ['owner'], addedAt: ws.createdAt, addedBy: 'ana', revision: 1 });
    }
    expect(await errorOf(workspaces.createInvitation(w.root, id, { email: 'extra@example.org', roles: ['owner'] }, { userId: 'ana' }))).toMatchObject({ code: 'conflict' });
    w.person('newbie', { email: 'new@example.org' });
    const waiting = (await workspaces.invitationsFor(w.root, 'NEW@example.org'))[0]!;
    expect(await errorOf(workspaces.acceptInvitation(w.root, waiting.invitationId, account('newbie')))).toMatchObject({ code: 'conflict', message: 'this workspace has no room for another member' });
    expect(BUILTIN_ROLES).toContain('owner');
  });
});
