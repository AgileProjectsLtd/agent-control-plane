// SPDX-License-Identifier: Apache-2.0
// Budgets: a monthly limit for the organisation and for each use case, compared with the cost recorded for the
// month. A limit of 0 means none has been set. Nothing here blocks spending; it reports where spend stands.
import type { ActivityRecord, BudgetsDocument, BudgetsView } from '@acp/contracts';
import type { BudgetSnapshot } from '@acp/metrics';
import type { AppContext } from '../ports';
import { utcMonth } from '../ids';
import { listForMonth } from './activity';
import { loadActiveConfig } from './config';
import { listUseCaseItems, type UseCaseItem } from './registry';

/** The monthly limit that applies to a use case: its own, or the default. 0 = no limit. */
export function useCaseLimit(budgets: BudgetsDocument, useCaseId: string): { limitMicros: number; explicit: boolean } {
  const own = budgets.useCases?.find((u) => u.useCaseId === useCaseId);
  return own ? { limitMicros: own.monthlyLimitMicros, explicit: true } : { limitMicros: budgets.defaultUseCaseMonthlyLimitMicros, explicit: false };
}

const spentBy = (activity: ActivityRecord[]) => {
  const spent = new Map<string, number>();
  for (const r of activity) spent.set(r.useCaseId, (spent.get(r.useCaseId) ?? 0) + r.costMicros);
  return spent;
};

/** Limits against recorded cost for one month, for the use cases that have a limit. */
export function budgetSnapshots(budgets: BudgetsDocument, useCases: Pick<UseCaseItem, 'useCaseId' | 'state'>[], monthActivity: ActivityRecord[]): { useCases: BudgetSnapshot[]; organisation?: { limitMicros: number; spentMicros: number } } {
  const spent = spentBy(monthActivity);
  const snapshots = useCases
    .filter((u) => u.state !== 'retired')
    .map((u) => ({ useCaseId: u.useCaseId, limitMicros: useCaseLimit(budgets, u.useCaseId).limitMicros, spentMicros: spent.get(u.useCaseId) ?? 0 }))
    .filter((b) => b.limitMicros > 0);
  const total = monthActivity.reduce((a, r) => a + r.costMicros, 0);
  return { useCases: snapshots, organisation: budgets.organisationMonthlyLimitMicros > 0 ? { limitMicros: budgets.organisationMonthlyLimitMicros, spentMicros: total } : undefined };
}

/** The Finance view of limits for the current month. */
export async function budgetsView(ctx: AppContext): Promise<BudgetsView> {
  const month = utcMonth(ctx.clock.now());
  const [config, useCases, activity] = await Promise.all([loadActiveConfig(ctx), listUseCaseItems(ctx), listForMonth(ctx, month)]);
  const spent = spentBy(activity);
  return {
    month,
    organisationMonthlyLimitMicros: config.budgets.organisationMonthlyLimitMicros,
    organisationSpentMicros: activity.reduce((a, r) => a + r.costMicros, 0),
    defaultUseCaseMonthlyLimitMicros: config.budgets.defaultUseCaseMonthlyLimitMicros,
    alertThresholdPercent: config.budgets.alertThresholdPercent ?? 80,
    useCases: useCases
      .filter((u) => u.state !== 'retired')
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((u) => ({ useCaseId: u.useCaseId, name: u.name, ...useCaseLimit(config.budgets, u.useCaseId), spentMicros: spent.get(u.useCaseId) ?? 0 })),
    revision: config.manifest.documents.budgets!.revision,
  };
}
