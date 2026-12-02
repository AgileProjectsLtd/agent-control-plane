// SPDX-License-Identifier: Apache-2.0
// Repository-level workspace isolation. Every key and index partition written or read
// through a scoped store is prefixed with the workspace scope; results are un-prefixed; and
// pagination cursors are checked to belong to the same scope. Core services run unchanged
// on top of it, so tenant scope is enforced for every data path (queries, conditional
// writes, transactions, exports, aggregates) without per-service code.
import type { BlobStore, Condition, Item, QueryInput, QueryResult, TableName, TableStore, TransactOp } from '@acp/core';
import { AcpError } from '@acp/core';

const KEY_ATTRS = ['pk', 'gsi1pk', 'gsi2pk'] as const;
export const WORKSPACE_ID = /^[a-z0-9]{20,40}$/;

export const scopePrefix = (workspaceId: string, generation: number) => {
  if (!WORKSPACE_ID.test(workspaceId) || !Number.isSafeInteger(generation) || generation < 1) throw new Error('invalid workspace scope');
  return `WS#${workspaceId}#${generation}#`;
};

export class ScopedTableStore implements TableStore {
  /**
   * @param ttlEpochSeconds when set, every written item expires no later than this
   * (DynamoDB TTL), so all workspace data is eventually deleted without a sweep.
   */
  constructor(private readonly inner: TableStore, readonly prefix: string, private readonly ttlEpochSeconds?: number) {
    if (!/^WS#[a-z0-9]+#\d+#$/.test(prefix)) throw new Error('invalid scope prefix');
  }
  private wrap(item: Item): Item {
    const out: Item = { ...item, pk: this.prefix + item.pk };
    if (this.ttlEpochSeconds !== undefined) out.ttl = typeof item.ttl === 'number' ? Math.min(item.ttl, this.ttlEpochSeconds) : this.ttlEpochSeconds;
    for (const k of ['gsi1pk', 'gsi2pk'] as const) if (typeof item[k] === 'string') out[k] = this.prefix + (item[k] as string);
    return out;
  }
  private unwrap(item: Item): Item {
    const out: Item = { ...item };
    for (const k of KEY_ATTRS) {
      const v = item[k];
      if (typeof v !== 'string') continue;
      if (!v.startsWith(this.prefix)) throw new AcpError('internal_error', 'scope violation detected', { status: 500 });
      out[k] = v.slice(this.prefix.length);
    }
    return out;
  }
  /** Re-wraps an inner cursor so callers only ever see cursors bound to this scope. */
  private checkCursor(cursor: string | undefined): string | undefined {
    if (cursor === undefined) return undefined;
    let decoded: unknown;
    try {
      decoded = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    } catch {
      throw new AcpError('validation_failed', 'invalid pagination cursor', { status: 422 });
    }
    const keys = decoded as Record<string, unknown>;
    const scoped = KEY_ATTRS.filter((k) => keys && typeof keys[k] === 'string');
    if (!keys || typeof keys !== 'object' || scoped.length === 0 || scoped.some((k) => !(keys[k] as string).startsWith(this.prefix))) {
      throw new AcpError('validation_failed', 'pagination cursor does not belong to this workspace', { status: 422 });
    }
    return cursor;
  }
  async get(table: TableName, pk: string, sk: string) {
    const item = await this.inner.get(table, this.prefix + pk, sk);
    return item ? this.unwrap(item) : undefined;
  }
  async put(table: TableName, item: Item, condition?: Condition) {
    await this.inner.put(table, this.wrap(item), condition);
  }
  async delete(table: TableName, pk: string, sk: string, condition?: Condition) {
    await this.inner.delete(table, this.prefix + pk, sk, condition);
  }
  async query(table: TableName, input: QueryInput): Promise<QueryResult> {
    const res = await this.inner.query(table, { ...input, pk: this.prefix + input.pk, cursor: this.checkCursor(input.cursor) });
    return { items: res.items.map((i) => this.unwrap(i)), cursor: res.cursor };
  }
  async transact(ops: TransactOp[]) {
    await this.inner.transact(
      ops.map((op): TransactOp => (op.type === 'put' ? { ...op, item: this.wrap(op.item) } : { ...op, pk: this.prefix + op.pk })),
    );
  }
  async putMany(table: TableName, items: Item[]) {
    const wrapped = items.map((i) => this.wrap(i));
    if (this.inner.putMany) await this.inner.putMany(table, wrapped);
    else for (const i of wrapped) await this.inner.put(table, i);
  }
}

export class ScopedBlobStore implements BlobStore {
  constructor(private readonly inner: BlobStore, private readonly prefix: string) {}
  private key(k: string) {
    if (k.includes('..') || k.startsWith('/')) throw new Error('invalid blob key');
    return `workspaces/${this.prefix.replace(/#/g, '_')}${k}`;
  }
  putImmutable(key: string, body: string, contentType: string) {
    return this.inner.putImmutable(this.key(key), body, contentType);
  }
  get(key: string) {
    return this.inner.get(this.key(key));
  }
}
