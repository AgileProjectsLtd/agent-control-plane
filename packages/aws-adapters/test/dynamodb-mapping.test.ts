// SPDX-License-Identifier: Apache-2.0
// DynamoDbTableStore request building and error mapping with a scripted fake client (no network).
import { describe, expect, it } from 'vitest';
import { ConditionFailedError, StoreUnavailableError, attrIs, notExists, type Condition } from '@acp/core';
import { BATCH_WRITE_MAX, DynamoDbTableStore, buildCondition, decodeCursor, encodeCursor } from '../src/index';

type Cmd = { constructor: { name: string }; input: Record<string, any> };
const scripted = (fn: (c: Cmd) => unknown) => {
  const calls: Cmd[] = [];
  return {
    calls,
    send: async (c: object) => {
      calls.push(c as Cmd);
      const r = fn(c as Cmd);
      if (r instanceof Error || (r && typeof r === 'object' && 'thrown' in r)) throw r instanceof Error ? r : (r as { thrown: unknown }).thrown;
      return (r ?? {}) as Record<string, unknown>;
    },
  };
};
const err = (name: string, extra: Record<string, unknown> = {}) => Object.assign(new Error(name), { name }, extra);
const store = (fn: (c: Cmd) => unknown) => {
  const client = scripted(fn);
  return { client, s: new DynamoDbTableStore({ tablePrefix: 'acp-t-', client, batchRetry: { attempts: 2, baseDelayMs: 1 } }) };
};

describe('buildCondition', () => {
  it('supports exists and rejects empty conjunctions', () => {
    expect(buildCondition({ op: 'exists' })).toEqual({ expression: 'attribute_exists(#pk)', names: { '#pk': 'pk' }, values: {} });
    expect(() => buildCondition({ op: 'and', conditions: [] })).toThrow('empty and-condition');
    expect(buildCondition(attrIs('state', 'x'), 'z').expression).toBe('#z0 = :z0');
  });
});

describe('cursors', () => {
  it('encodes nothing for the last page and rejects non-object or incomplete cursors', () => {
    expect(encodeCursor(undefined)).toBeUndefined();
    const enc = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');
    for (const bad of [[], 'x', null, { pk: 'a' }, { pk: 'a', sk: 1 }, { pk: 'a', sk: 'x'.repeat(2049) }]) expect(() => decodeCursor(enc(bad))).toThrow('invalid cursor');
  });
});

describe('request building', () => {
  const { s } = store(() => ({}));
  it('builds single-sided range queries and clamps the limit', () => {
    expect(s.buildQuery('audit', { pk: 'P', skFrom: 'b' })).toMatchObject({ KeyConditionExpression: '#pk = :pk AND #sk >= :from', ExpressionAttributeValues: { ':pk': 'P', ':from': 'b' }, Limit: 1000, ScanIndexForward: true });
    expect(s.buildQuery('audit', { pk: 'P', skTo: 'y', limit: 0 })).toMatchObject({ KeyConditionExpression: '#pk = :pk AND #sk <= :to', Limit: 1 });
    expect(s.buildQuery('audit', { pk: 'P', skFrom: 'a', skTo: 'b', limit: 5000 })).toMatchObject({ KeyConditionExpression: '#pk = :pk AND #sk BETWEEN :from AND :to', Limit: 1000 });
    expect(s.buildQuery('audit', { pk: 'P', skPrefix: 'A#' }).KeyConditionExpression).toBe('#pk = :pk AND begins_with(#sk, :pre)');
    expect(s.buildQuery('audit', { pk: 'P' }).KeyConditionExpression).toBe('#pk = :pk');
  });

  it('intersects a prefix with an upper bound and keeps a narrower range', () => {
    const q = s.buildQuery('audit', { pk: 'P', skPrefix: 'A#', skTo: 'A#5' });
    expect(q.ExpressionAttributeValues).toMatchObject({ ':from': 'A#', ':to': 'A#5' });
    const wide = s.buildQuery('audit', { pk: 'P', skPrefix: 'A#', skFrom: '0', skTo: 'Z' });
    expect(wide.ExpressionAttributeValues).toMatchObject({ ':from': 'A#', ':to': 'A#￿' });
  });

  it('decodes the cursor into ExclusiveStartKey', () => {
    expect(s.buildQuery('audit', { pk: 'P', cursor: encodeCursor({ pk: 'P', sk: 'S' }) }).ExclusiveStartKey).toEqual({ pk: 'P', sk: 'S' });
  });

  it('builds transactions with per-operation placeholders and validates them', () => {
    const t = s.buildTransaction([
      { type: 'put', table: 'ledger', item: { pk: 'a', sk: 'b' } },
      { type: 'delete', table: 'ledger', pk: 'c', sk: 'd', condition: attrIs('v', 1) },
      { type: 'check', table: 'registry', pk: 'e', sk: 'f', condition: notExists },
    ]);
    expect(t.TransactItems).toEqual([
      { Put: { TableName: 'acp-t-ledger', Item: { pk: 'a', sk: 'b' } } },
      { Delete: { TableName: 'acp-t-ledger', Key: { pk: 'c', sk: 'd' }, ConditionExpression: '#t1_0 = :t1_0', ExpressionAttributeNames: { '#t1_0': 'v' }, ExpressionAttributeValues: { ':t1_0': 1 } } },
      { ConditionCheck: { TableName: 'acp-t-registry', Key: { pk: 'e', sk: 'f' }, ConditionExpression: 'attribute_not_exists(#pk)', ExpressionAttributeNames: { '#pk': 'pk' } } },
    ]);
    expect(s.buildTransaction([{ type: 'check', table: 'registry', pk: 'e', sk: 'f', condition: attrIs('state', 'active') }]).TransactItems![0]!.ConditionCheck).toMatchObject({ ExpressionAttributeValues: { ':t0_0': 'active' } });
    expect(() => s.buildTransaction([])).toThrow('empty transaction');
    expect(() => s.buildTransaction(Array.from({ length: 101 }, () => ({ type: 'put' as const, table: 'ledger' as const, item: { pk: 'a', sk: 'b' } })))).toThrow('exceeds 100');
    expect(() => s.buildTransaction([{ type: 'check', table: 'registry', pk: 'a', sk: 'b' } as never])).toThrow('check operation requires a condition');
  });
});

describe('commands', () => {
  it('get reads consistently; put and delete attach conditions only when given', async () => {
    const { s, client } = store((c) => (c.constructor.name === 'GetCommand' ? { Item: { pk: 'a', sk: 'b', v: 1 } } : {}));
    expect(await s.get('registry', 'a', 'b')).toEqual({ pk: 'a', sk: 'b', v: 1 });
    await s.put('registry', { pk: 'a', sk: 'b' });
    await s.put('registry', { pk: 'a', sk: 'b' }, notExists);
    await s.put('registry', { pk: 'a', sk: 'b' }, attrIs('v', 2));
    await s.delete('registry', 'a', 'b');
    await s.delete('registry', 'a', 'b', { op: 'exists' } as Condition);
    await s.delete('registry', 'a', 'b', attrIs('v', 2));
    const inputs = client.calls.map((c) => c.input);
    expect(inputs[0]).toEqual({ TableName: 'acp-t-registry', Key: { pk: 'a', sk: 'b' }, ConsistentRead: true });
    expect(inputs[1]).toEqual({ TableName: 'acp-t-registry', Item: { pk: 'a', sk: 'b' } });
    expect(inputs[2]).toEqual({ TableName: 'acp-t-registry', Item: { pk: 'a', sk: 'b' }, ConditionExpression: 'attribute_not_exists(#pk)', ExpressionAttributeNames: { '#pk': 'pk' } });
    expect(inputs[3]).toMatchObject({ ExpressionAttributeValues: { ':c0': 2 } });
    expect(inputs[4]).toEqual({ TableName: 'acp-t-registry', Key: { pk: 'a', sk: 'b' } });
    expect(inputs[5]).toEqual({ TableName: 'acp-t-registry', Key: { pk: 'a', sk: 'b' }, ConditionExpression: 'attribute_exists(#pk)', ExpressionAttributeNames: { '#pk': 'pk' } });
    expect(inputs[6]).toMatchObject({ ConditionExpression: '#c0 = :c0', ExpressionAttributeValues: { ':c0': 2 } });
  });

  it('query returns items and an opaque cursor', async () => {
    const { s } = store(() => ({ Items: [{ pk: 'P', sk: '1' }], LastEvaluatedKey: { pk: 'P', sk: '1' } }));
    const r = await s.query('audit', { pk: 'P' });
    expect(r.items).toEqual([{ pk: 'P', sk: '1' }]);
    expect(decodeCursor(r.cursor!)).toEqual({ pk: 'P', sk: '1' });
    const empty = await store(() => ({})).s.query('audit', { pk: 'P' });
    expect(empty).toEqual({ items: [], cursor: undefined });
  });

  it('putMany is a no-op for no items and splits into 25-item batches', async () => {
    const { s, client } = store(() => ({}));
    await s.putMany('ledger', []);
    expect(client.calls).toHaveLength(0);
    await s.putMany('ledger', Array.from({ length: BATCH_WRITE_MAX + 1 }, (_, i) => ({ pk: `p${i}`, sk: 's' })));
    expect(client.calls.map((c) => c.input.RequestItems['acp-t-ledger'].length)).toEqual([25, 1]);
  });
});

describe('error mapping', () => {
  const failWith = (e: unknown) => store(() => ({ thrown: e })).s;

  it('maps conditional failures and transaction conflicts to ConditionFailedError', async () => {
    const e1 = await failWith(err('ConditionalCheckFailedException')).put('ledger', { pk: 'a', sk: 'b' }, notExists).catch((x) => x);
    expect(e1).toBeInstanceOf(ConditionFailedError);
    expect(e1.failedIndex).toBe(0);
    const tx = [{ type: 'put' as const, table: 'ledger' as const, item: { pk: 'a', sk: 'b' } }];
    const conflict = await failWith(err('TransactionCanceledException', { CancellationReasons: [{ Code: 'TransactionConflict' }] })).transact(tx).catch((x) => x);
    expect(conflict).toMatchObject({ name: 'ConditionFailedError', failedIndex: 0 });
    const noReasons = await failWith(err('TransactionCanceledException')).transact(tx).catch((x) => x);
    expect(noReasons).toBeInstanceOf(ConditionFailedError);
    expect(noReasons.failedIndex).toBeUndefined();
    const other = await failWith(err('TransactionCanceledException', { CancellationReasons: [null, { Code: 'ValidationError' }] })).transact(tx).catch((x) => x);
    expect(other).toBeInstanceOf(ConditionFailedError);
    expect(other.failedIndex).toBeUndefined();
    await expect(failWith(err('TransactionConflictException')).transact(tx)).rejects.toBeInstanceOf(ConditionFailedError);
    const passthrough = new ConditionFailedError(3);
    await expect(failWith(passthrough).get('ledger', 'a', 'b')).rejects.toBe(passthrough);
  });

  it('maps throttled transactions, network codes and 5xx statuses to StoreUnavailableError', async () => {
    const tx = [{ type: 'put' as const, table: 'ledger' as const, item: { pk: 'a', sk: 'b' } }];
    for (const Code of ['ThrottlingError', 'ProvisionedThroughputExceeded']) {
      await expect(failWith(err('TransactionCanceledException', { CancellationReasons: [{ Code: 'None' }, { Code }] })).transact(tx)).rejects.toBeInstanceOf(StoreUnavailableError);
    }
    const econn = Object.assign(new Error('reset'), { name: undefined, code: 'ECONNRESET' });
    const e = await failWith(econn).get('ledger', 'a', 'b').catch((x) => x);
    expect(e).toBeInstanceOf(StoreUnavailableError);
    expect(e.cause).toBe(econn);
    await expect(failWith({ code: 'ETIMEDOUT' }).get('ledger', 'a', 'b')).rejects.toBeInstanceOf(StoreUnavailableError);
    await expect(failWith(err('SomethingNew', { $metadata: { httpStatusCode: 503 } })).query('audit', { pk: 'P' })).rejects.toBeInstanceOf(StoreUnavailableError);
    await expect(failWith(err('ValidationException', { $metadata: { httpStatusCode: 400 } })).delete('ledger', 'a', 'b')).rejects.toMatchObject({ name: 'ValidationException' });
    await expect(failWith(undefined).get('ledger', 'a', 'b')).rejects.toBeUndefined();
  });

  it('putMany fails closed after the bounded retry attempts', async () => {
    const { s, client } = store((c) => ({ UnprocessedItems: { 'acp-t-ledger': c.input.RequestItems['acp-t-ledger'] } }));
    const e = await s.putMany('ledger', [{ pk: 'a', sk: 'b' }]).catch((x) => x);
    expect(e).toBeInstanceOf(StoreUnavailableError);
    expect(String(e.cause)).toMatch(/1 items remained unprocessed after 2 attempts/);
    expect(client.calls).toHaveLength(2);
  });
});
