import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import { CreateTableCommand, DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { ConditionFailedError, StoreUnavailableError, notExists, revisionIs, and, attrIs } from '@acp/core';
import { DynamoDbTableStore, buildCondition, decodeCursor, encodeCursor } from '../src/index';
import { FakeDocumentClient } from './fake-dynamodb';

describe('expression building', () => {
  it('translates the condition DSL with placeholders', () => {
    expect(buildCondition(notExists)).toEqual({ expression: 'attribute_not_exists(#pk)', names: { '#pk': 'pk' }, values: {} });
    const c = buildCondition(and(revisionIs(3), attrIs('state', 'pending')));
    expect(c.expression).toBe('(#c0 = :c0) AND (#c1 = :c1)');
    expect(c.names).toEqual({ '#c0': 'revision', '#c1': 'state' });
    expect(c.values).toEqual({ ':c0': 3, ':c1': 'pending' });
    expect(buildCondition(undefined).expression).toBeUndefined();
  });
  it('builds strongly consistent base queries and intersects prefix with range', () => {
    const s = new DynamoDbTableStore({ tablePrefix: 'acp-x-', client: new FakeDocumentClient() });
    const q = s.buildQuery('audit', { pk: 'P', skPrefix: 'A#', skFrom: 'A#2', limit: 5, descending: true });
    expect(q).toMatchObject({ TableName: 'acp-x-audit', ConsistentRead: true, ScanIndexForward: false, Limit: 5, KeyConditionExpression: '#pk = :pk AND #sk BETWEEN :from AND :to' });
    const g = s.buildQuery('ledger', { index: 'gsi1', pk: 'ACTIVITY', skPrefix: '2026-11#' });
    expect(g.IndexName).toBe('gsi1');
    expect(g.ConsistentRead).toBeUndefined();
    expect(g.ExpressionAttributeNames).toEqual({ '#pk': 'gsi1pk', '#sk': 'gsi1sk' });
  });
  it('lists a whole workspace through index ws (wspk/wssk), with a cursor that carries those keys', () => {
    const s = new DynamoDbTableStore({ tablePrefix: 'acp-x-', client: new FakeDocumentClient() });
    const prefix = `WS#${'a'.repeat(24)}#1#`;
    const cursor = Buffer.from(JSON.stringify({ pk: `${prefix}P`, sk: '1', wspk: prefix, wssk: 'P\u00001' })).toString('base64url');
    const q = s.buildQuery('audit', { index: 'ws', pk: prefix, limit: 200, cursor });
    expect(q).toMatchObject({ TableName: 'acp-x-audit', IndexName: 'workspace', KeyConditionExpression: '#pk = :pk', ExpressionAttributeNames: { '#pk': 'wspk' }, ExpressionAttributeValues: { ':pk': prefix }, Limit: 200 });
    expect(q.ConsistentRead).toBeUndefined();
    expect(q.ExclusiveStartKey).toEqual({ pk: `${prefix}P`, sk: '1', wspk: prefix, wssk: 'P\u00001' });
  });
  it('rejects tampered cursors', () => {
    expect(() => decodeCursor(Buffer.from('{"pk":"a","sk":"b","$where":"x"}').toString('base64url'))).toThrow('invalid cursor');
    expect(() => decodeCursor('not-json')).toThrow('invalid cursor');
    expect(decodeCursor(encodeCursor({ pk: 'a', sk: 'b', gsi1pk: 'c', gsi1sk: 'd' })!)).toEqual({ pk: 'a', sk: 'b', gsi1pk: 'c', gsi1sk: 'd' });
  });
  it('refuses invalid table prefixes', () => {
    expect(() => new DynamoDbTableStore({ tablePrefix: 'bad prefix' })).toThrow();
  });
});

describe('error mapping', () => {
  const fake = new FakeDocumentClient();
  const s = new DynamoDbTableStore({ tablePrefix: 'acp-x-', client: fake });
  it('maps transaction cancellation to the failed operation index', async () => {
    fake.failNext = { name: 'TransactionCanceledException', reasons: [{ Code: 'None' }, { Code: 'ConditionalCheckFailed' }] };
    const err = await s.transact([{ type: 'put', table: 'ledger', item: { pk: 'a', sk: 'b' } }, { type: 'put', table: 'ledger', item: { pk: 'c', sk: 'd' } }]).catch((e) => e);
    expect(err).toBeInstanceOf(ConditionFailedError);
    expect(err.failedIndex).toBe(1);
  });
  it('maps throttling and missing tables to StoreUnavailableError (fail closed)', async () => {
    fake.failNext = { name: 'ProvisionedThroughputExceededException' };
    await expect(s.get('registry', 'a', 'b')).rejects.toBeInstanceOf(StoreUnavailableError);
    fake.failNext = { name: 'ResourceNotFoundException' };
    await expect(s.get('registry', 'a', 'b')).rejects.toBeInstanceOf(StoreUnavailableError);
  });
  it('rethrows programming errors', async () => {
    fake.failNext = { name: 'ValidationException' };
    await expect(s.get('registry', 'a', 'b')).rejects.toMatchObject({ name: 'ValidationException' });
  });
});

describe('DynamoDbTableStore against dynalite (DynamoDB-compatible engine)', () => {
  const require = createRequire(import.meta.url);
  let server: { listen: (port: number, host: string, cb: () => void) => void; close: (cb: () => void) => void; address: () => { port: number } };
  let store: DynamoDbTableStore;
  beforeAll(async () => {
    const dynalite = require('dynalite');
    server = dynalite({ createTableMs: 0, deleteTableMs: 0, updateTableMs: 0 });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    const clientConfig = { endpoint: `http://127.0.0.1:${server.address().port}`, region: 'us-east-1', credentials: { accessKeyId: 'local', secretAccessKey: 'local' } };
    const raw = new DynamoDBClient(clientConfig);
    for (const t of ['registry', 'audit', 'ledger']) {
      await raw.send(
        new CreateTableCommand({
          TableName: `acp-t-${t}`,
          BillingMode: 'PAY_PER_REQUEST',
          AttributeDefinitions: ['pk', 'sk', 'gsi1pk', 'gsi1sk'].map((a) => ({ AttributeName: a, AttributeType: 'S' })),
          KeySchema: [{ AttributeName: 'pk', KeyType: 'HASH' }, { AttributeName: 'sk', KeyType: 'RANGE' }],
          GlobalSecondaryIndexes: [{ IndexName: 'gsi1', KeySchema: [{ AttributeName: 'gsi1pk', KeyType: 'HASH' }, { AttributeName: 'gsi1sk', KeyType: 'RANGE' }], Projection: { ProjectionType: 'ALL' } }],
        }),
      );
    }
    store = new DynamoDbTableStore({ tablePrefix: 'acp-t-', clientConfig });
  });
  afterAll(async () => {
    await new Promise<void>((r) => server.close(() => r()));
  });

  it('enforces notExists and revision conditions', async () => {
    await store.put('registry', { pk: 'USECASE#a', sk: 'META', revision: 1, name: 'A', optional: undefined }, notExists);
    await expect(store.put('registry', { pk: 'USECASE#a', sk: 'META', revision: 1 }, notExists)).rejects.toBeInstanceOf(ConditionFailedError);
    await store.put('registry', { pk: 'USECASE#a', sk: 'META', revision: 2, name: 'B' }, revisionIs(1));
    await expect(store.put('registry', { pk: 'USECASE#a', sk: 'META', revision: 3 }, revisionIs(1))).rejects.toBeInstanceOf(ConditionFailedError);
    expect(await store.get('registry', 'USECASE#a', 'META')).toMatchObject({ revision: 2, name: 'B' });
    await expect(store.delete('registry', 'USECASE#a', 'META', and(attrIs('revision', 99)))).rejects.toBeInstanceOf(ConditionFailedError);
    await store.delete('registry', 'USECASE#a', 'META', attrIs('revision', 2));
    expect(await store.get('registry', 'USECASE#a', 'META')).toBeUndefined();
  });

  it('queries with prefix, range, ordering, GSI and opaque pagination', async () => {
    for (let i = 0; i < 7; i++) await store.put('audit', { pk: 'AUDIT#2026-12-02', sk: `2026-12-02T00:00:0${i}Z#e${i}`, gsi1pk: 'USECASE#x', gsi1sk: `2026-12-02T00:00:0${i}Z`, n: i });
    await store.put('audit', { pk: 'AUDIT#2026-12-02', sk: 'Z-other', n: 99 });
    const desc = await store.query('audit', { pk: 'AUDIT#2026-12-02', skPrefix: '2026', descending: true, limit: 3 });
    expect(desc.items.map((i) => i.n)).toEqual([6, 5, 4]);
    const next = await store.query('audit', { pk: 'AUDIT#2026-12-02', skPrefix: '2026', descending: true, limit: 3, cursor: desc.cursor });
    expect(next.items.map((i) => i.n)).toEqual([3, 2, 1]);
    const range = await store.query('audit', { pk: 'AUDIT#2026-12-02', skFrom: '2026-12-02T00:00:02Z', skTo: '2026-12-02T00:00:04Z￿' });
    expect(range.items.map((i) => i.n)).toEqual([2, 3, 4]);
    const gsi = await store.query('audit', { index: 'gsi1', pk: 'USECASE#x', skTo: '2026-12-02T00:00:01Z' });
    expect(gsi.items.map((i) => i.n)).toEqual([0, 1]);
    const gsiPage = await store.query('audit', { index: 'gsi1', pk: 'USECASE#x', limit: 4 });
    const gsiNext = await store.query('audit', { index: 'gsi1', pk: 'USECASE#x', limit: 4, cursor: gsiPage.cursor });
    expect([...gsiPage.items, ...gsiNext.items].map((i) => i.n)).toEqual([0, 1, 2, 3, 4, 5, 6]);
  });

  it('round-trips nested documents and numbers', async () => {
    const item = { pk: 'RUN#r', sk: 'META', limits: { maxModelCalls: 20 }, arr: [1, 'x', { y: true }], cost: 123456789, nothing: null };
    await store.put('ledger', item);
    expect(await store.get('ledger', 'RUN#r', 'META')).toEqual(item);
  });
});
