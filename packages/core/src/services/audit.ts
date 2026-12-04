// SPDX-License-Identifier: Apache-2.0
import type { AuditEvent } from '@acp/contracts';
import type { AppContext } from '../ports';
import { ulid, utcDay } from '../ids';
import { decodeJsonCursor, notExists, queryAll } from '../store';

const isAuditCursor = (v: unknown): v is { day: string; sk: string } =>
  typeof (v as { day?: unknown })?.day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test((v as { day: string }).day) && typeof (v as { sk?: unknown })?.sk === 'string';

export type AuditInput = Omit<AuditEvent, 'eventId' | 'at'>;

/** Appends an immutable audit event. The audit table is append-only for application roles. */
export async function audit(ctx: AppContext, input: AuditInput): Promise<AuditEvent> {
  const now = ctx.clock.now();
  const at = now.toISOString();
  const event: AuditEvent = { eventId: ulid(now.getTime()), at, ...input };
  const item: Record<string, unknown> = {
    pk: `AUDIT#${utcDay(now)}`,
    sk: `${at}#${event.eventId}`,
    ...event,
  };
  if (event.useCaseId) {
    item.gsi1pk = `USECASE#${event.useCaseId}`;
    item.gsi1sk = `${at}#${event.eventId}`;
  }
  await ctx.store.put('audit', item as never, notExists);
  return event;
}

/** Audit event for something a signed-in person did. */
export const byHuman = (userId: string): AuditEvent['actor'] => ({ type: 'human', id: userId });

export interface AuditQuery {
  from: string; // YYYY-MM-DD
  to: string;
  useCaseId?: string;
  action?: string;
  limit: number;
  cursor?: string;
}

/** Lists audit events newest first across bounded day partitions. */
export async function listAudit(ctx: AppContext, q: AuditQuery): Promise<{ items: AuditEvent[]; cursor?: string }> {
  const days: string[] = [];
  const start = new Date(`${q.from}T00:00:00Z`);
  const end = new Date(`${q.to}T00:00:00Z`);
  for (let d = end; d >= start && days.length < 366; d = new Date(d.getTime() - 86400000)) days.push(utcDay(d));
  let cursorDay: string | undefined;
  let cursorSk: string | undefined;
  if (q.cursor) {
    const parsed = decodeJsonCursor(q.cursor, isAuditCursor);
    cursorDay = parsed.day;
    cursorSk = parsed.sk;
  }
  const out: AuditEvent[] = [];
  for (const day of days) {
    if (cursorDay && day > cursorDay) continue;
    const items = q.useCaseId
      ? await queryAll(ctx.store, 'audit', { index: 'gsi1', pk: `USECASE#${q.useCaseId}`, skFrom: `${day}T`, skTo: `${day}T￿`, descending: true }, 5000)
      : await queryAll(ctx.store, 'audit', { pk: `AUDIT#${day}`, descending: true }, 5000);
    for (const item of items) {
      if (cursorDay === day && cursorSk && (item.sk as string) >= cursorSk) continue;
      const e = stripKeys(item) as unknown as AuditEvent;
      if (q.action && e.action !== q.action) continue;
      out.push(e);
      if (out.length >= q.limit) {
        return { items: out, cursor: Buffer.from(JSON.stringify({ day, sk: item.sk })).toString('base64url') };
      }
    }
  }
  return { items: out };
}

/** Storage keys never leave the service layer. */
export function stripKeys<T extends Record<string, unknown>>(item: T): Omit<T, 'pk' | 'sk' | 'gsi1pk' | 'gsi1sk' | 'wspk' | 'wssk' | 'ttl'> {
  const { pk: _pk, sk: _sk, gsi1pk: _a, gsi1sk: _b, wspk: _c, wssk: _d, ttl: _t, ...rest } = item;
  return rest as never;
}
