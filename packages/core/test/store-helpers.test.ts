// SPDX-License-Identifier: Apache-2.0
// Unit tests for the storage port helpers, errors, ids and ports utilities.
import { describe, expect, it, vi } from 'vitest';
import {
  InMemoryTableStore,
  TABLES,
  and,
  attrIs,
  conditionHeld,
  decodeJsonCursor,
  deleteAll,
  evaluateCondition,
  mutateRevisioned,
  notExists,
  orConflict,
  putAll,
  queryAll,
  retryOnConflict,
  revisionIs,
  type Item,
  type TableStore,
} from '../src/store';
import { AcpError, ConditionFailedError, StoreUnavailableError, conflict, contention, forbidden, invalid, notFound, unauthenticated } from '../src/errors';
import { epochSeconds, isoNow, pad, prefixedId, systemClock, ulid, utcDay, utcMonth } from '../src/ids';
import { consoleLogger, redactFields } from '../src/ports';

const REDACTED = '[redacted]';

describe('orConflict', () => {
  it('returns the write result when it succeeds', async () => {
    await expect(orConflict(Promise.resolve(42), () => conflict('x'))).resolves.toBe(42);
  });
  it('maps a failed condition to the supplied error', async () => {
    const err = await orConflict(Promise.reject(new ConditionFailedError(1)), () => conflict('changed concurrently')).catch((e) => e);
    expect(err).toBeInstanceOf(AcpError);
    expect(err).toMatchObject({ code: 'conflict', status: 409, message: 'changed concurrently' });
  });
  it('propagates other errors unchanged', async () => {
    const boom = new StoreUnavailableError();
    const onConflict = vi.fn(() => conflict('x'));
    await expect(orConflict(Promise.reject(boom), onConflict)).rejects.toBe(boom);
    expect(onConflict).not.toHaveBeenCalled();
  });
  it('works against a real conditional put', async () => {
    const s = new InMemoryTableStore();
    await s.put('registry', { pk: 'a', sk: 'b' });
    await expect(orConflict(s.put('registry', { pk: 'a', sk: 'b' }, notExists), () => conflict('dup'))).rejects.toMatchObject({ code: 'conflict', message: 'dup' });
  });
});

describe('conditionHeld', () => {
  it('is true when the write applied and false when its condition failed', async () => {
    const s = new InMemoryTableStore();
    expect(await conditionHeld(s.put('ledger', { pk: 'p', sk: 's', v: 1 }, notExists))).toBe(true);
    expect(await conditionHeld(s.put('ledger', { pk: 'p', sk: 's', v: 2 }, notExists))).toBe(false);
    expect((await s.get('ledger', 'p', 's'))!.v).toBe(1);
  });
  it('propagates non-condition errors', async () => {
    const s = new InMemoryTableStore();
    s.unavailable = true;
    await expect(conditionHeld(s.put('ledger', { pk: 'p', sk: 's' }))).rejects.toBeInstanceOf(StoreUnavailableError);
  });
});

describe('retryOnConflict', () => {
  it('returns the first successful attempt and passes the attempt number', async () => {
    const seen: number[] = [];
    const out = await retryOnConflict(
      async (n) => {
        seen.push(n);
        if (n < 2) throw new ConditionFailedError();
        return `done@${n}`;
      },
      { attempts: 5, exhausted: () => contention('x') },
    );
    expect(out).toBe('done@2');
    expect(seen).toEqual([0, 1, 2]);
  });
  it('runs backoff between failed attempts with the attempt number', async () => {
    const backoff = vi.fn(async () => undefined);
    await retryOnConflict(
      async (n) => {
        if (n < 2) throw new ConditionFailedError();
        return n;
      },
      { attempts: 3, exhausted: () => contention('x'), backoff },
    );
    expect(backoff.mock.calls).toEqual([[0], [1]]);
  });
  it('throws exhausted() after the configured number of attempts', async () => {
    const attempt = vi.fn(async () => {
      throw new ConditionFailedError();
    });
    const backoff = vi.fn(async () => undefined);
    const err = await retryOnConflict(attempt, { attempts: 4, exhausted: () => contention('gave up'), backoff }).catch((e) => e);
    expect(attempt).toHaveBeenCalledTimes(4);
    // At least once between each pair of attempts (it currently also runs after the final attempt).
    expect(backoff.mock.calls.length).toBeGreaterThanOrEqual(3);
    expect(err).toMatchObject({ code: 'conflict', status: 409, retryable: true, message: 'gave up' });
  });
  it('with zero attempts throws exhausted() without calling attempt', async () => {
    const attempt = vi.fn(async () => 1);
    await expect(retryOnConflict(attempt, { attempts: 0, exhausted: () => contention('none') })).rejects.toMatchObject({ message: 'none' });
    expect(attempt).not.toHaveBeenCalled();
  });
  it('propagates non-condition errors immediately without retrying', async () => {
    const boom = invalid('bad');
    const attempt = vi.fn(async () => {
      throw boom;
    });
    const backoff = vi.fn(async () => undefined);
    await expect(retryOnConflict(attempt, { attempts: 5, exhausted: () => contention('x'), backoff })).rejects.toBe(boom);
    expect(attempt).toHaveBeenCalledTimes(1);
    expect(backoff).not.toHaveBeenCalled();
  });
});

interface Doc extends Item {
  revision: number;
  count: number;
  updatedAt?: string;
}

describe('mutateRevisioned', () => {
  const load = (s: TableStore) => async () => (await s.get('registry', 'D', 'META')) as Doc;
  it('applies the change, bumps the revision and stamps before the conditional put', async () => {
    const s = new InMemoryTableStore();
    await s.put('registry', { pk: 'D', sk: 'META', revision: 3, count: 1 });
    const out = await mutateRevisioned<Doc>(s, 'registry', {
      load: load(s),
      apply: (c) => ({ ...c, count: c.count + 1 }),
      attempts: 3,
      exhausted: () => contention('x'),
      stamp: (n) => (n.updatedAt = `rev-${n.revision}`),
    });
    expect(out).toMatchObject({ revision: 4, count: 2, updatedAt: 'rev-4' });
    expect(await s.get('registry', 'D', 'META')).toMatchObject({ revision: 4, count: 2, updatedAt: 'rev-4' });
  });
  it('returns the current item without writing when apply returns null', async () => {
    const s = new InMemoryTableStore();
    await s.put('registry', { pk: 'D', sk: 'META', revision: 1, count: 1 });
    const put = vi.spyOn(s, 'put');
    const out = await mutateRevisioned<Doc>(s, 'registry', { load: load(s), apply: () => null, attempts: 3, exhausted: () => contention('x') });
    expect(out).toMatchObject({ revision: 1, count: 1 });
    expect(put).not.toHaveBeenCalled();
  });
  it('gives apply a copy, so mutating it in place does not leak into the returned current item', async () => {
    const s = new InMemoryTableStore();
    await s.put('registry', { pk: 'D', sk: 'META', revision: 1, count: 1 });
    const out = await mutateRevisioned<Doc>(s, 'registry', {
      load: load(s),
      apply: (c) => {
        c.count = 99;
        return null;
      },
      attempts: 1,
      exhausted: () => contention('x'),
    });
    expect(out.count).toBe(1);
  });
  it('reloads and re-applies after a concurrent writer wins', async () => {
    const s = new InMemoryTableStore();
    await s.put('registry', { pk: 'D', sk: 'META', revision: 1, count: 0 });
    let raced = false;
    const out = await mutateRevisioned<Doc>(s, 'registry', {
      load: async () => {
        const cur = (await s.get('registry', 'D', 'META')) as Doc;
        if (!raced) {
          raced = true;
          // A concurrent writer bumps the revision after our read.
          await s.put('registry', { ...cur, revision: cur.revision + 1, count: cur.count + 10 });
        }
        return cur;
      },
      apply: (c) => ({ ...c, count: c.count + 1 }),
      attempts: 3,
      exhausted: () => contention('x'),
    });
    expect(out).toMatchObject({ revision: 3, count: 11 });
  });
  it('throws exhausted() when every conditional put fails', async () => {
    const s = new InMemoryTableStore();
    await s.put('registry', { pk: 'D', sk: 'META', revision: 1, count: 0 });
    let loads = 0;
    const err = await mutateRevisioned<Doc>(s, 'registry', {
      load: async () => {
        loads++;
        return { pk: 'D', sk: 'META', revision: 7, count: 0 }; // stale revision: the put condition never holds
      },
      apply: (c) => ({ ...c, count: 1 }),
      attempts: 3,
      exhausted: () => contention('too busy'),
    }).catch((e) => e);
    expect(loads).toBe(3);
    expect(err).toMatchObject({ code: 'conflict', retryable: true, message: 'too busy' });
    expect((await s.get('registry', 'D', 'META'))!.count).toBe(0);
  });
  it('propagates load and apply errors without retrying', async () => {
    const s = new InMemoryTableStore();
    const loadErr = notFound('doc');
    const loader = vi.fn(async () => {
      throw loadErr;
    });
    await expect(mutateRevisioned<Doc>(s, 'registry', { load: loader, apply: (c) => c, attempts: 3, exhausted: () => contention('x') })).rejects.toBe(loadErr);
    expect(loader).toHaveBeenCalledTimes(1);
    await s.put('registry', { pk: 'D', sk: 'META', revision: 1, count: 0 });
    await expect(
      mutateRevisioned<Doc>(s, 'registry', {
        load: load(s),
        apply: () => {
          throw conflict('retired');
        },
        attempts: 3,
        exhausted: () => contention('x'),
      }),
    ).rejects.toMatchObject({ code: 'conflict', message: 'retired', retryable: false });
  });
});

describe('conditions, putAll and queryAll', () => {
  it('evaluates exists/eq/and conditions', () => {
    const item = { pk: 'a', sk: 'b', status: 'x', revision: 2 };
    expect(evaluateCondition(undefined, undefined)).toBe(true);
    expect(evaluateCondition({ op: 'exists' }, item)).toBe(true);
    expect(evaluateCondition({ op: 'exists' }, undefined)).toBe(false);
    expect(evaluateCondition(attrIs('status', 'x'), item)).toBe(true);
    expect(evaluateCondition(attrIs('status', 'x'), undefined)).toBe(false);
    expect(evaluateCondition(and(attrIs('status', 'x'), revisionIs(2)), item)).toBe(true);
    expect(evaluateCondition(and(attrIs('status', 'x'), revisionIs(3)), item)).toBe(false);
    expect(revisionIs(0)).toBe(notExists);
  });
  it('putAll uses putMany in 500-item chunks when available, otherwise individual puts', async () => {
    const items = Array.from({ length: 1001 }, (_, i) => ({ pk: 'P', sk: pad(i) }));
    const chunks: number[] = [];
    const bulk: TableStore = Object.assign(new InMemoryTableStore(), {
      putMany: async (_t: string, xs: Item[]) => {
        chunks.push(xs.length);
      },
    });
    await putAll(bulk, 'ledger', items);
    expect(chunks).toEqual([500, 500, 1]);
    const s = new InMemoryTableStore();
    await putAll(s, 'ledger', items.slice(0, 30), 7);
    expect((await queryAll(s, 'ledger', { pk: 'P' })).length).toBe(30);
  });
  it('queryAll follows cursors and respects maxItems', async () => {
    const s = new InMemoryTableStore();
    for (let i = 0; i < 12; i++) await s.put('ledger', { pk: 'Q', sk: pad(i) });
    expect((await queryAll(s, 'ledger', { pk: 'Q', limit: 5 })).map((i) => i.sk)).toEqual(Array.from({ length: 12 }, (_, i) => pad(i)));
    expect((await queryAll(s, 'ledger', { pk: 'Q', limit: 5 }, 7)).length).toBe(7);
  });
  it('rejects malformed cursors and oversized or self-overlapping transactions', async () => {
    const s = new InMemoryTableStore();
    await s.put('ledger', { pk: 'Q', sk: '1' });
    await expect(s.query('ledger', { pk: 'Q', cursor: Buffer.from('{"pk":1}').toString('base64url') })).rejects.toThrow(/invalid cursor/);
    const ops = Array.from({ length: 101 }, (_, i) => ({ type: 'put' as const, table: 'ledger' as const, item: { pk: 'T', sk: String(i) } }));
    await expect(s.transact(ops)).rejects.toThrow(/exceeds 100/);
    await expect(
      s.transact([
        { type: 'put', table: 'ledger', item: { pk: 'T', sk: '1' } },
        { type: 'check', table: 'ledger', pk: 'T', sk: '1', condition: notExists },
      ]),
    ).rejects.toThrow(/same item twice/);
  });
  it('transact supports delete and check operations', async () => {
    const s = new InMemoryTableStore();
    await s.put('ledger', { pk: 'A', sk: '1' });
    await s.put('ledger', { pk: 'B', sk: '1', status: 'ok' });
    await s.transact([
      { type: 'delete', table: 'ledger', pk: 'A', sk: '1', condition: { op: 'exists' } },
      { type: 'check', table: 'ledger', pk: 'B', sk: '1', condition: attrIs('status', 'ok') },
    ]);
    expect(await s.get('ledger', 'A', '1')).toBeUndefined();
    await expect(s.transact([{ type: 'check', table: 'ledger', pk: 'B', sk: '1', condition: attrIs('status', 'no') }])).rejects.toMatchObject({ failedIndex: 0 });
    await expect(s.delete('ledger', 'B', '1', attrIs('status', 'no'))).rejects.toBeInstanceOf(ConditionFailedError);
  });
  it('dump and load round-trip items; an unavailable store fails every operation', async () => {
    const s = new InMemoryTableStore();
    await s.put('audit', { pk: 'x', sk: 'y', v: 1 });
    const copy = new InMemoryTableStore();
    copy.load(s.dump());
    expect(await copy.get('audit', 'x', 'y')).toEqual({ pk: 'x', sk: 'y', v: 1 });
    copy.unavailable = true;
    await expect(copy.get('audit', 'x', 'y')).rejects.toBeInstanceOf(StoreUnavailableError);
    await expect(copy.query('audit', { pk: 'x' })).rejects.toBeInstanceOf(StoreUnavailableError);
  });
});

describe('InMemoryTableStore', () => {
  it('has the four tables the service uses', () => {
    expect([...TABLES]).toEqual(['registry', 'config', 'ledger', 'audit']);
  });
  it('enforces conditions and all-or-nothing transactions', async () => {
    const s = new InMemoryTableStore();
    await s.put('registry', { pk: 'a', sk: '1', revision: 1 }, notExists);
    await expect(s.put('registry', { pk: 'a', sk: '1', revision: 1 }, notExists)).rejects.toBeInstanceOf(ConditionFailedError);
    await expect(
      s.transact([
        { type: 'put', table: 'registry', item: { pk: 'b', sk: '1' }, condition: notExists },
        { type: 'put', table: 'registry', item: { pk: 'a', sk: '1', revision: 2 }, condition: revisionIs(5) },
      ]),
    ).rejects.toMatchObject({ failedIndex: 1 });
    expect(await s.get('registry', 'b', '1')).toBeUndefined();
    expect((await s.get('registry', 'a', '1'))!.revision).toBe(1);
    // A transaction may span tables, and still applies as one.
    await s.transact([
      { type: 'put', table: 'registry', item: { pk: 'b', sk: '1' }, condition: notExists },
      { type: 'put', table: 'audit', item: { pk: 'e', sk: '1' }, condition: notExists },
    ]);
    expect(await s.get('audit', 'e', '1')).toEqual({ pk: 'e', sk: '1' });
  });
  it('queries with prefixes, ranges, indexes and opaque cursors', async () => {
    const s = new InMemoryTableStore();
    for (let i = 0; i < 5; i++) await s.put('ledger', { pk: 'P', sk: `ITEM#${i}`, gsi1pk: 'G', gsi1sk: `${4 - i}` });
    await s.put('ledger', { pk: 'P', sk: 'OTHER#0' });
    await s.put('ledger', { pk: 'P2', sk: 'ITEM#9' });
    const p1 = await s.query('ledger', { pk: 'P', skPrefix: 'ITEM#', limit: 2 });
    expect(p1.items.map((i) => i.sk)).toEqual(['ITEM#0', 'ITEM#1']);
    expect(p1.cursor).toMatch(/^[A-Za-z0-9_-]+$/);
    const p2 = await s.query('ledger', { pk: 'P', skPrefix: 'ITEM#', limit: 2, cursor: p1.cursor });
    expect(p2.items.map((i) => i.sk)).toEqual(['ITEM#2', 'ITEM#3']);
    const p3 = await s.query('ledger', { pk: 'P', skPrefix: 'ITEM#', limit: 2, cursor: p2.cursor });
    expect(p3.items.map((i) => i.sk)).toEqual(['ITEM#4']);
    expect(p3.cursor).toBeUndefined();
    const g = await s.query('ledger', { index: 'gsi1', pk: 'G', skFrom: '1', skTo: '3', descending: true });
    expect(g.items.map((i) => i.gsi1sk)).toEqual(['3', '2', '1']);
    // Items without the index keys are not in the index; other tables are separate.
    expect((await s.query('ledger', { index: 'gsi1', pk: 'G' })).items).toHaveLength(5);
    expect((await s.query('registry', { pk: 'P' })).items).toEqual([]);
  });
  it('returns copies so callers cannot change what is stored', async () => {
    const s = new InMemoryTableStore();
    const mine = { pk: 'a', sk: '1', list: [1] };
    await s.put('registry', mine);
    mine.list.push(9);
    const got = await s.get('registry', 'a', '1');
    (got!.list as number[]).push(2);
    const queried = (await s.query('registry', { pk: 'a' })).items[0]!;
    (queried.list as number[]).push(3);
    expect((await s.get('registry', 'a', '1'))!.list).toEqual([1]);
  });
  it('a cursor that is not one of its own is a validation error, not a crash', async () => {
    const s = new InMemoryTableStore();
    await s.put('ledger', { pk: 'Q', sk: '1' });
    for (const cursor of ['not-json', Buffer.from('[]').toString('base64url'), Buffer.from('{"pk":1}').toString('base64url')]) {
      await expect(s.query('ledger', { pk: 'Q', cursor }), cursor).rejects.toMatchObject({ code: 'validation_failed', status: 422 });
    }
    const isPair = (v: unknown): v is { a: string } => typeof (v as { a?: unknown })?.a === 'string';
    expect(decodeJsonCursor(Buffer.from('{"a":"x"}').toString('base64url'), isPair)).toEqual({ a: 'x' });
    expect(() => decodeJsonCursor(Buffer.from('{"a":1}').toString('base64url'), isPair)).toThrow(expect.objectContaining({ code: 'validation_failed' }));
    expect(() => decodeJsonCursor('%%%', isPair)).toThrow(expect.objectContaining({ code: 'validation_failed' }));
  });
  it('deleteAll removes exactly the items it is given', async () => {
    const s = new InMemoryTableStore();
    for (let i = 0; i < 7; i++) await s.put('ledger', { pk: 'D', sk: pad(i) });
    await s.put('ledger', { pk: 'KEEP', sk: '1' });
    const doomed = await queryAll(s, 'ledger', { pk: 'D' });
    await deleteAll(s, 'ledger', doomed.slice(0, 5));
    expect((await queryAll(s, 'ledger', { pk: 'D' })).map((i) => i.sk)).toEqual([pad(5), pad(6)]);
    expect(await s.get('ledger', 'KEEP', '1')).toBeDefined();
  });
});

describe('errors', () => {
  it('helper constructors carry code, status and retryability', () => {
    expect(unauthenticated()).toMatchObject({ code: 'unauthenticated', status: 401, retryable: false, message: 'authentication required' });
    expect(unauthenticated('token expired').message).toBe('token expired');
    expect(contention('busy')).toMatchObject({ code: 'conflict', status: 409, retryable: true });
    expect(conflict('c', { a: 1 })).toMatchObject({ code: 'conflict', status: 409, retryable: false, details: { a: 1 } });
    expect(notFound()).toMatchObject({ code: 'not_found', status: 404, message: 'resource not found' });
    expect(forbidden()).toMatchObject({ code: 'forbidden', status: 403 });
    expect(invalid('bad')).toMatchObject({ code: 'validation_failed', status: 422 });
  });
  it('AcpError defaults status from the code table and retryability from the retryable set', () => {
    expect(new AcpError('rate_limited', 'x')).toMatchObject({ status: 429, retryable: true, name: 'AcpError' });
    expect(new AcpError('dependency_unavailable', 'x')).toMatchObject({ status: 503, retryable: true });
    expect(new AcpError('payload_too_large', 'x')).toMatchObject({ status: 413, retryable: false });
    expect(new AcpError('forbidden', 'x')).toMatchObject({ status: 403, retryable: false });
    expect(new AcpError('rate_limited', 'x', { status: 400, retryable: false })).toMatchObject({ status: 400, retryable: false });
  });
  it('store errors carry index and cause', () => {
    expect(new ConditionFailedError(3)).toMatchObject({ failedIndex: 3, name: 'ConditionFailedError' });
    const cause = new Error('net');
    expect(new StoreUnavailableError(cause)).toMatchObject({ name: 'StoreUnavailableError', cause });
  });
});

describe('ids', () => {
  it('ULIDs sort by time and are unique within a millisecond', () => {
    const a = ulid(1000);
    const b = ulid(2000);
    expect(a < b).toBe(true);
    expect(a).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
    expect(new Set(Array.from({ length: 200 }, () => ulid(1000))).size).toBe(200);
  });
  it('ULIDs encode the timestamp prefix and prefixed ids are lowercase', () => {
    expect(ulid(0).slice(0, 10)).toBe('0000000000');
    expect(ulid(31).slice(0, 10)).toBe('000000000Z');
    expect(prefixedId('ben', 1000)).toMatch(/^ben_[0-9a-z]{26}$/);
  });
  it('date helpers', () => {
    const d = new Date('2026-03-04T05:06:07.890Z');
    expect(isoNow({ now: () => d })).toBe('2026-03-04T05:06:07.890Z');
    expect(utcDay(d)).toBe('2026-03-04');
    expect(utcDay('2026-03-04T23:00:00Z')).toBe('2026-03-04');
    expect(utcMonth(d)).toBe('2026-03');
    expect(utcMonth('2026-11-30')).toBe('2026-11');
    expect(pad(42)).toBe('0000000042');
    expect(pad(7, 3)).toBe('007');
    expect(epochSeconds(d)).toBe(Math.floor(d.getTime() / 1000));
    expect(systemClock.now()).toBeInstanceOf(Date);
  });
});

describe('ports', () => {
  it('redactFields drops sensitive keys recursively and keeps arrays and scalars', () => {
    expect(redactFields(undefined)).toEqual({});
    expect(
      redactFields({ useCaseId: 'a', prompt: 'secret text', nested: { Authorization: 'Bearer x', count: 2, deeper: { outputTokens: 5, ok: true } }, list: [1, 2] }),
    ).toEqual({ useCaseId: 'a', prompt: '[redacted]', nested: { Authorization: '[redacted]', count: 2, deeper: { outputTokens: '[redacted]', ok: true } }, list: [1, 2] });
  });
  it('consoleLogger writes redacted structured JSON', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      consoleLogger.info('hello', { password: 'p', n: 1 });
      consoleLogger.warn('careful');
      consoleLogger.error('bad', { token: 't' });
      expect(JSON.parse(log.mock.calls[0]![0] as string)).toEqual({ level: 'info', msg: 'hello', password: REDACTED, n: 1 });
      expect(JSON.parse(warn.mock.calls[0]![0] as string)).toEqual({ level: 'warn', msg: 'careful' });
      expect(JSON.parse(error.mock.calls[0]![0] as string)).toEqual({ level: 'error', msg: 'bad', token: REDACTED });
    } finally {
      log.mockRestore();
      warn.mockRestore();
      error.mockRestore();
    }
  });
});
