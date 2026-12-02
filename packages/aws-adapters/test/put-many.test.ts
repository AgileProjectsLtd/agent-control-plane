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
    await s.putMany('runs', items(60));
    expect(fake.calls.filter((c) => c === 'BatchWriteCommand').length).toBe(3 + 2);
    expect(fake.tables.get('acp-x-runs')!.size).toBe(60);
  });
  it('fails closed when items stay unprocessed after the bounded attempts', async () => {
    const fake = new FakeDocumentClient();
    const s = new DynamoDbTableStore({ tablePrefix: 'acp-x-', client: fake, batchRetry: { attempts: 3, baseDelayMs: 1 } });
    fake.unprocessedRounds = 10;
    await expect(s.putMany('runs', items(5))).rejects.toBeInstanceOf(StoreUnavailableError);
  });
  it('maps throttling to StoreUnavailableError', async () => {
    const fake = new FakeDocumentClient();
    const s = new DynamoDbTableStore({ tablePrefix: 'acp-x-', client: fake });
    fake.failNext = { name: 'ProvisionedThroughputExceededException' };
    await expect(s.putMany('runs', items(2))).rejects.toBeInstanceOf(StoreUnavailableError);
  });
});
