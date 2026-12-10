// SPDX-License-Identifier: Apache-2.0
// The full page for one use case: its card, where it stands, its latest figures and this month's budget.
import type { UseCaseDetail } from '@acp/contracts';
import type { AppContext } from '../ports';
import { utcMonth } from '../ids';
import { listForUseCase } from './activity';
import { useCaseLimit } from './budgets';
import { loadActiveConfig } from './config';
import { loadCard, summariseOne, type UseCaseItem } from './registry';

export async function toDetail(ctx: AppContext, item: UseCaseItem): Promise<UseCaseDetail> {
  const month = utcMonth(ctx.clock.now());
  const [summary, { card, notes }, activity, config] = await Promise.all([summariseOne(ctx, item), loadCard(ctx, item.useCaseId, item.cardRevision, item.cardHash), listForUseCase(ctx, item.useCaseId), loadActiveConfig(ctx)]);
  return {
    ...summary,
    purpose: card.purpose,
    card,
    notes,
    lastActivityMonth: activity[0]?.month,
    budget: { month, limitMicros: useCaseLimit(config.budgets, item.useCaseId).limitMicros, spentMicros: activity.find((r) => r.month === month)?.costMicros ?? 0 },
  };
}
