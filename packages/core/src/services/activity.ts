// SPDX-License-Identifier: Apache-2.0
// Usage and cost: one record per use case per calendar month, entered by a person or imported from a bill or an
// admin report. A month is corrected by entering it again; the audit trail keeps what it said before.
// Every record says where its figures came from. For an entry linked to an AWS agent, the number of uses can be
// read from AWS by the connection (never cost). A figure a person entered always wins: the reading is kept beside
// it, and never replaces it.
import { ACTIVITY_SOURCES, LIMITS, MONTH_REGEX, PROVIDER_ACTIVITY_SOURCES, type ActivityRecord, type ActivitySource } from '@acp/contracts';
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
  const asked = (body.source ?? 'manual') as ActivitySource;
  if (!ACTIVITY_SOURCES.includes(asked) || PROVIDER_ACTIVITY_SOURCES.includes(asked) || (asked === 'synthetic-demo' && !opts.allowSynthetic)) throw invalid('source must be manual or import');
  if (body.note !== undefined && body.note !== null && (typeof body.note !== 'string' || body.note.length > 300)) throw invalid('note must be text of at most 300 characters');
  const usesGiven = body.uses !== undefined && body.uses !== null;
  const figures = {
    uses: wholeNumber(usesGiven ? body.uses : 0, 'uses', 1_000_000_000),
    activeUsers: body.activeUsers === undefined || body.activeUsers === null ? null : wholeNumber(body.activeUsers, 'activeUsers', 10_000_000),
    costMicros: wholeNumber(body.costMicros ?? 0, 'costMicros', 1_000_000_000_000_000),
  };
  await requireUseCase(ctx, useCaseId);
  const key = { pk: `USECASE#${useCaseId}`, sk: `ACTIVITY#${month}` };
  const { record, before } = await retryOnConflict(
    async () => {
      const current = await ctx.store.get('ledger', key.pk, key.sk);
      // Uses left blank on a month AWS has a reading for: the reading is the figure, and the record says so.
      const reading = typeof current?.awsUses === 'number' ? { awsUses: current.awsUses, awsReadAt: current.awsReadAt as string | undefined } : undefined;
      const fromProvider = !usesGiven && reading !== undefined;
      const source: ActivitySource = fromProvider ? providerSource(ctx, current?.source as ActivitySource | undefined) : asked;
      if (fromProvider) figures.uses = reading.awsUses;
      const next: ActivityRecord = { useCaseId, month, ...figures, ...reading, source, note: typeof body.note === 'string' && body.note.trim() ? body.note.trim() : undefined, recordedBy: actor, recordedAt: ctx.clock.now().toISOString(), version: ((current?.version as number | undefined) ?? 0) + 1 };
      const revision = (current?.revision as number | undefined) ?? 0;
      await ctx.store.put('ledger', { ...key, gsi1pk: 'ACTIVITY', gsi1sk: `${month}#${useCaseId}`, ...next, revision: revision + 1 }, revisionIs(revision));
      return { record: next, before: current };
    },
    { attempts: 4, exhausted: () => contention('this month is being changed by someone else; try again') },
  );
  await audit(ctx, {
    actor: record.source === 'synthetic-demo' ? { type: 'system', id: actor } : byHuman(actor),
    action: before ? 'activity.correct' : 'activity.record',
    target: { type: 'activity', id: `${useCaseId}/${month}` },
    outcome: 'success',
    useCaseId,
    requestId: opts.requestId,
    details: { uses: record.uses, costMicros: record.costMicros, source: record.source, previousUses: (before?.uses as number | undefined) ?? null, previousCostMicros: (before?.costMicros as number | undefined) ?? null },
  });
  return record;
}

const providerSource = (ctx: AppContext, current?: ActivitySource): ActivitySource => (current && PROVIDER_ACTIVITY_SOURCES.includes(current) ? current : ctx.agents?.simulated ? 'simulated-aws' : 'aws');

/**
 * Records what the connection read from the provider for one month: the number of uses, never cost. Where nobody
 * has entered the month, the reading becomes the month's figure. Where a person has, their figure stays and the
 * reading is kept beside it. A reading only ever rises within a month (the provider's count does not fall, though
 * it can stop listing an agent that has gone quiet). Returns true when something was written.
 */
export async function recordProviderReading(ctx: AppContext, useCaseId: string, month: string, uses: number, simulated: boolean): Promise<boolean> {
  if (!MONTH_REGEX.test(month) || !Number.isSafeInteger(uses) || uses < 0) return false;
  const source: ActivitySource = simulated ? 'simulated-aws' : 'aws';
  const key = { pk: `USECASE#${useCaseId}`, sk: `ACTIVITY#${month}` };
  const at = ctx.clock.now().toISOString();
  const result = await retryOnConflict(
    async () => {
      const current = (await ctx.store.get('ledger', key.pk, key.sk)) as (Item & Partial<ActivityRecord>) | undefined;
      const awsUses = Math.max(typeof current?.awsUses === 'number' ? current.awsUses : 0, uses);
      if (current && current.awsUses === awsUses) return { written: false, created: false };
      const theirs = current !== undefined && !PROVIDER_ACTIVITY_SOURCES.includes(current.source as ActivitySource);
      // A reading is not a correction: the record's version counts what people entered, and stays as it is.
      const revision = ((current?.revision as number | undefined) ?? 0) + 1;
      const next = current
        ? { ...current, ...(theirs ? {} : { uses: awsUses }), awsUses, awsReadAt: at, revision }
        : { ...key, gsi1pk: 'ACTIVITY', gsi1sk: `${month}#${useCaseId}`, useCaseId, month, uses: awsUses, activeUsers: null, costMicros: 0, source, awsUses, awsReadAt: at, note: simulated ? 'Simulated reading: nothing was read from AWS' : 'Uses read from Amazon CloudWatch. Cost is not read: enter it.', recordedBy: 'aws-connection', recordedAt: at, version: 1, revision };
      await ctx.store.put('ledger', next as Item, revisionIs((current?.revision as number | undefined) ?? 0));
      return { written: true, created: !current };
    },
    { attempts: 4, exhausted: () => contention('this month is being changed by someone else; try again') },
  );
  // The first reading of a month is in the audit trail; the daily updates to it are not (the record carries when it was last read).
  if (result.created) await audit(ctx, { actor: { type: 'system', id: 'aws-connection' }, action: 'activity.record', target: { type: 'activity', id: `${useCaseId}/${month}` }, outcome: 'success', useCaseId, details: { uses, costMicros: 0, source, previousUses: null, previousCostMicros: null } });
  return result.written;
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
