// SPDX-License-Identifier: Apache-2.0
// Budgets: a monthly limit per organisation and per agent stage, compared with recorded spend.
// Integer micro-USD throughout. Nothing here blocks spending; it reports where spend stands against the limit.
import type { BudgetsDocument, Stage } from '@acp/contracts';
import type { AppContext } from '../ports';
import { AcpError } from '../errors';
import { queryAll, retryOnConflict, revisionIs, type Item, type TransactOp } from '../store';

export interface BudgetScope {
  agentId: string;
  stage: Stage;
  budgetRef?: string;
}

export function agentLimit(budgets: BudgetsDocument, scope: BudgetScope): number {
  const specific = scope.budgetRef ? budgets.budgets?.find((b) => b.id === scope.budgetRef) : undefined;
  const stageCfg = specific?.[scope.stage] ?? budgets.defaults[scope.stage];
  return stageCfg.monthlyLimitMicroUsd;
}

interface Counter extends Item {
  limitMicroUsd: number;
  spentMicroUsd: number;
  revision: number;
}

async function counterPut(ctx: AppContext, key: { pk: string; sk: string }, limit: number, amount: number, extra: Record<string, unknown>): Promise<TransactOp> {
  const c = ((await ctx.store.get('ledger', key.pk, key.sk)) as Counter | undefined) ?? { ...key, limitMicroUsd: limit, spentMicroUsd: 0, revision: 0 };
  return { type: 'put', table: 'ledger', item: { ...c, ...extra, limitMicroUsd: limit, spentMicroUsd: c.spentMicroUsd + amount, revision: c.revision + 1 }, condition: revisionIs(c.revision) };
}

/**
 * The two conditional writes that add recorded spend for a month to the organisation and agent-stage counters, with
 * the limits then in force. Commit them in one transaction (with whatever records the spend) and retry on conflict.
 */
export async function spendOps(ctx: AppContext, budgets: BudgetsDocument, scope: BudgetScope, period: string, amountMicroUsd: number): Promise<TransactOp[]> {
  if (!Number.isSafeInteger(amountMicroUsd) || amountMicroUsd < 0) throw new AcpError('internal_error', 'invalid spend amount');
  return [
    await counterPut(ctx, { pk: 'BUDGET#org', sk: `PERIOD#${period}` }, budgets.organisationMonthlyLimitMicroUsd, amountMicroUsd, {}),
    await counterPut(ctx, { pk: `BUDGET#agent#${scope.agentId}#${scope.stage}`, sk: `PERIOD#${period}` }, agentLimit(budgets, scope), amountMicroUsd, {
      agentId: scope.agentId,
      stage: scope.stage,
      gsi1pk: `BUDGETS#${period}`,
      gsi1sk: `${scope.agentId}#${scope.stage}`,
    }),
  ];
}

export const counterContention = () => new AcpError('conflict', 'budget counter contention; retry', { status: 409, retryable: true });

/** Adds recorded spend to both counters, or to neither. */
export async function recordSpend(ctx: AppContext, budgets: BudgetsDocument, scope: BudgetScope, period: string, amountMicroUsd: number): Promise<void> {
  await retryOnConflict(async () => ctx.store.transact(await spendOps(ctx, budgets, scope, period, amountMicroUsd)), { attempts: 8, exhausted: counterContention });
}

export async function budgetSnapshot(ctx: AppContext, period: string): Promise<Array<{ agentId: string; stage: Stage; limitMicroUsd: number; spentMicroUsd: number }>> {
  const items = await queryAll(ctx.store, 'ledger', { index: 'gsi1', pk: `BUDGETS#${period}` }, 5000);
  return items.map((i) => ({ agentId: i.agentId as string, stage: i.stage as Stage, limitMicroUsd: i.limitMicroUsd as number, spentMicroUsd: i.spentMicroUsd as number }));
}

export async function orgCounter(ctx: AppContext, period: string): Promise<{ limitMicroUsd: number; spentMicroUsd: number } | undefined> {
  const c = await ctx.store.get('ledger', 'BUDGET#org', `PERIOD#${period}`);
  return c ? { limitMicroUsd: c.limitMicroUsd as number, spentMicroUsd: c.spentMicroUsd as number } : undefined;
}
