// SPDX-License-Identifier: Apache-2.0
// Application-level budget admission: atomic worst-case reservations against both the
// organisation and agent-stage counters, idempotent settlement, conservative handling
// of ambiguous outcomes. Integer micro-USD throughout.
import type { BudgetsDocument, Stage } from '@acp/contracts';
import type { AppContext } from '../ports';
import { AcpError, ConditionFailedError } from '../errors';
import { prefixedId, utcMonth } from '../ids';
import { attrIs, notExists, revisionIs, type Item, type TransactOp } from '../store';

export interface BudgetScope {
  agentId: string;
  stage: Stage;
  budgetRef?: string;
}

export interface Reservation {
  reservationId: string;
  periodId: string;
  agentId: string;
  stage: Stage;
  amountMicroUsd: number;
  state: 'reserved' | 'settled' | 'released' | 'ambiguous';
}

export function agentLimit(budgets: BudgetsDocument, scope: BudgetScope): number {
  const specific = scope.budgetRef ? budgets.budgets?.find((b) => b.id === scope.budgetRef) : undefined;
  const stageCfg = specific?.[scope.stage] ?? budgets.defaults[scope.stage];
  return stageCfg.monthlyLimitMicroUsd;
}

const orgKey = (period: string) => ({ pk: 'BUDGET#org', sk: `PERIOD#${period}` });
const agentKeyFor = (scope: BudgetScope, period: string) => ({ pk: `BUDGET#agent#${scope.agentId}#${scope.stage}`, sk: `PERIOD#${period}` });

interface Counter extends Item {
  limitMicroUsd: number;
  spentMicroUsd: number;
  reservedMicroUsd: number;
  revision: number;
}

const emptyCounter = (key: { pk: string; sk: string }, limit: number): Counter => ({ ...key, limitMicroUsd: limit, spentMicroUsd: 0, reservedMicroUsd: 0, revision: 0 });

async function readCounter(ctx: AppContext, key: { pk: string; sk: string }, limit: number): Promise<Counter> {
  const item = (await ctx.store.get('ledger', key.pk, key.sk)) as Counter | undefined;
  return item ?? emptyCounter(key, limit);
}

const counterOp = (c: Counter, patch: Partial<Counter>): TransactOp => ({
  type: 'put',
  table: 'ledger',
  item: { ...c, ...patch, revision: c.revision + 1 },
  condition: revisionIs(c.revision),
});

/**
 * Reserves `amount` against org and agent-stage limits for the current UTC month.
 * Includes all outstanding reservations. Bounded retries under contention.
 */
export async function reserve(ctx: AppContext, budgets: BudgetsDocument, scope: BudgetScope, amount: number, refs: { runId: string; actionId: string }): Promise<Reservation> {
  if (!Number.isSafeInteger(amount) || amount < 0) throw new AcpError('internal_error', 'invalid reservation amount', { status: 500 });
  const now = ctx.clock.now();
  const periodId = utcMonth(now);
  const orgLimit = budgets.organisationMonthlyLimitMicroUsd;
  const aLimit = agentLimit(budgets, scope);
  const reservationId = prefixedId('res', now.getTime());
  for (let attempt = 0; attempt < 8; attempt++) {
    const [org, agent] = await Promise.all([readCounter(ctx, orgKey(periodId), orgLimit), readCounter(ctx, agentKeyFor(scope, periodId), aLimit)]);
    if (org.spentMicroUsd + org.reservedMicroUsd + amount > orgLimit) throw new AcpError('budget_exceeded', 'organisation monthly budget would be exceeded', { status: 429, retryable: false });
    if (agent.spentMicroUsd + agent.reservedMicroUsd + amount > aLimit) throw new AcpError('budget_exceeded', `agent ${scope.stage} monthly budget would be exceeded`, { status: 429, retryable: false });
    const reservation: Reservation = { reservationId, periodId, agentId: scope.agentId, stage: scope.stage, amountMicroUsd: amount, state: 'reserved' };
    try {
      await ctx.store.transact([
        counterOp(org, { limitMicroUsd: orgLimit, reservedMicroUsd: org.reservedMicroUsd + amount }),
        counterOp(agent, { limitMicroUsd: aLimit, reservedMicroUsd: agent.reservedMicroUsd + amount, agentId: scope.agentId, stage: scope.stage, gsi1pk: `BUDGETS#${periodId}`, gsi1sk: `${scope.agentId}#${scope.stage}` }),
        {
          type: 'put',
          table: 'ledger',
          item: { pk: `RES#${reservationId}`, sk: 'META', ...reservation, runId: refs.runId, actionId: refs.actionId, createdAt: now.toISOString(), revision: 1 },
          condition: notExists,
        },
      ]);
      return reservation;
    } catch (e) {
      if (!(e instanceof ConditionFailedError)) throw e;
      await new Promise((r) => setTimeout(r, Math.min(50, 2 ** attempt) * Math.random()));
    }
  }
  throw new AcpError('budget_contention', 'budget reservation contention; retry later', { status: 429, retryable: true });
}

export interface Settlement {
  actualMicroUsd: number;
  usageEvent: Record<string, unknown> & { eventId: string };
}

/**
 * Settles a reservation with the actual cost in one transaction: counters move the
 * reserved amount to spent (actual), the usage event is written once. Idempotent.
 * The original budget period is carried through, including across month boundaries.
 */
export async function settle(ctx: AppContext, reservationId: string, settlement: Settlement): Promise<'settled' | 'already_settled'> {
  for (let attempt = 0; attempt < 8; attempt++) {
    const res = await ctx.store.get('ledger', `RES#${reservationId}`, 'META');
    if (!res) throw new AcpError('internal_error', 'reservation not found', { status: 500 });
    if (res.state === 'settled' || res.state === 'released') return 'already_settled';
    const r = res as unknown as Reservation & { revision: number };
    const scope = { agentId: r.agentId, stage: r.stage };
    const [org, agent] = await Promise.all([readCounter(ctx, orgKey(r.periodId), 0), readCounter(ctx, agentKeyFor(scope, r.periodId), 0)]);
    const actual = settlement.actualMicroUsd;
    try {
      await ctx.store.transact([
        { type: 'put', table: 'ledger', item: { ...res, state: 'settled', actualMicroUsd: actual, settledAt: ctx.clock.now().toISOString(), revision: r.revision + 1 }, condition: revisionIs(r.revision) },
        counterOp(org, { reservedMicroUsd: Math.max(0, org.reservedMicroUsd - r.amountMicroUsd), spentMicroUsd: org.spentMicroUsd + actual }),
        counterOp(agent, { reservedMicroUsd: Math.max(0, agent.reservedMicroUsd - r.amountMicroUsd), spentMicroUsd: agent.spentMicroUsd + actual }),
        { type: 'put', table: 'ledger', item: { pk: `USAGE#${settlement.usageEvent.eventId}`, sk: 'META', ...settlement.usageEvent, periodId: r.periodId }, condition: notExists },
      ]);
      if (actual > r.amountMicroUsd) ctx.log.warn('actual usage exceeded reservation', { reservationId, reserved: r.amountMicroUsd, actual });
      return 'settled';
    } catch (e) {
      if (!(e instanceof ConditionFailedError)) throw e;
    }
  }
  throw new AcpError('budget_contention', 'settlement contention', { status: 503, retryable: true });
}

/** Releases an unused reservation (definitive failure before billable processing). Idempotent. */
export async function release(ctx: AppContext, reservationId: string): Promise<void> {
  for (let attempt = 0; attempt < 8; attempt++) {
    const res = await ctx.store.get('ledger', `RES#${reservationId}`, 'META');
    if (!res || res.state !== 'reserved') return;
    const r = res as unknown as Reservation & { revision: number };
    const scope = { agentId: r.agentId, stage: r.stage };
    const [org, agent] = await Promise.all([readCounter(ctx, orgKey(r.periodId), 0), readCounter(ctx, agentKeyFor(scope, r.periodId), 0)]);
    try {
      await ctx.store.transact([
        { type: 'put', table: 'ledger', item: { ...res, state: 'released', releasedAt: ctx.clock.now().toISOString(), revision: r.revision + 1 }, condition: revisionIs(r.revision) },
        counterOp(org, { reservedMicroUsd: Math.max(0, org.reservedMicroUsd - r.amountMicroUsd) }),
        counterOp(agent, { reservedMicroUsd: Math.max(0, agent.reservedMicroUsd - r.amountMicroUsd) }),
      ]);
      return;
    } catch (e) {
      if (!(e instanceof ConditionFailedError)) throw e;
    }
  }
  throw new AcpError('budget_contention', 'release contention', { status: 503, retryable: true });
}

/** Marks a reservation ambiguous: it is retained (never quietly freed) until operator reconciliation. */
export async function markAmbiguous(ctx: AppContext, reservationId: string, detail: string): Promise<void> {
  const res = await ctx.store.get('ledger', `RES#${reservationId}`, 'META');
  if (!res || res.state !== 'reserved') return;
  await ctx.store.put('ledger', { ...res, state: 'ambiguous', ambiguousDetail: detail, revision: (res.revision as number) + 1, gsi1pk: 'RES#ambiguous', gsi1sk: res.reservationId as string }, attrIs('revision', res.revision as number));
}

export async function budgetSnapshot(ctx: AppContext, period: string): Promise<Array<{ agentId: string; stage: Stage; limitMicroUsd: number; spentMicroUsd: number; reservedMicroUsd: number }>> {
  const { queryAll } = await import('../store');
  const items = await queryAll(ctx.store, 'ledger', { index: 'gsi1', pk: `BUDGETS#${period}` }, 5000);
  return items.map((i) => ({ agentId: i.agentId as string, stage: i.stage as Stage, limitMicroUsd: i.limitMicroUsd as number, spentMicroUsd: i.spentMicroUsd as number, reservedMicroUsd: i.reservedMicroUsd as number }));
}

export async function orgCounter(ctx: AppContext, period: string): Promise<{ limitMicroUsd: number; spentMicroUsd: number; reservedMicroUsd: number } | undefined> {
  const c = await ctx.store.get('ledger', 'BUDGET#org', `PERIOD#${period}`);
  return c ? { limitMicroUsd: c.limitMicroUsd as number, spentMicroUsd: c.spentMicroUsd as number, reservedMicroUsd: c.reservedMicroUsd as number } : undefined;
}

// ---- concurrency ----

/** Acquires a concurrency slot for a run (agent-stage counter with revision check). */
export async function acquireRunSlot(ctx: AppContext, agentId: string, stage: Stage, max: number, runId: string): Promise<void> {
  for (let attempt = 0; attempt < 8; attempt++) {
    const c = await ctx.store.get('ledger', `CONC#${agentId}#${stage}`, 'COUNTER');
    const active = (c?.active as number | undefined) ?? 0;
    if (active >= max) throw new AcpError('concurrency_limit_exceeded', `maximum ${max} concurrent runs for this agent stage`, { status: 429 });
    try {
      await ctx.store.transact([
        { type: 'put', table: 'ledger', item: { pk: `CONC#${agentId}#${stage}`, sk: 'COUNTER', active: active + 1, revision: ((c?.revision as number) ?? 0) + 1 }, condition: revisionIs((c?.revision as number) ?? 0) },
        { type: 'put', table: 'ledger', item: { pk: `CONC#${agentId}#${stage}`, sk: `SLOT#${runId}`, runId, at: ctx.clock.now().toISOString() }, condition: notExists },
      ]);
      return;
    } catch (e) {
      if (!(e instanceof ConditionFailedError)) throw e;
    }
  }
  throw new AcpError('concurrency_limit_exceeded', 'concurrency contention', { status: 429, retryable: true });
}

/** Releases a run's slot exactly once (slot item deletion is the idempotency guard). */
export async function releaseRunSlot(ctx: AppContext, agentId: string, stage: Stage, runId: string): Promise<void> {
  for (let attempt = 0; attempt < 8; attempt++) {
    const slot = await ctx.store.get('ledger', `CONC#${agentId}#${stage}`, `SLOT#${runId}`);
    if (!slot) return;
    const c = await ctx.store.get('ledger', `CONC#${agentId}#${stage}`, 'COUNTER');
    if (!c) return;
    try {
      await ctx.store.transact([
        { type: 'delete', table: 'ledger', pk: `CONC#${agentId}#${stage}`, sk: `SLOT#${runId}`, condition: { op: 'exists' } },
        { type: 'put', table: 'ledger', item: { ...c, active: Math.max(0, (c.active as number) - 1), revision: (c.revision as number) + 1 }, condition: revisionIs(c.revision as number) },
      ]);
      return;
    } catch (e) {
      if (!(e instanceof ConditionFailedError)) throw e;
    }
  }
}

/**
 * Charges spend that no reservation covered (found by invocation-log reconciliation: unpermitted calls,
 * under-reported usage). Counters move straight to spent, so later permits see it. Idempotent per eventId.
 * Returns the agent-stage counter after the charge, or 'duplicate'.
 */
export async function chargeAdjustment(
  ctx: AppContext,
  budgets: BudgetsDocument,
  scope: BudgetScope,
  amount: number,
  at: Date,
  usageEvent: Record<string, unknown> & { eventId: string },
): Promise<{ spentMicroUsd: number; limitMicroUsd: number } | 'duplicate'> {
  if (!Number.isSafeInteger(amount) || amount < 0) throw new AcpError('internal_error', 'invalid adjustment amount', { status: 500 });
  const periodId = utcMonth(at);
  const orgLimit = budgets.organisationMonthlyLimitMicroUsd;
  const aLimit = agentLimit(budgets, scope);
  for (let attempt = 0; attempt < 8; attempt++) {
    const existing = await ctx.store.get('ledger', `USAGE#${usageEvent.eventId}`, 'META');
    if (existing) return 'duplicate';
    const [org, agent] = await Promise.all([readCounter(ctx, orgKey(periodId), orgLimit), readCounter(ctx, agentKeyFor(scope, periodId), aLimit)]);
    try {
      await ctx.store.transact([
        counterOp(org, { limitMicroUsd: orgLimit, spentMicroUsd: org.spentMicroUsd + amount }),
        counterOp(agent, { limitMicroUsd: aLimit, spentMicroUsd: agent.spentMicroUsd + amount, agentId: scope.agentId, stage: scope.stage, gsi1pk: `BUDGETS#${periodId}`, gsi1sk: `${scope.agentId}#${scope.stage}` }),
        { type: 'put', table: 'ledger', item: { pk: `USAGE#${usageEvent.eventId}`, sk: 'META', ...usageEvent, periodId, adjustment: true }, condition: notExists },
      ]);
      return { spentMicroUsd: agent.spentMicroUsd + amount, limitMicroUsd: aLimit };
    } catch (e) {
      if (!(e instanceof ConditionFailedError)) throw e;
    }
  }
  throw new AcpError('budget_contention', 'adjustment contention', { status: 503, retryable: true });
}
