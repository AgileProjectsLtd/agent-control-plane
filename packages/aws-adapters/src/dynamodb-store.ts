// SPDX-License-Identifier: Apache-2.0
// DynamoDB implementation of the core TableStore port. Every logical table maps to a
// physical table `${tablePrefix}${name}` with string keys pk/sk and the GSIs gsi1 (gsi1pk/gsi1sk)
// and ws (wspk/wssk: everything one workspace wrote, used to delete it; deployed under the name in INDEX_NAMES,
// because a DynamoDB index name needs three characters). Base-table reads are
// strongly consistent; index reads are not.
import { DynamoDBClient, type DynamoDBClientConfig } from '@aws-sdk/client-dynamodb';
import {
  BatchWriteCommand,
  DeleteCommand,
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  QueryCommand,
  TransactWriteCommand,
  type QueryCommandInput,
  type TransactWriteCommandInput,
} from '@aws-sdk/lib-dynamodb';
import { INDEX_NAMES } from '@acp/contracts';
import {
  ConditionFailedError,
  StoreUnavailableError,
  invalid,
  type Condition,
  type Item,
  type QueryInput,
  type QueryResult,
  type TableName,
  type TableStore,
  type TransactOp,
} from '@acp/core';

/** Minimal client surface used (allows test doubles). */
export interface DocumentClientLike {
  send(command: object, options?: object): Promise<Record<string, unknown>>;
}

const KEY_ATTRS = new Set(['pk', 'sk', 'gsi1pk', 'gsi1sk', 'gsi2pk', 'gsi2sk', 'wspk', 'wssk']);
const UNAVAILABLE = new Set([
  'ProvisionedThroughputExceededException',
  'ThrottlingException',
  'RequestLimitExceeded',
  'InternalServerError',
  'InternalServerErrorException',
  'ServiceUnavailable',
  'ServiceUnavailableException',
  'TimeoutError',
  'RequestTimeout',
  'ECONNRESET',
  'ECONNREFUSED',
  'ETIMEDOUT',
  'EPIPE',
  'NetworkingError',
  'ResourceNotFoundException',
]);

export interface ConditionExpression {
  expression?: string;
  names: Record<string, string>;
  values: Record<string, unknown>;
}

/** Translates the core Condition DSL into a DynamoDB ConditionExpression. */
export function buildCondition(cond: Condition | undefined, prefix = 'c'): ConditionExpression {
  const names: Record<string, string> = {};
  const values: Record<string, unknown> = {};
  let n = 0;
  const walk = (c: Condition): string => {
    switch (c.op) {
      case 'notExists':
        names['#pk'] = 'pk';
        return 'attribute_not_exists(#pk)';
      case 'exists':
        names['#pk'] = 'pk';
        return 'attribute_exists(#pk)';
      case 'eq': {
        const i = n++;
        names[`#${prefix}${i}`] = c.attr;
        values[`:${prefix}${i}`] = c.value;
        return `#${prefix}${i} = :${prefix}${i}`;
      }
      case 'and':
        if (c.conditions.length === 0) throw new Error('empty and-condition');
        return c.conditions.map((x) => `(${walk(x)})`).join(' AND ');
    }
  };
  if (!cond) return { names, values };
  return { expression: walk(cond), names, values };
}

function errorName(e: unknown): string {
  const err = e as { name?: string; code?: string; $metadata?: { httpStatusCode?: number } };
  return err?.name ?? err?.code ?? '';
}

function isUnavailable(e: unknown): boolean {
  const name = errorName(e);
  if (UNAVAILABLE.has(name)) return true;
  const status = (e as { $metadata?: { httpStatusCode?: number } })?.$metadata?.httpStatusCode;
  return typeof status === 'number' && status >= 500;
}

export function encodeCursor(key: Record<string, unknown> | undefined): string | undefined {
  if (!key) return undefined;
  return Buffer.from(JSON.stringify(key), 'utf8').toString('base64url');
}

export function decodeCursor(cursor: string): Record<string, string> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
  } catch {
    throw invalid('invalid cursor');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw invalid('invalid cursor');
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
    if (!KEY_ATTRS.has(k) || typeof v !== 'string' || v.length > 2048) throw invalid('invalid cursor');
    out[k] = v;
  }
  if (!out.pk || !out.sk) throw invalid('invalid cursor');
  return out;
}

export interface DynamoDbTableStoreOptions {
  tablePrefix: string;
  client?: DocumentClientLike;
  clientConfig?: DynamoDBClientConfig;
  /** Retry policy for BatchWriteItem UnprocessedItems (bounded). */
  batchRetry?: { attempts: number; baseDelayMs: number };
}

/** BatchWriteItem accepts at most 25 put/delete requests per call. */
export const BATCH_WRITE_MAX = 25;

export class DynamoDbTableStore implements TableStore {
  private readonly client: DocumentClientLike;
  private readonly prefix: string;
  private readonly batchRetry: { attempts: number; baseDelayMs: number };

  constructor(opts: DynamoDbTableStoreOptions) {
    if (!/^[A-Za-z0-9_.-]{1,200}$/.test(opts.tablePrefix)) throw new Error('invalid table prefix');
    this.prefix = opts.tablePrefix;
    this.batchRetry = opts.batchRetry ?? { attempts: 8, baseDelayMs: 50 };
    this.client =
      opts.client ??
      (DynamoDBDocumentClient.from(new DynamoDBClient(opts.clientConfig ?? {}), {
        marshallOptions: { removeUndefinedValues: true, convertClassInstanceToMap: false },
        unmarshallOptions: { wrapNumbers: false },
      }) as unknown as DocumentClientLike);
  }

  tableName(table: TableName): string {
    return `${this.prefix}${table}`;
  }

  private async run<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof ConditionFailedError) throw e;
      const name = errorName(e);
      if (name === 'ConditionalCheckFailedException') throw new ConditionFailedError(0);
      if (name === 'TransactionCanceledException') {
        const reasons = (e as { CancellationReasons?: Array<{ Code?: string }> }).CancellationReasons ?? [];
        const idx = reasons.findIndex((r) => r?.Code === 'ConditionalCheckFailed' || r?.Code === 'TransactionConflict');
        if (idx >= 0) throw new ConditionFailedError(idx);
        if (reasons.some((r) => r?.Code === 'ThrottlingError' || r?.Code === 'ProvisionedThroughputExceeded')) throw new StoreUnavailableError(e);
        throw new ConditionFailedError(undefined);
      }
      if (name === 'TransactionConflictException') throw new ConditionFailedError(undefined);
      if (isUnavailable(e)) throw new StoreUnavailableError(e);
      throw e;
    }
  }

  async get(table: TableName, pk: string, sk: string): Promise<Item | undefined> {
    return this.run(async () => {
      const out = await this.client.send(new GetCommand({ TableName: this.tableName(table), Key: { pk, sk }, ConsistentRead: true }));
      return out.Item as Item | undefined;
    });
  }

  async put(table: TableName, item: Item, condition?: Condition): Promise<void> {
    const c = buildCondition(condition);
    await this.run(() =>
      this.client.send(
        new PutCommand({
          TableName: this.tableName(table),
          Item: item,
          ...(c.expression
            ? {
                ConditionExpression: c.expression,
                ExpressionAttributeNames: c.names,
                ...(Object.keys(c.values).length ? { ExpressionAttributeValues: c.values } : {}),
              }
            : {}),
        }),
      ),
    );
  }

  /**
   * BatchWriteItem in calls of 25 requests. UnprocessedItems are retried with exponential backoff up to a
   * bounded number of attempts; if any remain the call fails closed with StoreUnavailableError. Not atomic.
   */
  private async batchWrite(table: TableName, requests: Array<Record<string, unknown>>): Promise<void> {
    const name = this.tableName(table);
    for (let i = 0; i < requests.length; i += BATCH_WRITE_MAX) {
      let pending = requests.slice(i, i + BATCH_WRITE_MAX);
      for (let attempt = 0; pending.length > 0; attempt++) {
        if (attempt >= this.batchRetry.attempts) throw new StoreUnavailableError(new Error(`${pending.length} items remained unprocessed after ${attempt} attempts`));
        if (attempt > 0) await new Promise((r) => setTimeout(r, Math.min(2000, this.batchRetry.baseDelayMs * 2 ** (attempt - 1)) * (0.5 + Math.random() / 2)));
        const batch = pending;
        const out = await this.run(() => this.client.send(new BatchWriteCommand({ RequestItems: { [name]: batch } })));
        pending = (out.UnprocessedItems as Record<string, Array<Record<string, unknown>>> | undefined)?.[name] ?? [];
      }
    }
  }

  /** Unconditional bulk write. Not atomic. */
  async putMany(table: TableName, items: Item[]): Promise<void> {
    await this.batchWrite(table, items.map((Item) => ({ PutRequest: { Item } })));
  }

  /** Unconditional bulk delete (workspace deletion). Not atomic; a key that is already gone is not an error. */
  async deleteMany(table: TableName, keys: Array<{ pk: string; sk: string }>): Promise<void> {
    // A batch may not name the same key twice.
    const unique = new Map(keys.map((k) => [`${k.pk}\u0000${k.sk}`, { DeleteRequest: { Key: { pk: k.pk, sk: k.sk } } }]));
    await this.batchWrite(table, [...unique.values()]);
  }

  async delete(table: TableName, pk: string, sk: string, condition?: Condition): Promise<void> {
    const c = buildCondition(condition);
    await this.run(() =>
      this.client.send(
        new DeleteCommand({
          TableName: this.tableName(table),
          Key: { pk, sk },
          ...(c.expression
            ? {
                ConditionExpression: c.expression,
                ExpressionAttributeNames: c.names,
                ...(Object.keys(c.values).length ? { ExpressionAttributeValues: c.values } : {}),
              }
            : {}),
        }),
      ),
    );
  }

  buildQuery(table: TableName, q: QueryInput): QueryCommandInput {
    const pkAttr = q.index ? `${q.index}pk` : 'pk';
    const skAttr = q.index ? `${q.index}sk` : 'sk';
    const names: Record<string, string> = { '#pk': pkAttr };
    const values: Record<string, unknown> = { ':pk': q.pk };
    let expr = '#pk = :pk';
    let from = q.skFrom;
    let to = q.skTo;
    if (q.skPrefix !== undefined && (from !== undefined || to !== undefined)) {
      // DynamoDB permits a single sort-key condition: intersect prefix and range.
      const pFrom = q.skPrefix;
      const pTo = `${q.skPrefix}￿`;
      from = from === undefined || from < pFrom ? pFrom : from;
      to = to === undefined || to > pTo ? pTo : to;
    }
    if (q.skPrefix !== undefined && from === undefined && to === undefined) {
      names['#sk'] = skAttr;
      values[':pre'] = q.skPrefix;
      expr += ' AND begins_with(#sk, :pre)';
    } else if (from !== undefined && to !== undefined) {
      names['#sk'] = skAttr;
      values[':from'] = from;
      values[':to'] = to;
      expr += ' AND #sk BETWEEN :from AND :to';
    } else if (from !== undefined) {
      names['#sk'] = skAttr;
      values[':from'] = from;
      expr += ' AND #sk >= :from';
    } else if (to !== undefined) {
      names['#sk'] = skAttr;
      values[':to'] = to;
      expr += ' AND #sk <= :to';
    }
    const input: QueryCommandInput = {
      TableName: this.tableName(table),
      KeyConditionExpression: expr,
      ExpressionAttributeNames: names,
      ExpressionAttributeValues: values,
      ScanIndexForward: !q.descending,
      Limit: Math.max(1, Math.min(q.limit ?? 1000, 1000)),
    };
    if (q.index) input.IndexName = INDEX_NAMES[q.index];
    else input.ConsistentRead = true;
    if (q.cursor) input.ExclusiveStartKey = decodeCursor(q.cursor);
    return input;
  }

  async query(table: TableName, q: QueryInput): Promise<QueryResult> {
    const input = this.buildQuery(table, q);
    return this.run(async () => {
      const out = await this.client.send(new QueryCommand(input));
      return { items: (out.Items ?? []) as Item[], cursor: encodeCursor(out.LastEvaluatedKey as Record<string, unknown> | undefined) };
    });
  }

  buildTransaction(ops: TransactOp[]): TransactWriteCommandInput {
    if (ops.length === 0) throw new Error('empty transaction');
    if (ops.length > 100) throw new Error('transaction exceeds 100 operations');
    const items: NonNullable<TransactWriteCommandInput['TransactItems']> = ops.map((op, i) => {
      const c = buildCondition(op.condition, `t${i}_`);
      const cond = c.expression
        ? {
            ConditionExpression: c.expression,
            ExpressionAttributeNames: c.names,
            ...(Object.keys(c.values).length ? { ExpressionAttributeValues: c.values } : {}),
          }
        : {};
      if (op.type === 'put') return { Put: { TableName: this.tableName(op.table), Item: op.item, ...cond } };
      if (op.type === 'delete') return { Delete: { TableName: this.tableName(op.table), Key: { pk: op.pk, sk: op.sk }, ...cond } };
      if (!c.expression) throw new Error('check operation requires a condition');
      return { ConditionCheck: { TableName: this.tableName(op.table), Key: { pk: op.pk, sk: op.sk }, ConditionExpression: c.expression, ExpressionAttributeNames: c.names, ...(Object.keys(c.values).length ? { ExpressionAttributeValues: c.values } : {}) } };
    });
    return { TransactItems: items };
  }

  async transact(ops: TransactOp[]): Promise<void> {
    const input = this.buildTransaction(ops);
    await this.run(() => this.client.send(new TransactWriteCommand(input)));
  }
}
