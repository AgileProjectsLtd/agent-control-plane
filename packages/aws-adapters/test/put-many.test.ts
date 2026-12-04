import { describe, expect, it } from 'vitest';
import { StoreUnavailableError } from '@acp/core';
import { DynamoDbTableStore } from '../src/index';
import { FakeDocumentClient } from './fake-dynamodb';

const items = (n: number) => Array.from({ length: n }, (_, i) => ({ pk: `P#${i}`, sk: 'META', n: i }));

describe('DynamoDbTableStore.putMany (BatchWriteItem)', () => {
  it('writes in batches of 25 and retries unprocessed items', async () => {
    const fake = new FakeDocumentClient();
    const s = new DynamoDbTableStore({ tablePrefix: 'acp-x-', client: fake, batchRetry: { attempts: 5, baseDelayMs: 1 } });
    fake.unprocessedRounds = 2;
    await s.putMany('ledger', items(60));
    expect(fake.calls.filter((c) => c === 'BatchWriteCommand').length).toBe(3 + 2);
    expect(fake.tables.get('acp-x-ledger')!.size).toBe(60);
  });
  it('fails closed when items stay unprocessed after the bounded attempts', async () => {
    const fake = new FakeDocumentClient();
    const s = new DynamoDbTableStore({ tablePrefix: 'acp-x-', client: fake, batchRetry: { attempts: 3, baseDelayMs: 1 } });
    fake.unprocessedRounds = 10;
    await expect(s.putMany('ledger', items(5))).rejects.toBeInstanceOf(StoreUnavailableError);
  });
  it('maps throttling to StoreUnavailableError', async () => {
    const fake = new FakeDocumentClient();
    const s = new DynamoDbTableStore({ tablePrefix: 'acp-x-', client: fake });
    fake.failNext = { name: 'ProvisionedThroughputExceededException' };
    await expect(s.putMany('ledger', items(2))).rejects.toBeInstanceOf(StoreUnavailableError);
  });
});

describe('DynamoDbTableStore.deleteMany (BatchWriteItem)', () => {
  it('deletes in batches of 25, retries unprocessed keys and ignores keys that are already gone', async () => {
    const fake = new FakeDocumentClient();
    const s = new DynamoDbTableStore({ tablePrefix: 'acp-x-', client: fake, batchRetry: { attempts: 5, baseDelayMs: 1 } });
    await s.putMany('ledger', items(60));
    fake.calls.length = 0;
    fake.unprocessedRounds = 1;
    await s.deleteMany('ledger', [...items(55).map(({ pk, sk }) => ({ pk, sk })), { pk: 'P#missing', sk: 'META' }]);
    expect(fake.calls).toEqual(Array(3 + 1).fill('BatchWriteCommand'));
    expect([...fake.tables.get('acp-x-ledger')!.values()].map((i) => i.n)).toEqual([55, 56, 57, 58, 59]);
  });
  it('sends each key once (DynamoDB rejects a batch that repeats a key) and does nothing for an empty list', async () => {
    const fake = new FakeDocumentClient();
    const s = new DynamoDbTableStore({ tablePrefix: 'acp-x-', client: fake });
    await s.putMany('ledger', items(3));
    fake.calls.length = 0;
    await s.deleteMany('ledger', [{ pk: 'P#0', sk: 'META' }, { pk: 'P#0', sk: 'META' }, { pk: 'P#1', sk: 'META' }]);
    await s.deleteMany('ledger', []);
    expect(fake.calls).toEqual(['BatchWriteCommand']);
    expect(fake.tables.get('acp-x-ledger')!.size).toBe(1);
  });
  it('fails closed when keys stay unprocessed', async () => {
    const fake = new FakeDocumentClient();
    const s = new DynamoDbTableStore({ tablePrefix: 'acp-x-', client: fake, batchRetry: { attempts: 2, baseDelayMs: 1 } });
    await s.putMany('ledger', items(3));
    fake.unprocessedRounds = 10;
    await expect(s.deleteMany('ledger', items(3))).rejects.toBeInstanceOf(StoreUnavailableError);
  });
});
