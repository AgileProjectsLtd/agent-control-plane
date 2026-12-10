// SPDX-License-Identifier: Apache-2.0
// Metric formulas over the list, monthly activity records and the benefit ledger. Ratios are always
// recomputed from summed parts, never averaged. Unknown values are null (displayed N/A).
import { CURRENCY_SYMBOLS, WHOLE_UNIT_CURRENCIES, metricDefinition, type ActivityRecord, type BenefitRecord, type GroupBy, type MetricValue } from '@acp/contracts';

// ---- money ----

/** Money is an integer count of millionths of the workspace's currency. */
export const MICRO = 1_000_000;

const SYMBOL = CURRENCY_SYMBOLS;

export function formatMoney(micros: number | null, currency = 'USD'): string {
  if (micros === null || micros === undefined || Number.isNaN(micros)) return 'N/A';
  const units = micros / MICRO;
  // Won and yen are written whole; other amounts under one unit keep four decimals so they do not read as zero.
  const digits = WHOLE_UNIT_CURRENCIES.includes(currency) ? 0 : units !== 0 && Math.abs(units) < 1 ? 4 : 2;
  const sign = units < 0 ? '-' : '';
  return `${sign}${SYMBOL[currency] ?? `${currency} `}${Math.abs(units).toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
}

export const ratio = (num: number, den: number): number | null => (den > 0 ? num / den : null);
export const percent = (num: number, den: number): number | null => (den > 0 ? Math.round((num / den) * 10000) / 100 : null);

// ---- inputs ----

/** One entry as the metrics see it. */
export interface UseCaseSnapshot {
  useCaseId: string;
  businessUnitId: string;
  provider: string;
  type: string;
  risk: string;
  state: string;
  hasOwner: boolean;
  coverage: string;
  approval: string;
  sensitiveData: boolean;
  /** Breaks a switched-on rule and has no approved exception. */
  flagged: boolean;
  reviewDue: boolean;
}

/** This month's limit and recorded cost for one use case. */
export interface BudgetSnapshot {
  useCaseId: string;
  limitMicros: number;
  spentMicros: number;
}

export interface MetricInputs {
  useCases: UseCaseSnapshot[];
  /** Activity records for the months of the reporting period. */
  activity: ActivityRecord[];
  benefits: BenefitRecord[];
  budgets: BudgetSnapshot[];
  /** The organisation's limit and recorded cost for the current month. */
  organisationBudget?: { limitMicros: number; spentMicros: number };
}

const mv = (metric: string, value: number | null, complete = true, extra: Partial<MetricValue> = {}): MetricValue => ({
  metric,
  value,
  unit: metricDefinition(metric)?.unit ?? 'count',
  complete,
  ...extra,
});

const monetaryValidated = (b: BenefitRecord) => (b.state === 'validated' || b.state === 'realised') && b.monetary && b.validation?.decision === 'approve';
const validatedAmount = (b: BenefitRecord): number => b.validation?.convertedAmountMicros ?? b.amountMicros ?? 0;
const sum = <T>(items: T[], f: (t: T) => number) => items.reduce((a, t) => a + f(t), 0);

/** People using each use case in its latest recorded month, added up (not unique people). */
function activeUsers(activity: ActivityRecord[]): { value: number | null; reported: number } {
  const latest = new Map<string, ActivityRecord>();
  for (const r of activity) {
    if (r.activeUsers === null) continue;
    const cur = latest.get(r.useCaseId);
    if (!cur || cur.month < r.month) latest.set(r.useCaseId, r);
  }
  return { value: latest.size ? sum([...latest.values()], (r) => r.activeUsers ?? 0) : null, reported: latest.size };
}

/** Says how a count that leaves retired entries out relates to everything in the list. */
const retiredNote = (retired: number, total: number): string => `plus ${retired} retired; ${total} in the list`;

export function computeMetric(metric: string, input: MetricInputs): MetricValue {
  const open = input.useCases.filter((u) => u.state !== 'retired');
  const count = (f: (u: UseCaseSnapshot) => boolean) => mv(metric, open.filter(f).length);
  const cost = sum(input.activity, (r) => r.costMicros);
  const uses = sum(input.activity, (r) => r.uses);
  const validated = input.benefits.filter(monetaryValidated);
  const gross = sum(validated, validatedAmount);
  switch (metric) {
    case 'registered_use_cases': {
      // The count leaves retired entries out, and says so, so that it can be reconciled with the list itself.
      const retired = input.useCases.length - open.length;
      return mv(metric, open.length, true, retired ? { note: retiredNote(retired, input.useCases.length) } : {});
    }
    case 'live_use_cases':
      return count((u) => u.state === 'live');
    case 'pipeline_use_cases':
      return count((u) => u.state === 'idea' || u.state === 'assessed' || u.state === 'approved');
    case 'paused_use_cases':
      return count((u) => u.state === 'paused');
    case 'use_cases_missing_owner':
      return count((u) => !u.hasOwner);
    case 'live_without_approval':
      return count((u) => (u.state === 'live' || u.state === 'paused') && u.approval !== 'approved');
    case 'awaiting_approval':
      return count((u) => u.approval === 'pending');
    case 'high_risk_use_cases':
      return count((u) => u.risk === 'high' || u.risk === 'critical');
    case 'sensitive_data_use_cases':
      return count((u) => u.sensitiveData);
    case 'flagged_use_cases':
      return count((u) => u.flagged);
    case 'review_due_use_cases':
      return count((u) => u.reviewDue);
    case 'connected_coverage':
      return mv(metric, percent(open.filter((u) => u.coverage !== 'declared').length, open.length), true, { note: 'of what has been registered here, not of everything in use' });
    case 'uses':
      return mv(metric, uses);
    case 'active_users': {
      const a = activeUsers(input.activity);
      return mv(metric, a.value, true, a.value === null ? { note: 'no figures recorded' } : { note: `reported for ${a.reported} use case${a.reported === 1 ? '' : 's'}; a person using two counts twice` });
    }
    case 'ai_cost':
      return mv(metric, cost, true, { note: 'as recorded; not reconciled to a provider bill' });
    case 'cost_per_use': {
      const v = ratio(cost, uses);
      return mv(metric, v === null ? null : Math.round(v));
    }
    case 'budget_utilisation': {
      // One use case when grouped; the organisation's own limit otherwise.
      if (input.organisationBudget) return mv(metric, percent(input.organisationBudget.spentMicros, input.organisationBudget.limitMicros));
      return mv(metric, percent(sum(input.budgets, (b) => b.spentMicros), sum(input.budgets, (b) => b.limitMicros)));
    }
    case 'use_cases_over_budget':
      return mv(metric, input.budgets.filter((b) => b.spentMicros > b.limitMicros).length);
    case 'claimed_benefit':
      return mv(metric, sum(input.benefits.filter((b) => b.state === 'claimed' && b.monetary), (b) => b.amountMicros ?? 0));
    case 'validated_benefit':
      return mv(metric, validated.length ? gross : null, true, validated.length ? {} : { note: 'no validated monetary benefit' });
    case 'realised_benefit': {
      const realised = input.benefits.filter((b) => b.state === 'realised' && b.monetary);
      return mv(metric, realised.length ? sum(realised, validatedAmount) : null, true, realised.length ? {} : { note: 'no benefit confirmed as realised' });
    }
    case 'capacity_released_hours':
      return mv(metric, sum(input.benefits.filter((b) => (b.state === 'validated' || b.state === 'realised') && b.type === 'capacity_released'), (b) => b.quantity));
    case 'net_benefit':
      if (!validated.length) return mv(metric, null, true, { note: 'requires validated benefit' });
      return mv(metric, gross - cost);
    case 'return_on_cost':
      if (!validated.length || cost <= 0) return mv(metric, null, true, { note: 'N/A: needs validated benefit and recorded cost' });
      return mv(metric, Math.round(((gross - cost) / cost) * 10000) / 100);
    default:
      return mv(metric, null, false, { note: 'unknown metric' });
  }
}

export interface GroupedSeries {
  key: string;
  values: MetricValue[];
}

const REGISTER_DIMENSION: Partial<Record<GroupBy, (u: UseCaseSnapshot) => string>> = {
  use_case: (u) => u.useCaseId,
  business_unit: (u) => u.businessUnitId,
  provider: (u) => u.provider,
  type: (u) => u.type,
  risk: (u) => u.risk,
};

/** A benefit counts once, in the month its period starts (not once per month the period touches). */
const benefitMonth = (b: BenefitRecord) => b.periodStart.slice(0, 7);

/** Groups inputs by a known dimension and computes each metric per group. */
export function computeGrouped(metrics: string[], groupBy: GroupBy, input: MetricInputs, limit = 50): GroupedSeries[] {
  if (groupBy === 'month') {
    const months = new Set<string>([...input.activity.map((r) => r.month), ...input.benefits.map(benefitMonth)]);
    return [...months].sort().map((key) => ({
      key,
      values: metrics.map((m) =>
        computeMetric(m, { ...input, activity: input.activity.filter((r) => r.month === key), benefits: input.benefits.filter((b) => benefitMonth(b) === key), organisationBudget: undefined }),
      ),
    }));
  }
  const keyOf = REGISTER_DIMENSION[groupBy]!;
  const groups = new Map<string, Set<string>>();
  // Names typed by people (providers) are grouped whatever their capitals; the first spelling met is shown.
  const spelling = new Map<string, string>();
  const withFigures = new Set<string>([...input.activity.map((r) => r.useCaseId), ...input.benefits.map((b) => b.useCaseId)]);
  for (const u of input.useCases) {
    // A retired use case is left out of a breakdown unless it has figures in the period: totals must still add up.
    if (u.state === 'retired' && groupBy !== 'use_case' && !withFigures.has(u.useCaseId)) continue;
    const raw = keyOf(u);
    const folded = raw.trim().toLowerCase();
    if (!spelling.has(folded)) spelling.set(folded, raw);
    const k = spelling.get(folded)!;
    if (!groups.has(k)) groups.set(k, new Set());
    groups.get(k)!.add(u.useCaseId);
  }
  const series = [...groups.entries()].map(([key, ids]) => ({
    key,
    values: metrics.map((m) =>
      computeMetric(m, {
        useCases: input.useCases.filter((u) => ids.has(u.useCaseId)),
        activity: input.activity.filter((r) => ids.has(r.useCaseId)),
        benefits: input.benefits.filter((b) => ids.has(b.useCaseId)),
        budgets: input.budgets.filter((b) => ids.has(b.useCaseId)),
      }),
    ),
  }));
  // A use case that is retired, or a group holding only retired ones, is shown only when it has figures to show.
  const retired = new Set(input.useCases.filter((u) => u.state === 'retired').map((u) => u.useCaseId));
  const shown = series.filter((s) => [...groups.get(s.key)!].some((id) => !retired.has(id)) || s.values.some((v) => (v.value ?? 0) !== 0));
  return shown.sort((a, b) => (b.values[0]?.value ?? -1) - (a.values[0]?.value ?? -1) || a.key.localeCompare(b.key)).slice(0, limit);
}

/** Escapes a CSV cell and neutralises spreadsheet formula injection. */
export function csvCell(value: unknown): string {
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  let s = value === null || value === undefined ? '' : String(value);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  if (/[",\n\r]/.test(s)) s = `"${s.replace(/"/g, '""')}"`;
  return s;
}

export function toCsv(rows: unknown[][]): string {
  return rows.map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}
