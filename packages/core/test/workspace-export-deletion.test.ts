// SPDX-License-Identifier: Apache-2.0
// Taking a workspace's data away (export) and removing it for good (deletion and purge).
import { describe, expect, it } from 'vitest';
import { TABLES } from '../src/store';
import { StoreUnavailableError } from '../src/errors';
import { blobScopePrefix, scopePrefix } from '../src/scope';
import * as workspaces from '../src/services/workspaces';
import { errorOf, useCaseBody, world, type World } from './workspace-fixtures';

const MINUTE = 60_000;
const itemsOf = (w: World, workspaceId: string) => Object.values(w.root.store.dump()).flat().filter((i) => i.pk.startsWith(scopePrefix(workspaceId, 1)));
const blobsOf = (w: World, workspaceId: string) => [...w.root.blobs.objects.keys()].filter((k) => k.startsWith(blobScopePrefix(scopePrefix(workspaceId, 1))));
const globalOf = (w: World, workspaceId: string) => (w.root.store.dump().registry ?? []).filter((i) => i.pk === `WORKSPACE#${workspaceId}`);

/** A workspace with a use case, a month of figures, a second member and a waiting invitation. */
async function populated(w: World, founder: string, name: string): Promise<string> {
  const id = await w.workspace(founder, name);
  const api = w.as(founder, id);
  expect((await api.post('/api/v1/use-cases', useCaseBody('helper'))).status).toBe(201);
  expect((await api.put('/api/v1/use-cases/helper/activity/2026-11', { uses: 40, costMicros: 12_000_000 })).status).toBe(200);
  await w.join(id, founder, `${founder}-colleague`, ['cfo']);
  expect((await api.post('/api/v1/invitations', { email: `${founder}-friend@example.org`, roles: ['owner'] })).status).toBe(201);
  return id;
}

describe('export', () => {
  it('returns everything the workspace holds and nothing of any other workspace', async () => {
    const w = world();
    const a = await populated(w, 'ana', 'Wattlebrook');
    const b = await populated(w, 'ben', 'Hillside');
    await w.as('ben', b).post('/api/v1/use-cases', useCaseBody('secret-project', { name: 'Hillside secret project' }));

    const r = await w.as('ana', a).get('/api/v1/workspace/export');
    expect(r.status).toBe(200);
    const x = r.body.data;
    expect(x.workspace).toEqual({ workspaceId: a, name: 'Wattlebrook', createdAt: '2026-12-02T10:00:00.000Z' });
    expect(x.exportedAt).toBe('2026-12-02T10:00:00.000Z');
    expect(x.documents.map((d: { docId: string }) => d.docId)).toEqual(expect.arrayContaining(['organisation', 'budgets', 'rules']));
    expect(x.documents.find((d: { docId: string }) => d.docId === 'organisation').markdown).toContain('Wattlebrook');
    expect(x.useCases).toHaveLength(1);
    expect(x.useCases[0].summary).toMatchObject({ useCaseId: 'helper' });
    expect(x.useCases[0].markdown).toContain('Use case helper');
    expect(x.activity).toMatchObject([{ useCaseId: 'helper', month: '2026-11', uses: 40, costMicros: 12_000_000 }]);
    expect(x.benefits).toEqual([]);
    expect(x.approvals).toEqual([]);
    expect(x.members.map((m: { userId: string }) => m.userId).sort()).toEqual(['ana', 'ana-colleague']);
    expect(x.invitations.map((i: { email: string; status: string }) => [i.email, i.status]).sort()).toEqual([['ana-colleague@example.org', 'accepted'], ['ana-friend@example.org', 'pending']]);
    const text = JSON.stringify(x);
    for (const foreign of [b, 'Hillside', 'secret-project', 'ben@example.org', 'ben-colleague']) expect(text).not.toContain(foreign);
    // No storage keys leak into the export.
    for (const key of ['"pk"', '"sk"', 'gsi1pk', 'wspk', 'WS#']) expect(text).not.toContain(key);
  });

  it('is for administrators only', async () => {
    const w = world();
    const a = await populated(w, 'ana', 'Wattlebrook');
    expect((await w.as('ana-colleague', a).get('/api/v1/workspace/export')).status).toBe(403);
    expect((await w.as('ben', a).get('/api/v1/workspace/export')).status).toBe(404);
  });
});

describe('deleting a workspace', () => {
  it('needs the exact name, from an administrator', async () => {
    const w = world();
    const a = await populated(w, 'ana', 'Wattlebrook');
    const api = w.as('ana', a);
    for (const body of [undefined, {}, { confirmName: 'wattlebrook' }, { confirmName: 'Wattlebrook ' }, { confirmName: ['Wattlebrook'] }, { confirmName: a }]) {
      expect((await api.del('/api/v1/workspace', body)).status).toBe(422);
    }
    expect((await w.as('ana-colleague', a).del('/api/v1/workspace', { confirmName: 'Wattlebrook' })).status).toBe(403);
    expect((await workspaces.getWorkspace(w.root, a))!.status).toBe('active');
    expect(await errorOf(workspaces.requestDeletion(w.root, 'q'.repeat(24), 'Wattlebrook', 'ana'))).toMatchObject({ code: 'not_found' });
  });

  it('ends access at once, then the purge erases the data and leaves a nameless tombstone', async () => {
    const w = world();
    const a = await populated(w, 'ana', 'Wattlebrook');
    const b = await populated(w, 'ben', 'Hillside');
    const before = { items: itemsOf(w, b), blobs: blobsOf(w, b), global: globalOf(w, b) };
    expect(itemsOf(w, a).length).toBeGreaterThan(5);
    expect(blobsOf(w, a).length).toBeGreaterThan(2);

    const del = await w.as('ana', a).del('/api/v1/workspace?confirmName=Wattlebrook');
    expect(del.status).toBe(200);
    expect(del.body.data).toEqual({ workspaceId: a, status: 'deleting' });
    // Nobody can get in, be led to it, or join it; the record is all that is left outside the scope.
    for (const who of ['ana', 'ana-colleague']) {
      expect((await w.as(who, a).get('/api/v1/workspace')).status).toBe(404);
      expect((await w.as(who).get('/api/v1/me')).body.data.workspaces).toEqual([]);
    }
    w.person('ana-friend');
    expect((await w.as('ana-friend').get('/api/v1/me')).body.data.invitations).toEqual([]);
    expect(globalOf(w, a).map((i) => i.sk)).toEqual(['META']);
    expect(await errorOf(workspaces.requestDeletion(w.root, a, 'Wattlebrook', 'ana'))).toMatchObject({ code: 'not_found' });

    // Inside the grace period the data is untouched (a request already running may still be writing).
    expect(await workspaces.purgeDeleted(w.root)).toEqual({ workspaces: 0, items: 0, objects: 0, pending: 1 });
    expect(itemsOf(w, a).length).toBeGreaterThan(5);

    w.clock.advance(16 * MINUTE);
    const purged = await workspaces.purgeDeleted(w.root);
    expect(purged).toMatchObject({ workspaces: 1, pending: 0 });
    expect(purged.items).toBeGreaterThan(5);
    expect(purged.objects).toBeGreaterThan(2);
    expect(itemsOf(w, a)).toEqual([]);
    expect(blobsOf(w, a)).toEqual([]);
    for (const table of TABLES) expect((await w.root.store.query(table, { index: 'ws', pk: scopePrefix(a, 1) })).items).toEqual([]);
    const tombstone = await workspaces.getWorkspace(w.root, a);
    expect(tombstone).toMatchObject({ workspaceId: a, name: '', createdBy: '', status: 'deleted', deletionRequestedBy: 'member' });
    expect(tombstone!.deletedAt).toBeDefined();
    const everything = JSON.stringify([w.root.store.dump(), [...w.root.blobs.objects.entries()]]);
    for (const gone of ['Wattlebrook', 'ana@example.org', 'ana-colleague', 'ana-friend@example.org']) expect(everything).not.toContain(gone);

    // The other workspace is exactly as it was, and still works.
    expect(itemsOf(w, b)).toEqual(before.items);
    expect(blobsOf(w, b)).toEqual(before.blobs);
    expect(globalOf(w, b)).toEqual(before.global);
    expect((await w.as('ben', b).get('/api/v1/use-cases')).body.data).toHaveLength(1);

    // Running again does nothing; a deleted workspace cannot be reached, restored or deleted again.
    expect(await workspaces.purgeDeleted(w.root)).toEqual({ workspaces: 0, items: 0, objects: 0, pending: 0 });
    expect((await w.as('ana', a).get('/api/v1/workspace')).status).toBe(404);
    expect(await errorOf(workspaces.restoreWorkspace(w.root, a))).toMatchObject({ code: 'conflict' });
    expect(await errorOf(workspaces.operatorDelete(w.root, a, 'again'))).toMatchObject({ code: 'conflict' });
    expect((await workspaces.listWorkspaces(w.root, 'deleted')).map((x) => x.workspaceId)).toEqual([a]);
  });

  it('resumes after an interruption', async () => {
    const w = world();
    const a = await populated(w, 'ana', 'Wattlebrook');
    await workspaces.requestDeletion(w.root, a, 'Wattlebrook', 'ana');
    w.clock.advance(16 * MINUTE);
    // Storage fails part-way through the purge: some items are gone, the workspace is still marked for deletion.
    const del = w.root.store.delete.bind(w.root.store);
    let allowed = 3;
    w.root.store.delete = async (...args) => {
      if (allowed-- <= 0) throw new StoreUnavailableError();
      return del(...args);
    };
    await expect(workspaces.purgeDeleted(w.root)).rejects.toBeInstanceOf(StoreUnavailableError);
    expect((await workspaces.getWorkspace(w.root, a))!.status).toBe('deleting');
    expect(itemsOf(w, a).length).toBeGreaterThan(0);
    w.root.store.delete = del;
    expect(await workspaces.purgeDeleted(w.root)).toMatchObject({ workspaces: 1, pending: 0 });
    expect(itemsOf(w, a)).toEqual([]);
    expect(blobsOf(w, a)).toEqual([]);
    expect((await workspaces.getWorkspace(w.root, a))!.status).toBe('deleted');
  });

  it('removes people again if any appeared after the request, and uses the bulk path when the store has one', async () => {
    const w = world();
    const a = await populated(w, 'ana', 'Wattlebrook');
    await workspaces.requestDeletion(w.root, a, 'Wattlebrook', 'ana');
    // A membership write that raced the deletion.
    await w.root.store.put('registry', { pk: `WORKSPACE#${a}`, sk: 'MEMBER#late', gsi1pk: 'USER#late', gsi1sk: `WORKSPACE#${a}`, workspaceId: a, userId: 'late', email: 'late@example.org', roles: ['administrator'], addedAt: 'x', addedBy: 'x', revision: 1 });
    expect((await w.as('late', a).get('/api/v1/workspace')).status).toBe(404); // the status alone keeps them out
    const batches: number[] = [];
    (w.root.store as { deleteMany?: unknown }).deleteMany = async (table: (typeof TABLES)[number], keys: Array<{ pk: string; sk: string }>) => {
      batches.push(keys.length);
      for (const k of keys) await w.root.store.delete(table, k.pk, k.sk);
    };
    w.clock.advance(16 * MINUTE);
    expect(await workspaces.purgeDeleted(w.root)).toMatchObject({ workspaces: 1 });
    expect(batches.length).toBeGreaterThan(1);
    expect(globalOf(w, a).map((i) => i.sk)).toEqual(['META']);
    expect(itemsOf(w, a)).toEqual([]);
  });

  it('the operator can delete an active or suspended workspace with a reason', async () => {
    const w = world();
    const a = await populated(w, 'ana', 'Wattlebrook');
    await workspaces.suspendWorkspace(w.root, a, 'abuse report');
    expect(await errorOf(workspaces.operatorDelete(w.root, a, ' '))).toMatchObject({ code: 'validation_failed' });
    expect(await workspaces.operatorDelete(w.root, a, 'abuse confirmed')).toMatchObject({ status: 'deleting', deletionRequestedBy: 'operator', deletionReason: 'abuse confirmed' });
    expect(await workspaces.purgeDeleted(w.root, { graceMinutes: 1 })).toMatchObject({ workspaces: 0, pending: 1 });
    expect(await workspaces.purgeDeleted(w.root, { graceMinutes: 0 })).toMatchObject({ workspaces: 1, pending: 0 });
    expect(await workspaces.getWorkspace(w.root, a)).toMatchObject({ status: 'deleted', name: '', deletionRequestedBy: 'operator' });
    expect((await workspaces.getWorkspace(w.root, a))!.deletionReason).toBeUndefined();
  });

  it('refuses to purge anything outside the workspace scope', async () => {
    const w = world();
    const a = await w.workspace('ana');
    // An item wrongly tagged for this workspace but stored under another key must stop the purge, not be deleted.
    await w.root.store.put('ledger', { pk: 'GLOBAL', sk: '1', wspk: scopePrefix(a, 1), wssk: 'x' });
    await expect(workspaces.purgeScope(w.root, { workspaceId: a, generation: 1 })).rejects.toThrow('refusing to purge');
    expect(await w.root.store.get('ledger', 'GLOBAL', '1')).toBeDefined();
    await expect(workspaces.purgeScope(w.root, { workspaceId: 'short', generation: 1 })).rejects.toThrow('invalid workspace scope');
  });
});
