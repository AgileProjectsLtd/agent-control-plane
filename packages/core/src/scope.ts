// SPDX-License-Identifier: Apache-2.0
// Workspace isolation at the storage boundary. Every key and index partition written or read through a scoped
// store is prefixed with the workspace scope; results are un-prefixed; and pagination cursors are checked to
// belong to the same scope. Services run unchanged on top of it, so tenant scope holds for every data path
// (queries, conditional writes, transactions, exports) without per-service code.
import { WORKSPACE_ID_REGEX } from '@acp/contracts';
import type { BlobStore } from './ports';
import type { Condition, Item, QueryInput, QueryResult, TableName, TableStore, TransactOp } from './store';
import { AcpError, invalid } from './errors';

/** Key attributes that carry the scope prefix. `wspk` is the prefix itself: index `ws` lists a whole workspace. */
const KEY_ATTRS = ['pk', 'gsi1pk', 'gsi2pk', 'wspk'] as const;
const PREFIX = /^WS#[a-z0-9]{20,40}#[1-9]\d*#$/;

export const WORKSPACE_ID = WORKSPACE_ID_REGEX;

export const scopePrefix = (workspaceId: string, generation: number) => {
  if (!WORKSPACE_ID.test(workspaceId) || !Number.isSafeInteger(generation) || generation < 1) throw new Error('invalid workspace scope');
  return `WS#${workspaceId}#${generation}#`;
};

export class ScopedTableStore implements TableStore {
  /** Everything a key carries in the underlying storage: this scope's prefix, after any scope it is nested inside. */
  private readonly path: string;
  /**
   * @param ttlEpochSeconds when set, every written item expires no later than this (DynamoDB TTL). The demo
   * uses it so a session's data is deleted without a sweep.
   */
  constructor(private readonly inner: TableStore, readonly prefix: string, private readonly ttlEpochSeconds?: number) {
    if (!PREFIX.test(prefix)) throw new Error('invalid scope prefix');
    // The demo gives each visitor a scope and runs a whole workspace inside it, so scopes can nest.
    this.path = (inner instanceof ScopedTableStore ? inner.path : '') + prefix;
  }
  private wrap(item: Item): Item {
    // wspk/wssk let the owner of the unscoped store enumerate, and so delete, everything a workspace wrote.
    const out: Item = { ...item, pk: this.prefix + item.pk, wspk: this.prefix, wssk: `${item.pk}\u0000${item.sk}` };
    if (this.ttlEpochSeconds !== undefined) out.ttl = typeof item.ttl === 'number' ? Math.min(item.ttl, this.ttlEpochSeconds) : this.ttlEpochSeconds;
    for (const k of ['gsi1pk', 'gsi2pk'] as const) if (typeof item[k] === 'string') out[k] = this.prefix + (item[k] as string);
    return out;
  }
  private unwrap(item: Item): Item {
    const { wspk, wssk: _wssk, ...out } = item as Item & { wspk?: unknown; wssk?: unknown };
    if (wspk !== undefined && wspk !== this.prefix) throw new AcpError('internal_error', 'scope violation detected');
    for (const k of ['pk', 'gsi1pk', 'gsi2pk'] as const) {
      const v = out[k];
      if (typeof v !== 'string') continue;
      if (!v.startsWith(this.prefix)) throw new AcpError('internal_error', 'scope violation detected');
      out[k] = v.slice(this.prefix.length);
    }
    return out as Item;
  }
  /** A cursor is only honoured when every partition key in it belongs to this scope. */
  private checkCursor(cursor: string | undefined): string | undefined {
    if (cursor === undefined) return undefined;
    let decoded: unknown;
    try {
      decoded = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    } catch {
      throw invalid('invalid pagination cursor');
    }
    if (!decoded || typeof decoded !== 'object' || Array.isArray(decoded)) throw invalid('invalid pagination cursor');
    const keys = decoded as Record<string, unknown>;
    const scoped = KEY_ATTRS.filter((k) => typeof keys[k] === 'string');
    if (typeof keys.pk !== 'string' || scoped.some((k) => !(keys[k] as string).startsWith(this.path))) {
      throw invalid('pagination cursor does not belong to this workspace');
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
    // Index `ws` exists to delete a workspace from outside it; nothing inside a workspace may list by it.
    if (input.index === 'ws') throw new AcpError('internal_error', 'index ws is not available inside a workspace');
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

/** Where a scope's objects live in the shared bucket. */
export const blobScopePrefix = (prefix: string) => {
  if (!PREFIX.test(prefix)) throw new Error('invalid scope prefix');
  return `workspaces/${prefix.replace(/#/g, '_')}`;
};

export class ScopedBlobStore implements BlobStore {
  private readonly base: string;
  constructor(private readonly inner: BlobStore, prefix: string) {
    this.base = blobScopePrefix(prefix);
  }
  private key(k: string) {
    if (k.includes('..') || k.startsWith('/')) throw new Error('invalid blob key');
    return `${this.base}${k}`;
  }
  putImmutable(key: string, body: string, contentType: string) {
    return this.inner.putImmutable(this.key(key), body, contentType);
  }
  get(key: string) {
    return this.inner.get(this.key(key));
  }
  /** `prefix` is relative to the workspace; an empty prefix means everything the workspace holds. */
  deletePrefix(prefix: string) {
    return this.inner.deletePrefix(this.key(prefix));
  }
}
