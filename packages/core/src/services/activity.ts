// SPDX-License-Identifier: Apache-2.0
// Usage and cost: one record per use case per calendar month, entered by a person or imported from a bill or an
// admin report. A month is corrected by entering it again; the audit trail keeps what it said before.
// Nothing here is read from a provider, and every record says where its figures came from.
import { ACTIVITY_SOURCES, LIMITS, MONTH_REGEX, type ActivityRecord, type ActivitySource } from '@acp/contracts';
import type { AppContext } from '../ports';
import { contention, invalid } from '../errors';
import { utcMonth } from '../ids';
import { queryAll, retryOnConflict, revisionIs, type Item } from '../store';
import { audit, byHuman, stripKeys } from './audit';
import { requireUseCase } from './registry';

const toRecord = (item: Item): ActivityRecord => {
  const { revision: _r, ...rest } = stripKeys(item) as Record<string, unknown>;
  return rest as unknown as ActivityRecord;
};

/** The month `n` months before `month` (YYYY-MM). */
export function monthsBefore(month: string, n: number): string {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return utcMonth(new Date(Date.UTC(y, m - 1 - n, 1)));
}

const wholeNumber = (v: unknown, name: string, max: number): number => {
  if (!Number.isSafeInteger(v) || (v as number) < 0 || (v as number) > max) throw invalid(`${name} must be a whole number from 0 to ${max}`);
  return v as number;
};

export interface ActivityInput {
  uses?: unknown;
  activeUsers?: unknown;
  costMicros?: unknown;
  source?: unknown;
  note?: unknown;
}

/** Records, or corrects, one month's usage and cost for a use case. */
export async function putMonth(ctx: AppContext, useCaseId: string, month: string, body: ActivityInput, actor: string, opts: { requestId?: string; allowSynthetic?: boolean } = {}): Promise<ActivityRecord> {
  if (!MONTH_REGEX.test(month)) throw invalid('month must be YYYY-MM');
  const thisMonth = utcMonth(ctx.clock.now());
  if (month > thisMonth) throw invalid('figures cannot be recorded for a month that has not started');
  if (month < monthsBefore(thisMonth, LIMITS.reportMonths)) throw invalid(`figures can be recorded for the last ${LIMITS.reportMonths} months`);
  const source = (body.source ?? 'manual') as ActivitySource;
  if (!ACTIVITY_SOURCES.includes(source) || (source === 'synthetic-demo' && !opts.allowSynthetic)) throw invalid('source must be manual or import');
  if (body.note !== undefined && body.note !== null && (typeof body.note !== 'string' || body.note.length > 300)) throw invalid('note must be text of at most 300 characters');
  const figures = {
    uses: wholeNumber(body.uses ?? 0, 'uses', 1_000_000_000),
    activeUsers: body.activeUsers === undefined || body.activeUsers === null ? null : wholeNumber(body.activeUsers, 'activeUsers', 10_000_000),
    costMicros: wholeNumber(body.costMicros ?? 0, 'costMicros', 1_000_000_000_000_000),
  };
  await requireUseCase(ctx, useCaseId);
  const key = { pk: `USECASE#${useCaseId}`, sk: `ACTIVITY#${month}` };
  const { record, before } = await retryOnConflict(
    async () => {
      const current = await ctx.store.get('ledger', key.pk, key.sk);
      const next: ActivityRecord = { useCaseId, month, ...figures, source, note: typeof body.note === 'string' && body.note.trim() ? body.note.trim() : undefined, recordedBy: actor, recordedAt: ctx.clock.now().toISOString(), version: ((current?.version as number | undefined) ?? 0) + 1 };
      await ctx.store.put('ledger', { ...key, gsi1pk: 'ACTIVITY', gsi1sk: `${month}#${useCaseId}`, ...next, revision: next.version }, revisionIs((current?.revision as number | undefined) ?? 0));
      return { record: next, before: current };
    },
    { attempts: 4, exhausted: () => contention('this month is being changed by someone else; try again') },
  );
  await audit(ctx, {
    actor: source === 'synthetic-demo' ? { type: 'system', id: actor } : byHuman(actor),
    action: before ? 'activity.correct' : 'activity.record',
    target: { type: 'activity', id: `${useCaseId}/${month}` },
    outcome: 'success',
    useCaseId,
    requestId: opts.requestId,
    details: { uses: record.uses, costMicros: record.costMicros, source, previousUses: (before?.uses as number | undefined) ?? null, previousCostMicros: (before?.costMicros as number | undefined) ?? null },
  });
  return record;
}

/** A use case's monthly figures, newest month first. */
export async function listForUseCase(ctx: AppContext, useCaseId: string): Promise<ActivityRecord[]> {
  return (await queryAll(ctx.store, 'ledger', { pk: `USECASE#${useCaseId}`, skPrefix: 'ACTIVITY#', descending: true }, 500)).map(toRecord);
}

/** Every use case's figures for the months `from`..`to` inclusive (YYYY-MM). */
export async function listRange(ctx: AppContext, from: string, to: string): Promise<ActivityRecord[]> {
  return (await queryAll(ctx.store, 'ledger', { index: 'gsi1', pk: 'ACTIVITY', skFrom: `${from}#`, skTo: `${to}#￿` }, 50_000)).map(toRecord);
}
export const listForMonth = (ctx: AppContext, month: string): Promise<ActivityRecord[]> => listRange(ctx, month, month);

/** Everything recorded, for export. */
export async function listAllActivity(ctx: AppContext): Promise<ActivityRecord[]> {
  return (await queryAll(ctx.store, 'ledger', { index: 'gsi1', pk: 'ACTIVITY' }, 100_000)).map(toRecord);
}
