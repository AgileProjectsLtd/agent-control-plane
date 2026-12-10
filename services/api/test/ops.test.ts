// SPDX-License-Identifier: Apache-2.0
// What the AWS account's administrator can ask of an installation, against the in-memory context. Nothing here is AWS evidence.
import { beforeEach, describe, expect, it } from 'vitest';
import { createLocalContext, createRouter, handlers, hostedTenancy, workspaceService, type LocalContext } from '@acp/core';
import { WORKSPACE_HEADER, type OpsAction } from '@acp/contracts';
import { describeWorkspace, runOps } from '../src/ops';

const START = new Date('2026-12-02T10:00:00.000Z').getTime();
let now = START;
let root: LocalContext;
let handle: ReturnType<typeof createRouter>;

const claims = (userId: string) => ({ sub: userId, username: userId, token_use: 'access' });
const founder = async (userId: string, name: string) => {
  root.directory.add(userId, `${userId}@example.org`);
  return (await workspaceService.createWorkspace(root, { name, currency: 'SGD' }, { userId, claims: claims(userId) })).workspace;
};
const get = async (userId: string, workspaceId: string, path: string) =>
  (await handle({ method: 'GET', path, query: {}, headers: { [WORKSPACE_HEADER]: workspaceId }, claims: claims(userId) })).status;
const register = (userId: string, workspaceId: string) =>
  handle({
    method: 'POST',
    path: '/api/v1/use-cases',
    query: {},
    headers: { [WORKSPACE_HEADER]: workspaceId },
    claims: claims(userId),
    rawBody: JSON.stringify({ card: { name: 'Rostering assistant', type: 'embedded_feature', provider: 'Example Rostering', businessUnitId: 'whole-organisation', risk: 'low', purpose: 'Suggests shift swaps', dataCategories: ['internal'] } }),
  });

beforeEach(() => {
  now = START;
  root = createLocalContext({ clock: { now: () => new Date(now) } });
  handle = createRouter(root, { handlers, tenancy: hostedTenancy() });
});

const ADMIN = 'amira@example.org';
/** The same context as an installation: one organisation, set up only by the administrator named at install. */
const install = () => {
  root.installation.singleOrganisation = { adminEmail: ADMIN };
};

describe('status', () => {
  it('says whether the organisation has been set up, and nothing about its people or contents', async () => {
    install();
    expect(await runOps(root, { action: 'status' })).toEqual({ installation: 'acp', version: '0.1.0-local', adminEmail: ADMIN, organisation: null, awaitingErasure: 0 });
    const ws = await founder('amira', 'Riverside Health');
    expect((await register('amira', ws.workspaceId)).status).toBe(201);
    const r = await runOps(root, { action: 'status' });
    expect(r.organisation).toEqual({ workspaceId: ws.workspaceId, name: 'Riverside Health', status: 'active', createdAt: '2026-12-02T10:00:00.000Z' });
    expect(Object.keys(describeWorkspace(ws)).sort()).toEqual(['createdAt', 'name', 'status', 'workspaceId']);
    expect(JSON.stringify(r)).not.toContain('Rostering');
  });
});

describe('invite-administrator', () => {
  it('before the organisation exists, gives only the administrator named at install an account', async () => {
    install();
    expect(await runOps(root, { action: 'invite-administrator', email: ' Amira@Example.org ' })).toEqual({ email: ADMIN, account: 'created', outcome: 'awaiting-setup' });
    // Running the installer again sends the temporary password again and changes nothing else.
    expect(await runOps(root, { action: 'invite-administrator', email: ADMIN })).toMatchObject({ account: 'resent', outcome: 'awaiting-setup' });
    await expect(runOps(root, { action: 'invite-administrator', email: 'bao@example.org' })).rejects.toMatchObject({ code: 'conflict' });
    await expect(runOps(root, { action: 'invite-administrator', email: 'not an address' })).rejects.toMatchObject({ code: 'validation_failed' });
    expect(root.directory.accountRequests.map((r) => r.email)).toEqual([ADMIN, ADMIN]);
    expect(root.store.dump().registry ?? []).toEqual([]);
  });

  it('recovers access: invites a new administrator, or promotes a member, and records it as done from the AWS account', async () => {
    install();
    const ws = await founder('amira', 'Riverside Health');
    // Someone who is not a member yet gets an account and an administrator invitation.
    expect(await runOps(root, { action: 'invite-administrator', email: 'bao@example.org' })).toEqual({ email: 'bao@example.org', account: 'created', outcome: 'invited' });
    expect(await runOps(root, { action: 'invite-administrator', email: 'bao@example.org' })).toMatchObject({ account: 'resent', outcome: 'invited' });
    const invitations = await workspaceService.listInvitations(root, ws.workspaceId);
    expect(invitations).toHaveLength(1);
    expect(invitations[0]).toMatchObject({ email: 'bao@example.org', roles: ['administrator'], invitedBy: 'aws-administrator', status: 'pending' });
    root.directory.add('bao', 'bao@example.org');
    await workspaceService.acceptInvitation(root, invitations[0]!.invitationId, { userId: 'bao', claims: claims('bao') });
    expect(await get('bao', ws.workspaceId, '/api/v1/invitations')).toBe(200);

    // A member without the role is given it; one who has it is left alone.
    root.directory.add('chen', 'chen@example.org');
    const inv = await workspaceService.createInvitation(root, ws.workspaceId, { email: 'chen@example.org', roles: ['owner'] }, { userId: 'amira' });
    await workspaceService.acceptInvitation(root, inv.invitationId, { userId: 'chen', claims: claims('chen') });
    expect(await get('chen', ws.workspaceId, '/api/v1/invitations')).toBe(403);
    expect(await runOps(root, { action: 'invite-administrator', email: 'chen@example.org' })).toMatchObject({ account: 'exists', outcome: 'made-administrator' });
    expect((await workspaceService.getMembership(root, ws.workspaceId, 'chen'))!.roles).toEqual(['owner', 'administrator']);
    expect(await get('chen', ws.workspaceId, '/api/v1/invitations')).toBe(200);
    expect(await runOps(root, { action: 'invite-administrator', email: 'chen@example.org' })).toMatchObject({ outcome: 'already-administrator' });

    const res = await handle({ method: 'GET', path: '/api/v1/audit', query: { from: '2026-12-01', to: '2026-12-31' }, headers: { [WORKSPACE_HEADER]: ws.workspaceId }, claims: claims('amira') });
    const events = (JSON.parse(res.body) as { data: Array<{ action: string; actor: { type: string; id: string } }> }).data.filter((e) => e.action.startsWith('administrator.'));
    expect(events.map((e) => e.action).sort()).toEqual(['administrator.grant', 'administrator.invite']);
    expect(events.every((e) => e.actor.type === 'system' && e.actor.id === 'aws-administrator')).toBe(true);
  });

  it('replaces a waiting invitation that lacks the administrator role, so one address never has two', async () => {
    install();
    const ws = await founder('amira', 'Riverside Health');
    await workspaceService.createInvitation(root, ws.workspaceId, { email: 'dana@example.org', roles: ['owner'] }, { userId: 'amira' });
    expect(await runOps(root, { action: 'invite-administrator', email: 'dana@example.org' })).toMatchObject({ outcome: 'invited' });
    const all = await workspaceService.listInvitations(root, ws.workspaceId);
    expect(all.map((i) => `${i.status}:${i.roles.join('+')}`).sort()).toEqual(['pending:administrator', 'revoked:owner']);
  });

  it('changes nothing when the sign-in service fails, and is refused outside an installation', async () => {
    await expect(runOps(root, { action: 'invite-administrator', email: ADMIN })).rejects.toMatchObject({ code: 'validation_failed' });
    install();
    const ws = await founder('amira', 'Riverside Health');
    root.directory.failNextAccount = true;
    await expect(runOps(root, { action: 'invite-administrator', email: 'bao@example.org' })).rejects.toThrow(/unavailable/);
    expect(await workspaceService.listInvitations(root, ws.workspaceId)).toEqual([]);
  });
});

describe('purge', () => {
  it('erases a deleted organisation only after the grace period, after which the installation can be set up again', async () => {
    install();
    const gone = await founder('amira', 'Riverside Health');
    expect((await register('amira', gone.workspaceId)).status).toBe(201);
    await workspaceService.requestDeletion(root, gone.workspaceId, 'Riverside Health', 'amira');
    expect(await get('amira', gone.workspaceId, '/api/v1/use-cases')).toBe(404);
    expect(await runOps(root, { action: 'status' })).toMatchObject({ organisation: null, awaitingErasure: 1 });

    expect(await runOps(root, { action: 'purge' })).toMatchObject({ workspaces: 0, pending: 1 });
    now += 30 * 60_000;
    const purged = (await runOps(root, { action: 'purge' })) as { workspaces: number; items: number; objects: number; pending: number };
    expect(purged).toMatchObject({ workspaces: 1, pending: 0 });
    expect(purged.items).toBeGreaterThan(0);
    expect(purged.objects).toBeGreaterThan(0);

    const dump = JSON.stringify(root.store.dump());
    expect(dump).not.toContain('Riverside Health');
    expect(dump).not.toContain(`WS#${gone.workspaceId}#`);
    // Nothing left to do, and the administrator named at install may start again.
    expect(await runOps(root, { action: 'purge' })).toMatchObject({ workspaces: 0, items: 0, objects: 0, pending: 0 });
    expect(await runOps(root, { action: 'status' })).toMatchObject({ organisation: null, awaitingErasure: 0 });
    const again = await founder('amira', 'Riverside Health');
    expect(again.workspaceId).not.toBe(gone.workspaceId);
  });
});

describe('unknown actions', () => {
  it('rejects actions that no longer exist', async () => {
    for (const action of ['seed', 'create-admin', 'list-workspaces', 'suspend-workspace', 'restore-workspace', 'delete-workspace', '']) {
      await expect(runOps(root, { action } as unknown as OpsAction)).rejects.toThrow(/unknown ops action/);
    }
  });
});
