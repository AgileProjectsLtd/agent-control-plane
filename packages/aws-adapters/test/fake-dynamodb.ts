// Strict in-process emulator of the DynamoDB DocumentClient commands that DynamoDbTableStore
// emits. It parses only the expression subset the store generates and throws on anything
// else, so it validates expression generation while letting core flows run transactionally.
import { INDEX_NAMES } from '@acp/contracts';

type Item = Record<string, unknown>;

export class FakeDocumentClient {
  tables = new Map<string, Map<string, Item>>();
  calls: string[] = [];
  failNext?: { name: string; reasons?: Array<{ Code: string }> };
  /** Test hook: number of BatchWrite calls that leave the last request unprocessed. */
  unprocessedRounds = 0;

  private table(name: string) {
    let t = this.tables.get(name);
    if (!t) this.tables.set(name, (t = new Map()));
    return t;
  }
  private static key(k: Item) {
    return `${String(k.pk)}\u0000${String(k.sk)}`;
  }

  evalCondition(expr: string | undefined, names: Record<string, string> = {}, values: Item = {}, item: Item | undefined): boolean {
    if (!expr) return true;
    const parts = splitAnd(expr);
    return parts.every((p) => {
      let m = /^attribute_not_exists\((#\w+)\)$/.exec(p);
      if (m) return item === undefined || item[names[m[1]!]!] === undefined;
      m = /^attribute_exists\((#\w+)\)$/.exec(p);
      if (m) return item !== undefined && item[names[m[1]!]!] !== undefined;
      m = /^(#\w+) = (:\w+)$/.exec(p);
      if (m) {
        if (!(m[1]! in names) || !(m[2]! in values)) throw new Error(`unbound placeholder in ${p}`);
        return item !== undefined && item[names[m[1]!]!] === values[m[2]!];
      }
      throw new Error(`unsupported condition expression: ${p}`);
    });
  }

  async send(command: { constructor: { name: string }; input: Record<string, any> }): Promise<Record<string, unknown>> {
    await new Promise((r) => setImmediate(r));
    const name = command.constructor.name;
    this.calls.push(name);
    if (this.failNext) {
      const f = this.failNext;
      this.failNext = undefined;
      throw Object.assign(new Error(f.name), { name: f.name, CancellationReasons: f.reasons });
    }
    const i = command.input;
    switch (name) {
      case 'BatchWriteCommand': {
        const out: Record<string, Array<Record<string, any>>> = {};
        for (const [table, reqs] of Object.entries(i.RequestItems as Record<string, Array<{ PutRequest?: { Item: Item }; DeleteRequest?: { Key: Item } }>>)) {
          if (reqs.length > 25) throw new Error('BatchWriteItem accepts at most 25 requests');
          const keys = reqs.map((r) => FakeDocumentClient.key(r.PutRequest ? r.PutRequest.Item : r.DeleteRequest!.Key));
          if (new Set(keys).size !== keys.length) throw Object.assign(new Error('Provided list of item keys contains duplicates'), { name: 'ValidationException' });
          const process = this.unprocessedRounds > 0 ? reqs.slice(0, -1) : reqs;
          for (const r of process) {
            if (r.PutRequest) this.table(table).set(FakeDocumentClient.key(r.PutRequest.Item), structuredClone(r.PutRequest.Item));
            else if (r.DeleteRequest && Object.keys(r.DeleteRequest.Key).sort().join() === 'pk,sk') this.table(table).delete(FakeDocumentClient.key(r.DeleteRequest.Key));
            else throw new Error('unsupported batch request');
          }
          if (this.unprocessedRounds > 0) {
            this.unprocessedRounds--;
            out[table] = reqs.slice(-1);
          }
        }
        return { UnprocessedItems: out };
      }
      case 'GetCommand': {
        if (i.ConsistentRead !== true) throw new Error('get must be consistent');
        const it = this.table(i.TableName).get(FakeDocumentClient.key(i.Key));
        return { Item: it ? structuredClone(it) : undefined };
      }
      case 'PutCommand': {
        const t = this.table(i.TableName);
        const k = FakeDocumentClient.key(i.Item);
        if (!this.evalCondition(i.ConditionExpression, i.ExpressionAttributeNames, i.ExpressionAttributeValues, t.get(k))) throw Object.assign(new Error('ccf'), { name: 'ConditionalCheckFailedException' });
        t.set(k, structuredClone(stripUndefined(i.Item)));
        return {};
      }
      case 'DeleteCommand': {
        const t = this.table(i.TableName);
        const k = FakeDocumentClient.key(i.Key);
        if (!this.evalCondition(i.ConditionExpression, i.ExpressionAttributeNames, i.ExpressionAttributeValues, t.get(k))) throw Object.assign(new Error('ccf'), { name: 'ConditionalCheckFailedException' });
        t.delete(k);
        return {};
      }
      case 'QueryCommand':
        return this.query(i);
      case 'TransactWriteCommand': {
        const ops = i.TransactItems as Array<Record<string, any>>;
        if (ops.length > 100) throw Object.assign(new Error('too many'), { name: 'ValidationException' });
        const seen = new Set<string>();
        const reasons = ops.map((op) => {
          const kind = Object.keys(op)[0]!;
          const o = op[kind];
          const key = kind === 'Put' ? FakeDocumentClient.key(o.Item) : FakeDocumentClient.key(o.Key);
          const sk = `${o.TableName}|${key}`;
          if (seen.has(sk)) throw Object.assign(new Error('dup'), { name: 'ValidationException' });
          seen.add(sk);
          const ok = this.evalCondition(o.ConditionExpression, o.ExpressionAttributeNames, o.ExpressionAttributeValues, this.table(o.TableName).get(key));
          return { Code: ok ? 'None' : 'ConditionalCheckFailed' };
        });
        if (reasons.some((r) => r.Code !== 'None')) throw Object.assign(new Error('cancelled'), { name: 'TransactionCanceledException', CancellationReasons: reasons });
        for (const op of ops) {
          const kind = Object.keys(op)[0]!;
          const o = op[kind];
          if (kind === 'Put') this.table(o.TableName).set(FakeDocumentClient.key(o.Item), structuredClone(stripUndefined(o.Item)));
          else if (kind === 'Delete') this.table(o.TableName).delete(FakeDocumentClient.key(o.Key));
          else if (kind !== 'ConditionCheck') throw new Error(`unsupported transact op ${kind}`);
        }
        return {};
      }
      default:
        throw new Error(`unsupported command ${name}`);
    }
  }

  private query(i: Record<string, any>) {
    const names = i.ExpressionAttributeNames as Record<string, string>;
    const values = i.ExpressionAttributeValues as Item;
    if (i.IndexName && i.ConsistentRead) throw Object.assign(new Error('gsi consistent'), { name: 'ValidationException' });
    const m = /^#pk = :pk(?: AND (?:begins_with\(#sk, :pre\)|#sk BETWEEN :from AND :to|#sk >= :from|#sk <= :to))?$/.exec(i.KeyConditionExpression);
    if (!m) throw new Error(`unsupported key condition ${i.KeyConditionExpression}`);
    const pkAttr = names['#pk']!;
    // Key attributes are named after the index as the core knows it (gsi1, ws), not after its deployed name.
    const index = i.IndexName ? Object.entries(INDEX_NAMES).find(([, physical]) => physical === i.IndexName)?.[0] : undefined;
    if (i.IndexName && !index) throw Object.assign(new Error(`no index ${i.IndexName}`), { name: 'ValidationException' });
    const skAttr = names['#sk'] ?? (index ? `${index}sk` : 'sk');
    let items = [...this.table(i.TableName).values()].filter((it) => it[pkAttr] === values[':pk'] && typeof it[skAttr] === 'string');
    const kc = i.KeyConditionExpression as string;
    items = items.filter((it) => {
      const s = it[skAttr] as string;
      if (kc.includes('begins_with')) return s.startsWith(values[':pre'] as string);
      if (kc.includes('BETWEEN')) return s >= (values[':from'] as string) && s <= (values[':to'] as string);
      if (kc.includes('>=')) return s >= (values[':from'] as string);
      if (kc.includes('<=')) return s <= (values[':to'] as string);
      return true;
    });
    items.sort((a, b) => ((a[skAttr] as string).localeCompare(b[skAttr] as string) || FakeDocumentClient.key(a).localeCompare(FakeDocumentClient.key(b))) * (i.ScanIndexForward === false ? -1 : 1));
    if (i.ExclusiveStartKey) {
      const idx = items.findIndex((it) => it.pk === i.ExclusiveStartKey.pk && it.sk === i.ExclusiveStartKey.sk);
      items = items.slice(idx + 1);
    }
    const page = items.slice(0, i.Limit ?? 1000);
    const last = page[page.length - 1];
    const lek = items.length > page.length && last ? Object.fromEntries(['pk', 'sk', ...(index ? [`${index}pk`, `${index}sk`] : [])].map((k) => [k, last[k]])) : undefined;
    return { Items: page.map((x) => structuredClone(x)), LastEvaluatedKey: lek };
  }
}

function splitAnd(expr: string): string[] {
  const parts = expr.split(' AND ').map((p) => p.trim());
  return parts.map((p) => (p.startsWith('(') && p.endsWith(')') ? p.slice(1, -1) : p));
}

function stripUndefined(v: Item): Item {
  return JSON.parse(JSON.stringify(v)) as Item;
}
