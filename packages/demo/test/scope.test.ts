// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { AcpError, InMemoryBlobStore, InMemoryTableStore, type Item, type QueryInput, type TableName, type TableStore, type TransactOp } from '@acp/core';
import { ScopedBlobStore, ScopedTableStore, WORKSPACE_ID, scopePrefix } from '../src/index';

const A = scopePrefix('a'.repeat(24), 1);
const B = scopePrefix('b'.repeat(24), 1);
const cursorFor = (keys: unknown) => Buffer.from(JSON.stringify(keys)).toString('base64url');

/** A store without the optional bulk path, recording every call. */
class RecordingStore implements TableStore {
  readonly inner = new InMemoryTableStore();
  readonly calls: string[] = [];
  get(t: TableName, pk: string, sk: string) {
    this.calls.push(`get ${pk}`);
    return this.inner.get(t, pk, sk);
  }
  put(t: TableName, item: Item) {
    this.calls.push(`put ${item.pk}`);
    return this.inner.put(t, item);
  }
  delete(t: TableName, pk: string, sk: string) {
    return this.inner.delete(t, pk, sk);
  }
  query(t: TableName, q: QueryInput) {
    return this.inner.query(t, q);
  }
  transact(ops: TransactOp[]) {
    return this.inner.transact(ops);
  }
}

describe('scopePrefix', () => {
  it('builds a prefix for valid workspace ids and generations', () => {
    expect(scopePrefix('abc123'.repeat(4), 7)).toBe(`WS#${'abc123'.repeat(4)}#7#`);
    expect(WORKSPACE_ID.test('a'.repeat(40))).toBe(true);
  });

  it.each([
    ['a'.repeat(19), 1],
    ['a'.repeat(41), 1],
    ['A'.repeat(24), 1],
    ['a'.repeat(23) + '#', 1],
    ['a'.repeat(24), 0],
    ['a'.repeat(24), 1.5],
    ['a'.repeat(24), Number.NaN],
  ])('rejects workspace %s generation %s', (id, gen) => {
    expect(() => scopePrefix(id, gen)).toThrow('invalid workspace scope');
  });
});

describe('ScopedTableStore', () => {
  it('rejects malformed prefixes', () => {
    const inner = new InMemoryTableStore();
    for (const p of ['', 'WS#abc#1', 'ws#abc#1#', 'WS#ABC#1#', 'WS#abc#x#']) expect(() => new ScopedTableStore(inner, p)).toThrow('invalid scope prefix');
  });

  it('prefixes keys and index partitions and strips them on read', async () => {
    const inner = new InMemoryTableStore();
    const s = new ScopedTableStore(inner, A);
    await s.put('registry', { pk: 'X', sk: 'META', gsi1pk: 'G1', gsi1sk: 's', gsi2pk: 'G2', gsi2sk: 's', n: 1 });
    expect(inner.dump().registry).toEqual([{ pk: `${A}X`, sk: 'META', gsi1pk: `${A}G1`, gsi1sk: 's', gsi2pk: `${A}G2`, gsi2sk: 's', n: 1 }]);
    expect(await s.get('registry', 'X', 'META')).toEqual({ pk: 'X', sk: 'META', gsi1pk: 'G1', gsi1sk: 's', gsi2pk: 'G2', gsi2sk: 's', n: 1 });
    expect((await s.query('registry', { index: 'gsi1', pk: 'G1' })).items).toHaveLength(1);
    expect(await s.get('registry', 'missing', 'META')).toBeUndefined();
  });

  it('isolates scopes from each other', async () => {
    const inner = new InMemoryTableStore();
    const a = new ScopedTableStore(inner, A);
    const b = new ScopedTableStore(inner, B);
    await a.put('runs', { pk: 'R', sk: '1' });
    expect(await b.get('runs', 'R', '1')).toBeUndefined();
    expect((await b.query('runs', { pk: 'R' })).items).toEqual([]);
    await b.delete('runs', 'R', '1');
    expect(await a.get('runs', 'R', '1')).toBeDefined();
    await a.delete('runs', 'R', '1');
    expect(await a.get('runs', 'R', '1')).toBeUndefined();
  });

  it('caps the TTL of every written item at the workspace expiry', async () => {
    const inner = new InMemoryTableStore();
    const s = new ScopedTableStore(inner, A, 1000);
    await s.put('runs', { pk: 'a', sk: '1' });
    await s.put('runs', { pk: 'b', sk: '1', ttl: 500 });
    await s.put('runs', { pk: 'c', sk: '1', ttl: 5000 });
    await s.put('runs', { pk: 'd', sk: '1', ttl: 'soon' });
    const ttl = Object.fromEntries(inner.dump().runs!.map((i) => [i.pk.slice(A.length), i.ttl]));
    expect(ttl).toEqual({ a: 1000, b: 500, c: 1000, d: 1000 });
  });

  it('leaves TTLs alone without a workspace expiry', async () => {
    const inner = new InMemoryTableStore();
    await new ScopedTableStore(inner, A).put('runs', { pk: 'a', sk: '1', ttl: 9 });
    await new ScopedTableStore(inner, A).put('runs', { pk: 'b', sk: '1' });
    expect(inner.dump().runs!.map((i) => i.ttl)).toEqual([9, undefined]);
  });

  it('detects items that escaped their scope', async () => {
    const inner = new InMemoryTableStore();
    await inner.put('registry', { pk: `${A}X`, sk: 'META', gsi1pk: `${B}LEAK` });
    const err = await new ScopedTableStore(inner, A).get('registry', 'X', 'META').catch((e) => e);
    expect(err).toBeInstanceOf(AcpError);
    expect(err).toMatchObject({ code: 'internal_error', message: 'scope violation detected' });
  });

  it('pages with cursors bound to the scope', async () => {
    const inner = new InMemoryTableStore();
    const s = new ScopedTableStore(inner, A);
    for (const sk of ['1', '2', '3']) await s.put('runs', { pk: 'P', sk });
    const p1 = await s.query('runs', { pk: 'P', limit: 2 });
    expect(p1.items.map((i) => i.sk)).toEqual(['1', '2']);
    const p2 = await s.query('runs', { pk: 'P', limit: 2, cursor: p1.cursor });
    expect(p2.items.map((i) => i.sk)).toEqual(['3']);
    expect(p2.cursor).toBeUndefined();
    // The same cursor is refused in another workspace.
    await expect(new ScopedTableStore(inner, B).query('runs', { pk: 'P', cursor: p1.cursor })).rejects.toMatchObject({ code: 'validation_failed', message: 'pagination cursor does not belong to this workspace' });
  });

  it.each([
    ['not base64 json', '!!!'],
    ['truncated json', Buffer.from('{"pk":').toString('base64url')],
  ])('rejects an undecodable cursor (%s)', async (_label, cursor) => {
    const s = new ScopedTableStore(new InMemoryTableStore(), A);
    await expect(s.query('runs', { pk: 'P', cursor })).rejects.toMatchObject({ code: 'validation_failed', message: 'invalid pagination cursor' });
  });

  it.each([
    ['null', null],
    ['a number', 5],
    ['no key attributes', { sk: 'x' }],
    ['non-string pk', { pk: 7 }],
    ['an unscoped gsi key', { pk: `${A}P`, gsi1pk: 'GLOBAL' }],
  ])('rejects a cursor with %s', async (_label, keys) => {
    const s = new ScopedTableStore(new InMemoryTableStore(), A);
    await expect(s.query('runs', { pk: 'P', cursor: cursorFor(keys) })).rejects.toMatchObject({ message: 'pagination cursor does not belong to this workspace' });
  });

  it('scopes every transaction operation', async () => {
    const inner = new InMemoryTableStore();
    const s = new ScopedTableStore(inner, A, 77);
    await s.put('runs', { pk: 'old', sk: '1' });
    await s.put('runs', { pk: 'guard', sk: '1' });
    await s.transact([
      { type: 'put', table: 'runs', item: { pk: 'new', sk: '1', gsi2pk: 'IDX' } },
      { type: 'delete', table: 'runs', pk: 'old', sk: '1' },
      { type: 'check', table: 'runs', pk: 'guard', sk: '1', condition: { op: 'exists' } },
    ]);
    expect(inner.dump().runs!.map((i) => i.pk).sort()).toEqual([`${A}guard`, `${A}new`]);
    expect(inner.dump().runs!.find((i) => i.pk === `${A}new`)).toEqual({ pk: `${A}new`, sk: '1', gsi2pk: `${A}IDX`, ttl: 77 });
    // A check against the unscoped key would fail: the check was scoped too.
    await expect(s.transact([{ type: 'check', table: 'runs', pk: 'nothing-here', sk: '1', condition: { op: 'exists' } }])).rejects.toThrow('condition check failed');
  });

  it('uses the bulk path when available and falls back to single puts', async () => {
    class BulkStore extends InMemoryTableStore {
      readonly batches: string[][] = [];
      async putMany(table: TableName, items: Item[]) {
        this.batches.push(items.map((i) => i.pk));
        for (const i of items) await this.put(table, i);
      }
    }
    const bulk = new BulkStore();
    await new ScopedTableStore(bulk, A, 50).putMany('runs', [{ pk: 'a', sk: '1' }, { pk: 'b', sk: '1' }]);
    expect(bulk.batches).toEqual([[`${A}a`, `${A}b`]]);
    expect(bulk.dump().runs!.map((i) => i.ttl)).toEqual([50, 50]);
    const rec = new RecordingStore();
    await new ScopedTableStore(rec, A).putMany('runs', [{ pk: 'a', sk: '1' }, { pk: 'b', sk: '1' }]);
    expect(rec.calls).toEqual([`put ${A}a`, `put ${A}b`]);
  });
});

describe('ScopedBlobStore', () => {
  it('stores blobs under a per-workspace folder', async () => {
    const inner = new InMemoryBlobStore();
    const s = new ScopedBlobStore(inner, A);
    await s.putImmutable('config/x.md', 'body', 'text/markdown');
    expect([...inner.objects.keys()]).toEqual([`workspaces/${A.replace(/#/g, '_')}config/x.md`]);
    expect(await s.get('config/x.md')).toBe('body');
    expect(await new ScopedBlobStore(inner, B).get('config/x.md')).toBeUndefined();
  });

  it('rejects traversal and absolute keys', () => {
    const s = new ScopedBlobStore(new InMemoryBlobStore(), A);
    expect(() => s.get('../other/x')).toThrow('invalid blob key');
    expect(() => s.get('a/../../b')).toThrow('invalid blob key');
    expect(() => s.putImmutable('/etc/x', 'b', 't')).toThrow('invalid blob key');
  });
});
