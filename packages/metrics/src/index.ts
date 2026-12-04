// SPDX-License-Identifier: Apache-2.0
// Metric formulas and rollups. Ratios are always recomputed from summed
// numerators and denominators, never averaged. Unknown values are null (displayed N/A).
import { metricDefinition, type BenefitRecord, type MetricValue, type Stage } from '@acp/contracts';

export interface DailyRollup {
  day: string; // YYYY-MM-DD (UTC)
  agentId: string;
  businessUnitId: string;
  stage: Stage;
  runs_started: number;
  runs_succeeded: number;
  runs_failed: number;
  runs_cancelled: number;
  runs_with_intervention: number;
  functional_passed: number;
  functional_evaluated: number;
  business_success: number;
  business_verified: number;
  model_calls: number;
  input_tokens: number;
  output_tokens: number;
  model_cost_micro_usd: number;
  /** Model calls from summaries labelled synthetic (demo data). */
  synthetic_calls: number;
  by_model: Record<string, { calls: number; tokens: number; cost_micro_usd: number }>;
  /** Number of daily summaries included. */
  summary_days: number;
}

export function emptyRollup(day: string, agentId: string, businessUnitId: string, stage: Stage): DailyRollup {
  return {
    day,
    agentId,
    businessUnitId,
    stage,
    runs_started: 0,
    runs_succeeded: 0,
    runs_failed: 0,
    runs_cancelled: 0,
    runs_with_intervention: 0,
    functional_passed: 0,
    functional_evaluated: 0,
    business_success: 0,
    business_verified: 0,
    model_calls: 0,
    input_tokens: 0,
    output_tokens: 0,
    model_cost_micro_usd: 0,
    synthetic_calls: 0,
    by_model: {},
    summary_days: 0,
  };
}

// ---- money ----

export const MICRO = 1_000_000;

/** Cost in micro-USD for `tokens` at `ratePerMillion` micro-USD per million tokens (rounded up). */
export function tokenCostMicroUsd(tokens: number, ratePerMillionMicroUsd: number): number {
  if (!Number.isSafeInteger(tokens) || tokens < 0) throw new Error('tokens must be a non-negative integer');
  if (!Number.isSafeInteger(ratePerMillionMicroUsd) || ratePerMillionMicroUsd < 0) throw new Error('rate must be a non-negative integer');
  // BigInt avoids precision loss for large products.
  const product = BigInt(tokens) * BigInt(ratePerMillionMicroUsd);
  const q = product / 1_000_000n;
  return Number(product % 1_000_000n === 0n ? q : q + 1n);
}

export function formatUsd(microUsd: number | null, opts: { precise?: boolean } = {}): string {
  if (microUsd === null || microUsd === undefined || Number.isNaN(microUsd)) return 'N/A';
  const usd = microUsd / MICRO;
  const digits = opts.precise || Math.abs(usd) < 1 ? 4 : 2;
  const sign = usd < 0 ? '-' : '';
  return `${sign}$${Math.abs(usd).toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
}

export const ratio = (num: number, den: number): number | null => (den > 0 ? num / den : null);
export const percent = (num: number, den: number): number | null => (den > 0 ? Math.round((num / den) * 10000) / 100 : null);

// ---- metric computation ----

export interface AgentSnapshot {
  agentId: string;
  businessUnitId: string;
  state: string;
  hasOwners: boolean;
  coverage: string;
}
export interface BudgetSnapshot {
  agentId: string;
  stage: Stage;
  limitMicroUsd: number;
  spentMicroUsd: number;
}

export interface MetricInputs {
  rollups: DailyRollup[];
  benefits: BenefitRecord[];
  agents: AgentSnapshot[];
  budgets: BudgetSnapshot[];
  /** Optional manually attributed recurring operating cost for the period (micro-USD). */
  attributedOperatingCostMicroUsd?: number;
}

type Sum = Omit<DailyRollup, 'day' | 'agentId' | 'businessUnitId' | 'stage' | 'by_model'>;

export function sumRollups(rollups: DailyRollup[]): Sum {
  const acc = emptyRollup('', '', '', 'production') as unknown as Sum & Record<string, unknown>;
  for (const r of rollups) {
    for (const [k, v] of Object.entries(r)) {
      if (typeof v === 'number') (acc as Record<string, number>)[k] = ((acc as Record<string, number>)[k] ?? 0) + v;
    }
  }
  return acc;
}

const mv = (metric: string, value: number | null, complete = true, extra: Partial<MetricValue> = {}): MetricValue => ({
  metric,
  value,
  unit: metricDefinition(metric)?.unit ?? 'count',
  complete,
  ...extra,
});

const monetaryValidated = (b: BenefitRecord) => (b.state === 'validated' || b.state === 'realised') && b.monetary && b.validation?.decision === 'approve';
const validatedAmount = (b: BenefitRecord): number => b.validation?.convertedAmountMicroUsd ?? b.amountMicroUsd ?? 0;

export function computeMetric(metric: string, input: MetricInputs): MetricValue {
  const s = sumRollups(input.rollups);
  const terminal = s.runs_succeeded + s.runs_failed;
  const active = input.agents.filter((a) => a.state !== 'retired');
  const validated = input.benefits.filter(monetaryValidated);
  const gross = validated.reduce((a, b) => a + validatedAmount(b), 0);
  const operatingCost = s.model_cost_micro_usd + (input.attributedOperatingCostMicroUsd ?? 0);
  switch (metric) {
    case 'registered_agents':
      return mv(metric, active.length);
    case 'draft_agents':
      return mv(metric, active.filter((a) => a.state === 'draft').length);
    case 'active_production_agents':
      return mv(metric, active.filter((a) => a.state === 'active').length);
    case 'suspended_agents':
      return mv(metric, active.filter((a) => a.state === 'suspended').length);
    case 'agents_missing_owners':
      return mv(metric, active.filter((a) => !a.hasOwners).length);
    case 'run_count':
      return mv(metric, s.runs_started);
    case 'technical_success_rate':
      return mv(metric, percent(s.runs_succeeded, terminal), true, { note: `${s.runs_cancelled} cancelled runs excluded` });
    case 'runs_failed':
      return mv(metric, s.runs_failed);
    case 'runs_cancelled':
      return mv(metric, s.runs_cancelled);
    case 'functional_success_rate':
      return mv(metric, percent(s.functional_passed, s.functional_evaluated));
    case 'business_success_rate':
      return mv(metric, percent(s.business_success, s.business_verified), true, {
        note: `outcome coverage ${percent(s.business_verified, s.runs_started) ?? 'N/A'}% of runs`,
      });
    case 'business_outcome_coverage':
      return mv(metric, percent(s.business_verified, s.runs_started));
    case 'human_intervention_rate':
      return mv(metric, percent(s.runs_with_intervention, s.runs_started));
    case 'model_calls':
      return mv(metric, s.model_calls);
    case 'input_tokens':
      return mv(metric, s.input_tokens);
    case 'output_tokens':
      return mv(metric, s.output_tokens);
    case 'total_tokens':
      return mv(metric, s.input_tokens + s.output_tokens);
    case 'model_cost_usd':
      return mv(metric, s.model_cost_micro_usd, true, { note: 'as recorded; not reconciled to a provider bill' });
    case 'cost_per_run':
      return mv(metric, nullableRound(ratio(s.model_cost_micro_usd, s.runs_started)));
    case 'cost_per_success':
      return mv(metric, nullableRound(ratio(s.model_cost_micro_usd, s.business_success)));
    case 'budget_utilisation': {
      const limit = input.budgets.reduce((a, b) => a + b.limitMicroUsd, 0);
      const used = input.budgets.reduce((a, b) => a + b.spentMicroUsd, 0);
      return mv(metric, percent(used, limit));
    }
    case 'compliance_coverage':
      return mv(metric, percent(active.filter((a) => a.coverage !== 'declared').length, active.length), true, {
        note: 'denominator is what has been registered here, not everything in use',
      });
    case 'claimed_benefit_usd':
      return mv(metric, input.benefits.filter((b) => b.state === 'claimed' && b.monetary).reduce((a, b) => a + (b.amountMicroUsd ?? 0), 0));
    case 'realised_benefit_usd': {
      const realised = input.benefits.filter((b) => b.state === 'realised' && b.monetary);
      return mv(metric, realised.length ? realised.reduce((a, b) => a + validatedAmount(b), 0) : null, true, realised.length ? {} : { note: 'no benefit confirmed as realised' });
    }
    case 'verified_gross_benefit_usd':
      return mv(metric, validated.length ? gross : null, true, validated.length ? {} : { note: 'no validated monetary benefit' });
    case 'capacity_released_hours':
      return mv(
        metric,
        input.benefits.filter((b) => (b.state === 'validated' || b.state === 'realised') && b.type === 'capacity_released').reduce((a, b) => a + b.quantity, 0),
      );
    case 'net_operating_benefit_usd':
      if (!validated.length) return mv(metric, null, true, { note: 'requires validated benefit' });
      return mv(metric, gross - operatingCost);
    case 'operating_roi':
      if (!validated.length || operatingCost <= 0) return mv(metric, null, true, { note: 'N/A: insufficient validated benefit or cost data' });
      return mv(metric, Math.round(((gross - operatingCost) / operatingCost) * 10000) / 100, true, { provisional: new Set(input.rollups.map((r) => r.day)).size < 7 });
    default:
      return mv(metric, null, false, { note: 'unknown metric' });
  }
}

const nullableRound = (v: number | null): number | null => (v === null ? null : Math.round(v));

export type GroupBy = 'day' | 'month' | 'agent' | 'business_unit' | 'model' | 'stage';

export interface GroupedSeries {
  key: string;
  values: MetricValue[];
}

/** Groups inputs by a known dimension and computes each metric per group. */
export function computeGrouped(metrics: string[], groupBy: GroupBy, input: MetricInputs, limit = 50): GroupedSeries[] {
  if (groupBy === 'model') {
    const by: Record<string, { calls: number; tokens: number; cost: number }> = {};
    for (const r of input.rollups) {
      for (const [model, v] of Object.entries(r.by_model)) {
        const t = (by[model] ??= { calls: 0, tokens: 0, cost: 0 });
        t.calls += v.calls;
        t.tokens += v.tokens;
        t.cost += v.cost_micro_usd;
      }
    }
    return Object.entries(by)
      .sort((a, b) => b[1].cost - a[1].cost || b[1].calls - a[1].calls)
      .slice(0, limit)
      .map(([model, v]) => ({
        key: model,
        values: metrics.map((m) =>
          m === 'model_calls' ? mv(m, v.calls) : m === 'model_cost_usd' ? mv(m, v.cost) : m === 'total_tokens' ? mv(m, v.tokens) : mv(m, null, false),
        ),
      }));
  }
  const keyOf = (r: { day?: string; agentId: string; businessUnitId: string; stage?: string }): string => {
    switch (groupBy) {
      case 'day':
        return r.day ?? '';
      case 'month':
        return (r.day ?? '').slice(0, 7);
      case 'agent':
        return r.agentId;
      case 'business_unit':
        return r.businessUnitId;
      case 'stage':
        return r.stage ?? '';
    }
  };
  const keys = new Set<string>();
  input.rollups.forEach((r) => keys.add(keyOf(r)));
  if (groupBy === 'agent' || groupBy === 'business_unit') {
    input.agents.forEach((a) => keys.add(groupBy === 'agent' ? a.agentId : a.businessUnitId));
    input.benefits.forEach((b) => keys.add(groupBy === 'agent' ? b.agentId : b.businessUnitId));
  }
  if (groupBy === 'month') input.benefits.forEach((b) => keys.add(b.periodStart.slice(0, 7)));
  const series = [...keys].filter(Boolean).map((key) => {
    const sub: MetricInputs = {
      ...input,
      rollups: input.rollups.filter((r) => keyOf(r) === key),
      benefits: input.benefits.filter((b) =>
        groupBy === 'agent' ? b.agentId === key : groupBy === 'business_unit' ? b.businessUnitId === key : groupBy === 'month' ? b.periodStart.slice(0, 7) === key : groupBy === 'day' ? false : true,
      ),
      agents: input.agents.filter((a) => (groupBy === 'agent' ? a.agentId === key : groupBy === 'business_unit' ? a.businessUnitId === key : true)),
      budgets: input.budgets.filter((b) => (groupBy === 'agent' ? b.agentId === key : groupBy === 'stage' ? b.stage === key : true)),
      attributedOperatingCostMicroUsd: undefined,
    };
    return { key, values: metrics.map((m) => computeMetric(m, sub)) };
  });
  if (groupBy === 'day' || groupBy === 'month') return series.sort((a, b) => a.key.localeCompare(b.key));
  return series.sort((a, b) => (b.values[0]?.value ?? -1) - (a.values[0]?.value ?? -1)).slice(0, limit);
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
