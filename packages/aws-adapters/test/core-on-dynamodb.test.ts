// SPDX-License-Identifier: Apache-2.0
// Runs the workspace flows (setting up, membership, isolation, deletion) through DynamoDbTableStore against the
// strict command emulator: the same router and services as production, with DynamoDB expressions really built.
// In-process only: nothing here is AWS evidence.
import { describe, expect, it } from 'vitest';
import { TABLES, scopePrefix, workspaceService, type TableStore } from '@acp/core';
import { DynamoDbTableStore } from '../src/index';
import { FakeDocumentClient } from './fake-dynamodb';
import { useCaseBody, world } from '../../core/test/workspace-fixtures';

function dynamoWorld() {
  const fake = new FakeDocumentClient();
  const w = world();
  const store = new DynamoDbTableStore({ tablePrefix: 'acp-acp-', client: fake, batchRetry: { attempts: 5, baseDelayMs: 1 } });
  (w.root as { store: TableStore }).store = store;
  const all = () => [...fake.tables.values()].flatMap((t) => [...t.values()]);
  return { w, fake, store, all };
}

describe('workspaces on DynamoDbTableStore', () => {
  it('creates a workspace, registers a use case and keeps two organisations apart', async () => {
    const { w, fake, all } = dynamoWorld();
    const a = await w.workspace('ana', 'Wattlebrook');
    const b = await w.workspace('ben', 'Hillside');
    expect(fake.calls).toContain('TransactWriteCommand');
    expect((await w.as('ana', a).post('/api/v1/use-cases', useCaseBody('helper', { name: 'Wattlebrook helper' }))).status).toBe(201);
    expect((await w.as('ben', b).post('/api/v1/use-cases', useCaseBody('helper', { name: 'Hillside helper' }))).status).toBe(201);
    expect((await w.as('ana', a).get('/api/v1/use-cases/helper')).body.data.name).toBe('Wattlebrook helper');
    expect((await w.as('ben', b).get('/api/v1/use-cases/helper')).body.data.name).toBe('Hillside helper');
    expect((await w.as('ben', a).get('/api/v1/use-cases/helper')).status).toBe(404);
    expect((await w.as('ana').get('/api/v1/me')).body.data.workspace).toMatchObject({ workspaceId: a, currency: 'AUD' });
    // Every item is either a global record or carries its workspace's prefix and index keys.
    for (const item of all()) {
      const pk = String(item.pk);
      if (pk.startsWith('WS#')) expect(item.wspk === scopePrefix(a, 1) || item.wspk === scopePrefix(b, 1)).toBe(true);
      else expect(pk.startsWith('WORKSPACE#') && item.wspk === undefined).toBe(true);
      if (item.wspk) expect(pk.startsWith(String(item.wspk))).toBe(true);
    }
    expect([...fake.tables.keys()].sort()).toEqual(expect.arrayContaining(['acp-acp-audit', 'acp-acp-config', 'acp-acp-registry']));
  });

  it('invites, accepts and protects the last administrator under real conditional writes', async () => {
    const { w } = dynamoWorld();
    const a = await w.workspace('ana');
    await w.join(a, 'ana', 'ben', ['administrator']);
    const results = await Promise.all([w.as('ana', a).put('/api/v1/members/ben', { roles: ['owner'] }), w.as('ben', a).put('/api/v1/members/ana', { roles: ['owner'] })]);
    expect(results.map((r) => r.status).every((s) => [200, 403, 409].includes(s))).toBe(true);
    expect((await workspaceService.listMembers(w.root, a)).filter((m) => m.roles.includes('administrator')).length).toBeGreaterThanOrEqual(1);
    w.person('cat');
    const inv = (await w.as(results[0]!.status === 200 ? 'ana' : 'ben', a).post('/api/v1/invitations', { email: 'cat@example.org', roles: ['cfo'] })).body.data.invitationId;
    const both = await Promise.all([w.as('cat').post(`/api/v1/invitations/${inv}/accept`), w.as('cat').post(`/api/v1/invitations/${inv}/accept`)]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
  });

  it('lists a workspace through index ws in pages, with cursors a workspace cannot use', async () => {
    const { w, store } = dynamoWorld();
    const a = await w.workspace('ana');
    const prefix = scopePrefix(a, 1);
    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await store.query('config', { index: 'ws', pk: prefix, limit: 2, cursor });
      expect(page.items.length).toBeLessThanOrEqual(2);
      seen.push(...page.items.map((i) => `${i.pk}|${i.sk}`));
      cursor = page.cursor;
    } while (cursor);
    expect(seen.length).toBeGreaterThan(3);
    expect(new Set(seen).size).toBe(seen.length);
    expect(seen.every((k) => k.startsWith(prefix))).toBe(true);
    const ctx = workspaceService.workspaceContext(w.root, (await workspaceService.getWorkspace(w.root, a))!);
    await expect(ctx.store.query('config', { index: 'ws', pk: prefix })).rejects.toMatchObject({ code: 'internal_error' });
  });

  it('deletes one workspace completely with batch deletes and leaves the other untouched', async () => {
    const { w, fake, store, all } = dynamoWorld();
    const a = await w.workspace('ana', 'Wattlebrook');
    const b = await w.workspace('ben', 'Hillside');
    for (const [who, id] of [['ana', a], ['ben', b]] as const) {
      for (let n = 0; n < 30; n++) expect((await w.as(who, id).post('/api/v1/use-cases', useCaseBody(`case-${n}`))).status).toBe(201);
    }
    const others = () => JSON.stringify(all().filter((i) => String(i.pk).startsWith(scopePrefix(b, 1)) || i.pk === `WORKSPACE#${b}`).sort((x, y) => `${x.pk}|${x.sk}`.localeCompare(`${y.pk}|${y.sk}`)));
    const before = others();
    expect((await w.as('ana', a).del('/api/v1/workspace', { confirmName: 'Wattlebrook' })).status).toBe(200);
    expect((await w.as('ana', a).get('/api/v1/use-cases')).status).toBe(404);
    w.clock.advance(20 * 60_000);
    fake.calls.length = 0;
    fake.unprocessedRounds = 2; // DynamoDB hands some deletes back: they are retried, not lost
    const purged = await workspaceService.purgeDeleted(w.root);
    expect(purged).toMatchObject({ workspaces: 1, pending: 0 });
    expect(purged.items).toBeGreaterThan(60);
    expect(fake.calls.filter((c) => c === 'BatchWriteCommand').length).toBeGreaterThan(3);
    expect(all().filter((i) => String(i.pk).startsWith(scopePrefix(a, 1)))).toEqual([]);
    for (const table of TABLES) expect((await store.query(table, { index: 'ws', pk: scopePrefix(a, 1) })).items).toEqual([]);
    expect(await workspaceService.getWorkspace(w.root, a)).toMatchObject({ status: 'deleted', name: '' });
    expect(others()).toBe(before);
    expect((await w.as('ben', b).get('/api/v1/use-cases?limit=200')).body.data).toHaveLength(30);
  });

  it('fails closed when DynamoDB is unavailable while the workspace is being resolved', async () => {
    const { w, fake } = dynamoWorld();
    const a = await w.workspace('ana');
    fake.failNext = { name: 'ServiceUnavailableException' };
    const r = await w.as('ana', a).get('/api/v1/use-cases');
    expect(r.status).toBe(503);
    expect(r.body.error).toMatchObject({ code: 'dependency_unavailable', retryable: true });
    expect((await w.as('ana', a).get('/api/v1/use-cases')).status).toBe(200);
  });
});
