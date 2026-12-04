// SPDX-License-Identifier: Apache-2.0
// Storage port. Separate logical tables mirror the DynamoDB tables (different
// retention and IAM boundaries). All authoritative reads are strongly consistent.
import { ConditionFailedError, invalid } from './errors';

export const TABLES = ['registry', 'config', 'ledger', 'audit'] as const;
export type TableName = (typeof TABLES)[number];

export interface Item {
  pk: string;
  sk: string;
  [k: string]: unknown;
}

export type Condition =
  | { op: 'notExists' }
  | { op: 'exists' }
  | { op: 'eq'; attr: string; value: string | number | boolean }
  | { op: 'and'; conditions: Condition[] };

export const notExists: Condition = { op: 'notExists' };
export const revisionIs = (revision: number): Condition => (revision === 0 ? notExists : { op: 'eq', attr: 'revision', value: revision });
export const attrIs = (attr: string, value: string | number | boolean): Condition => ({ op: 'eq', attr, value });
export const and = (...conditions: Condition[]): Condition => ({ op: 'and', conditions });

export interface QueryInput {
  /** `ws` lists everything one workspace has written to a table (used only to delete a workspace). */
  index?: 'gsi1' | 'ws';
  pk: string;
  skPrefix?: string;
  skFrom?: string; // inclusive
  skTo?: string; // inclusive
  limit?: number;
  cursor?: string;
  descending?: boolean;
}

export interface QueryResult {
  items: Item[];
  cursor?: string;
}

export type TransactOp =
  | { type: 'put'; table: TableName; item: Item; condition?: Condition }
  | { type: 'delete'; table: TableName; pk: string; sk: string; condition?: Condition }
  | { type: 'check'; table: TableName; pk: string; sk: string; condition: Condition };

export interface TableStore {
  get(table: TableName, pk: string, sk: string): Promise<Item | undefined>;
  put(table: TableName, item: Item, condition?: Condition): Promise<void>;
  delete(table: TableName, pk: string, sk: string, condition?: Condition): Promise<void>;
  query(table: TableName, input: QueryInput): Promise<QueryResult>;
  /** All-or-nothing. Throws ConditionFailedError with the failed op index. Max 100 ops. */
  transact(ops: TransactOp[]): Promise<void>;
  /** Optional unconditional bulk write (e.g. DynamoDB BatchWriteItem). Not atomic. */
  putMany?(table: TableName, items: Item[]): Promise<void>;
  /** Optional unconditional bulk delete (workspace deletion). Not atomic; deleting a missing item is not an error. */
  deleteMany?(table: TableName, keys: Array<{ pk: string; sk: string }>): Promise<void>;
}

/** Deletes many items, using the store's bulk path when available. Not atomic. */
export async function deleteAll(store: TableStore, table: TableName, keys: Array<{ pk: string; sk: string }>, concurrency = 25): Promise<void> {
  if (store.deleteMany) {
    for (let i = 0; i < keys.length; i += 500) await store.deleteMany(table, keys.slice(i, i + 500));
    return;
  }
  for (let i = 0; i < keys.length; i += concurrency) await Promise.all(keys.slice(i, i + concurrency).map((k) => store.delete(table, k.pk, k.sk)));
}

/** Writes many items, using the store's bulk path when available. Not atomic. */
export async function putAll(store: TableStore, table: TableName, items: Item[], concurrency = 25): Promise<void> {
  if (store.putMany) {
    for (let i = 0; i < items.length; i += 500) await store.putMany(table, items.slice(i, i + 500));
    return;
  }
  for (let i = 0; i < items.length; i += concurrency) await Promise.all(items.slice(i, i + concurrency).map((it) => store.put(table, it)));
}

export function evaluateCondition(cond: Condition | undefined, item: Item | undefined): boolean {
  if (!cond) return true;
  switch (cond.op) {
    case 'notExists':
      return item === undefined;
    case 'exists':
      return item !== undefined;
    case 'eq':
      return item !== undefined && item[cond.attr] === cond.value;
    case 'and':
      return cond.conditions.every((c) => evaluateCondition(c, item));
  }
}

const clone = <T>(v: T): T => (v === undefined ? v : structuredClone(v));
const encodeCursor = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');
/** Decodes a client-supplied pagination cursor; anything malformed is a 422, never a 500. */
export function decodeJsonCursor<T>(s: string, valid: (v: unknown) => v is T): T {
  let v: unknown;
  try {
    v = JSON.parse(Buffer.from(s, 'base64url').toString('utf8'));
  } catch {
    throw invalid('invalid cursor');
  }
  if (!valid(v)) throw invalid('invalid cursor');
  return v;
}
const isKeyCursor = (v: unknown): v is { pk: string; sk: string } => typeof (v as { pk?: unknown })?.pk === 'string' && typeof (v as { sk?: unknown })?.sk === 'string';
const decodeCursor = (s: string) => decodeJsonCursor(s, isKeyCursor);

/**
 * In-memory implementation with the same conditional and transactional semantics.
 * Used by unit/integration tests and the explicitly labelled local demo server.
 * Each operation yields to the event loop first so concurrent callers interleave.
 */
export class InMemoryTableStore implements TableStore {
  private readonly tables = new Map<TableName, Map<string, Item>>();
  /** Test hook: when set, every operation throws (simulates storage outage). */
  unavailable = false;
  operationCount = 0;

  private table(name: TableName): Map<string, Item> {
    let t = this.tables.get(name);
    if (!t) this.tables.set(name, (t = new Map()));
    return t;
  }
  private async tick(): Promise<void> {
    this.operationCount++;
    await new Promise<void>((r) => setImmediate(r));
    if (this.unavailable) {
      const { StoreUnavailableError } = await import('./errors');
      throw new StoreUnavailableError();
    }
  }
  private static key(pk: string, sk: string) {
    return `${pk}\u0000${sk}`;
  }

  async get(table: TableName, pk: string, sk: string): Promise<Item | undefined> {
    await this.tick();
    return clone(this.table(table).get(InMemoryTableStore.key(pk, sk)));
  }

  async put(table: TableName, item: Item, condition?: Condition): Promise<void> {
    await this.tick();
    const t = this.table(table);
    const k = InMemoryTableStore.key(item.pk, item.sk);
    if (!evaluateCondition(condition, t.get(k))) throw new ConditionFailedError(0);
    t.set(k, clone(item));
  }

  async delete(table: TableName, pk: string, sk: string, condition?: Condition): Promise<void> {
    await this.tick();
    const t = this.table(table);
    const k = InMemoryTableStore.key(pk, sk);
    if (!evaluateCondition(condition, t.get(k))) throw new ConditionFailedError(0);
    t.delete(k);
  }

  async query(table: TableName, q: QueryInput): Promise<QueryResult> {
    await this.tick();
    const pkAttr = q.index ? `${q.index}pk` : 'pk';
    const skAttr = q.index ? `${q.index}sk` : 'sk';
    let items = [...this.table(table).values()].filter((i) => i[pkAttr] === q.pk && typeof i[skAttr] === 'string');
    items = items.filter((i) => {
      const sk = i[skAttr] as string;
      if (q.skPrefix !== undefined && !sk.startsWith(q.skPrefix)) return false;
      if (q.skFrom !== undefined && sk < q.skFrom) return false;
      if (q.skTo !== undefined && sk > q.skTo) return false;
      return true;
    });
    items.sort((a, b) => {
      const c = (a[skAttr] as string).localeCompare(b[skAttr] as string) || a.pk.localeCompare(b.pk) || a.sk.localeCompare(b.sk);
      return q.descending ? -c : c;
    });
    if (q.cursor) {
      const c = decodeCursor(q.cursor);
      const idx = items.findIndex((i) => i.pk === c.pk && i.sk === c.sk);
      items = idx >= 0 ? items.slice(idx + 1) : [];
    }
    const limit = q.limit ?? 1000;
    const page = items.slice(0, limit);
    const last = page[page.length - 1];
    return { items: page.map(clone), cursor: items.length > limit && last ? encodeCursor({ pk: last.pk, sk: last.sk }) : undefined };
  }

  async transact(ops: TransactOp[]): Promise<void> {
    await this.tick();
    if (ops.length > 100) throw new Error('transaction exceeds 100 operations');
    const seen = new Set<string>();
    ops.forEach((op, i) => {
      const pk = op.type === 'put' ? op.item.pk : op.pk;
      const sk = op.type === 'put' ? op.item.sk : op.sk;
      const k = `${op.table}|${pk}|${sk}`;
      if (seen.has(k)) throw new Error(`transaction touches the same item twice (op ${i})`);
      seen.add(k);
      const current = this.table(op.table).get(InMemoryTableStore.key(pk, sk));
      if (!evaluateCondition(op.condition, current)) throw new ConditionFailedError(i);
    });
    for (const op of ops) {
      const t = this.table(op.table);
      if (op.type === 'put') t.set(InMemoryTableStore.key(op.item.pk, op.item.sk), clone(op.item));
      else if (op.type === 'delete') t.delete(InMemoryTableStore.key(op.pk, op.sk));
    }
  }

  /** Test/backup helper: dump all items. */
  dump(): Record<string, Item[]> {
    return Object.fromEntries([...this.tables.entries()].map(([k, v]) => [k, [...v.values()].map(clone)]));
  }
  load(data: Record<string, Item[]>): void {
    for (const [table, items] of Object.entries(data)) {
      const t = this.table(table as TableName);
      for (const item of items) t.set(InMemoryTableStore.key(item.pk, item.sk), clone(item));
    }
  }
}

// ---- conditional-write helpers ----

/** Awaits a conditional write; a failed condition becomes `onConflict()` (other errors propagate). */
export async function orConflict<T>(write: Promise<T>, onConflict: () => Error): Promise<T> {
  try {
    return await write;
  } catch (e) {
    if (e instanceof ConditionFailedError) throw onConflict();
    throw e;
  }
}

/** Awaits a conditional write; resolves false when its condition failed (e.g. a duplicate), true when it applied. */
export async function conditionHeld(write: Promise<unknown>): Promise<boolean> {
  try {
    await write;
    return true;
  } catch (e) {
    if (e instanceof ConditionFailedError) return false;
    throw e;
  }
}

/**
 * Optimistic-concurrency loop: runs `attempt` until it completes without a failed condition,
 * at most `attempts` times, then throws `exhausted()`. `backoff` runs between attempts.
 */
export async function retryOnConflict<T>(
  attempt: (n: number) => Promise<T>,
  opts: { attempts: number; exhausted: () => Error; backoff?: (n: number) => Promise<void> },
): Promise<T> {
  for (let n = 0; n < opts.attempts; n++) {
    try {
      return await attempt(n);
    } catch (e) {
      if (!(e instanceof ConditionFailedError)) throw e;
      if (opts.backoff && n + 1 < opts.attempts) await opts.backoff(n);
    }
  }
  throw opts.exhausted();
}

/**
 * Read-modify-write of one revisioned item with bounded retries. `apply` returns the next
 * item, or null for "no change" (the current item is returned). The revision is bumped and
 * `stamp` (e.g. setting updatedAt) runs before the conditional put.
 */
export async function mutateRevisioned<T extends Item & { revision: number }>(
  store: TableStore,
  table: TableName,
  opts: { load: () => Promise<T>; apply: (current: T) => T | null; attempts: number; exhausted: () => Error; stamp?: (next: T) => void },
): Promise<T> {
  return retryOnConflict(
    async () => {
      const current = await opts.load();
      const next = opts.apply(structuredClone(current));
      if (!next) return current;
      next.revision = current.revision + 1;
      opts.stamp?.(next);
      await store.put(table, next, revisionIs(current.revision));
      return next;
    },
    { attempts: opts.attempts, exhausted: opts.exhausted },
  );
}

/** Reads every page of a query (bounded by maxItems). */
export async function queryAll(store: TableStore, table: TableName, q: QueryInput, maxItems = 10_000): Promise<Item[]> {
  const out: Item[] = [];
  let cursor: string | undefined = q.cursor;
  do {
    const page = await store.query(table, { ...q, cursor, limit: Math.min(q.limit ?? 500, maxItems - out.length) });
    out.push(...page.items);
    cursor = page.cursor;
  } while (cursor && out.length < maxItems);
  return out;
}
