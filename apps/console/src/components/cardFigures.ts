// SPDX-License-Identifier: Apache-2.0
// The figures a use-case card shows: the last whole month's recorded usage and cost, against the monthly limit.
// The last whole month, not this one, because people record a month once it is over.
import { useMemo } from 'react';
import type { ActivityRecord, BudgetsView } from '@acp/contracts';
import { useAsync } from '@acp/ui';
import { api } from '../api';
import type { CardFigures } from './UseCaseCard';

/** The month before a YYYY-MM month. */
export function previousMonth(month: string): string {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(y, m - 2, 1)).toISOString().slice(0, 7);
}

/** One use case's figures for a month: its record if anyone made one, and the limit that applies to it. */
export function figuresFor(useCaseId: string, month: string, records: ReadonlyArray<ActivityRecord>, budgets: Pick<BudgetsView, 'useCases' | 'defaultUseCaseMonthlyLimitMicros'> | undefined): CardFigures {
  const limit = budgets?.useCases.find((b) => b.useCaseId === useCaseId)?.limitMicros ?? budgets?.defaultUseCaseMonthlyLimitMicros ?? 0;
  return { month, record: records.find((r) => r.useCaseId === useCaseId && r.month === month), limitMicros: limit };
}

/**
 * Last month's figures for every use case, in two requests. `undefined` while loading, or when they cannot be
 * read: the cards are complete without them.
 */
export function useRegisterFigures(): { figures: ((useCaseId: string) => CardFigures) | undefined; reload: () => void } {
  const { data, reload } = useAsync(async () => {
    const budgets = await api.data<BudgetsView>('/api/v1/budgets');
    const month = previousMonth(budgets.month);
    const records = (await api.all<ActivityRecord>(`/api/v1/activity?month=${month}`)).data;
    return { budgets, month, records };
  }, []);
  return useMemo(() => ({ figures: data ? (id: string) => figuresFor(id, data.month, data.records, data.budgets) : undefined, reload }), [data, reload]);
}
