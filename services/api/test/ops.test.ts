// SPDX-License-Identifier: Apache-2.0
// Operator actions against the in-memory context. Nothing here is AWS evidence.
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
  return (await workspaceService.createWorkspace(root, { name, currency: 'NZD' }, { userId, claims: claims(userId) })).workspace;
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

describe('list-workspaces', () => {
  it('lists every workspace with its status and nothing about its people or contents', async () => {
    const a = await founder('amira', 'Riverside Health');
    const b = await founder('bao', 'Hilltop Bakery');
    expect((await register('amira', a.workspaceId)).status).toBe(201);
    await runOps(root, { action: 'suspend-workspace', workspaceId: b.workspaceId, reason: 'Requested by the organisation' });
    const r = (await runOps(root, { action: 'list-workspaces' })) as { count: number; workspaces: Array<Record<string, unknown>> };
    expect(r.count).toBe(2);
    expect(r.workspaces.map((w) => [w.name, w.status]).sort()).toEqual([
      ['Hilltop Bakery', 'suspended'],
      ['Riverside Health', 'active'],
    ]);
    const text = JSON.stringify(r);
    for (const hidden of ['amira', 'bao', 'example.org', 'Rostering', 'createdBy', 'revision']) expect(text).not.toContain(hidden);
    expect(Object.keys(describeWorkspace(a)).sort()).toEqual(['createdAt', 'name', 'status', 'workspaceId']);
  });
});

describe('suspend-workspace and restore-workspace', () => {
  it('closes a workspace to its members at once, keeps its data and reopens it', async () => {
    const ws = await founder('amira', 'Riverside Health');
    expect((await register('amira', ws.workspaceId)).status).toBe(201);
    const suspended = (await runOps(root, { action: 'suspend-workspace', workspaceId: ws.workspaceId, reason: 'Payment dispute' })) as { workspace: Record<string, unknown> };
    expect(suspended.workspace).toMatchObject({ status: 'suspended', suspendedReason: 'Payment dispute' });
    expect(await get('amira', ws.workspaceId, '/api/v1/use-cases')).toBe(404);

    await expect(runOps(root, { action: 'suspend-workspace', workspaceId: ws.workspaceId, reason: 'again' })).rejects.toMatchObject({ code: 'conflict' });
    const restored = (await runOps(root, { action: 'restore-workspace', workspaceId: ws.workspaceId })) as { workspace: Record<string, unknown> };
    expect(restored.workspace).toMatchObject({ status: 'active' });
    expect(restored.workspace).not.toHaveProperty('suspendedReason');
    expect(await get('amira', ws.workspaceId, '/api/v1/use-cases')).toBe(200);
    await expect(runOps(root, { action: 'restore-workspace', workspaceId: ws.workspaceId })).rejects.toMatchObject({ code: 'conflict' });

    // Both operator steps are on the workspace's own audit trail, attributed to the operator.
    const audit = await handle({ method: 'GET', path: '/api/v1/audit', query: {}, headers: { [WORKSPACE_HEADER]: ws.workspaceId }, claims: claims('amira') });
    const events = (JSON.parse(audit.body) as { data: Array<{ action: string; actor: { type: string; id: string } }> }).data.filter((e) => e.action.startsWith('workspace.') && e.actor.id === 'operator');
    expect(events.map((e) => e.action).sort()).toEqual(['workspace.restore', 'workspace.suspend']);
  });

  it('requires a reason and an existing workspace', async () => {
    const ws = await founder('amira', 'Riverside Health');
    await expect(runOps(root, { action: 'suspend-workspace', workspaceId: ws.workspaceId, reason: '' })).rejects.toMatchObject({ code: 'validation_failed' });
    await expect(runOps(root, { action: 'suspend-workspace', workspaceId: 'a'.repeat(24), reason: 'x' })).rejects.toMatchObject({ code: 'not_found' });
    await expect(runOps(root, { action: 'restore-workspace' } as unknown as OpsAction)).rejects.toThrow(/workspaceId is required/);
  });
});

describe('delete-workspace and purge', () => {
  it('ends access at once, erases the data only after the grace period and leaves the other workspace intact', async () => {
    const gone = await founder('amira', 'Riverside Health');
    const keep = await founder('bao', 'Hilltop Bakery');
    expect((await register('amira', gone.workspaceId)).status).toBe(201);
    expect((await register('bao', keep.workspaceId)).status).toBe(201);

    const deleted = (await runOps(root, { action: 'delete-workspace', workspaceId: gone.workspaceId, reason: 'Account closed at the customer’s request' })) as { workspace: Record<string, unknown> };
    expect(deleted.workspace).toMatchObject({ status: 'deleting', deletionRequestedBy: 'operator' });
    expect(await get('amira', gone.workspaceId, '/api/v1/use-cases')).toBe(404);
    await expect(runOps(root, { action: 'delete-workspace', workspaceId: gone.workspaceId, reason: 'twice' })).rejects.toMatchObject({ code: 'conflict' });

    expect(await runOps(root, { action: 'purge' })).toMatchObject({ workspaces: 0, pending: 1 });
    now += 30 * 60_000;
    const purged = (await runOps(root, { action: 'purge' })) as { workspaces: number; items: number; objects: number; pending: number };
    expect(purged).toMatchObject({ workspaces: 1, pending: 0 });
    expect(purged.items).toBeGreaterThan(0);
    expect(purged.objects).toBeGreaterThan(0);

    const dump = JSON.stringify(root.store.dump());
    expect(dump).not.toContain('Riverside Health');
    expect(dump).not.toContain(`WS#${gone.workspaceId}#`);
    expect(dump).toContain(`WS#${keep.workspaceId}#`);
    expect(await get('bao', keep.workspaceId, '/api/v1/use-cases')).toBe(200);

    const list = (await runOps(root, { action: 'list-workspaces' })) as { workspaces: Array<Record<string, unknown>> };
    expect(list.workspaces.find((w) => w.workspaceId === gone.workspaceId)).toMatchObject({ status: 'deleted', name: '' });
    // Nothing left to do.
    expect(await runOps(root, { action: 'purge' })).toMatchObject({ workspaces: 0, items: 0, objects: 0, pending: 0 });
  });
});

describe('unknown actions', () => {
  it('rejects actions that no longer exist', async () => {
    for (const action of ['seed', 'create-admin', 'import-config', 'export-config', 'aggregate', '']) {
      await expect(runOps(root, { action } as unknown as OpsAction)).rejects.toThrow(/unknown ops action/);
    }
  });
});
