// SPDX-License-Identifier: Apache-2.0
// Metric formulas and rollups. Ratios are always recomputed from summed
// numerators and denominators, never averaged. Unknown values are null (displayed N/A).
import { metricDefinition, type BenefitRecord, type MetricValue, type Stage } from '@acp/contracts';

/** Latency histogram bucket upper bounds in milliseconds (last bucket is +Inf). */
export const LATENCY_BUCKETS_MS = [100, 250, 500, 1000, 2000, 5000, 10000, 30000, 60000];

export interface DailyRollup {
  day: string; // YYYY-MM-DD (UTC)
  agentId: string;
  businessUnitId: string;
  stage: Stage;
  runs_started: number;
  runs_succeeded: number;
  runs_failed: number;
  runs_cancelled: number;
  runs_blocked: number;
  runs_with_intervention: number;
  functional_passed: number;
  functional_evaluated: number;
  business_success: number;
  business_verified: number;
  model_calls: number;
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  cache_write_tokens: number;
  model_cost_micro_usd: number;
  cost_incomplete_events: number;
  synthetic_calls: number;
  policy_blocks: number;
  block_reasons: Record<string, number>;
  approvals_requested: number;
  approvals_expired: number;
  gateway_failures: number;
  latency_buckets: number[];
  by_model: Record<string, { calls: number; tokens: number; cost_micro_usd: number }>;
  /** Number of imported daily summaries included (labelled history). */
  imported_days?: number;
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
    runs_blocked: 0,
    runs_with_intervention: 0,
    functional_passed: 0,
    functional_evaluated: 0,
    business_success: 0,
    business_verified: 0,
    model_calls: 0,
    input_tokens: 0,
    output_tokens: 0,
    cache_read_tokens: 0,
    cache_write_tokens: 0,
    model_cost_micro_usd: 0,
    cost_incomplete_events: 0,
    synthetic_calls: 0,
    policy_blocks: 0,
    block_reasons: {},
    approvals_requested: 0,
    approvals_expired: 0,
    gateway_failures: 0,
    latency_buckets: LATENCY_BUCKETS_MS.map(() => 0).concat([0]),
    by_model: {},
  };
}

export function latencyBucketIndex(ms: number): number {
  const i = LATENCY_BUCKETS_MS.findIndex((b) => ms <= b);
  return i < 0 ? LATENCY_BUCKETS_MS.length : i;
}

/** Approximate percentile from histogram: returns the bucket upper bound. */
export function percentileFromBuckets(buckets: number[], p: number): number | null {
  const total = buckets.reduce((a, b) => a + b, 0);
  if (total === 0) return null;
  const target = Math.ceil(total * p);
  let cum = 0;
  for (let i = 0; i < buckets.length; i++) {
    cum += buckets[i]!;
    if (cum >= target) return i < LATENCY_BUCKETS_MS.length ? LATENCY_BUCKETS_MS[i]! : LATENCY_BUCKETS_MS[LATENCY_BUCKETS_MS.length - 1]! * 2;
  }
  return null;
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
  hasActiveRelease: boolean;
  hasOwners: boolean;
  coverage: string;
}
export interface BudgetSnapshot {
  agentId: string;
  stage: Stage;
  limitMicroUsd: number;
  spentMicroUsd: number;
  reservedMicroUsd: number;
}

export interface MetricInputs {
  rollups: DailyRollup[];
  benefits: BenefitRecord[];
  agents: AgentSnapshot[];
  budgets: BudgetSnapshot[];
  pendingApprovals: Array<{ businessUnitId: string }>;
  /** Optional manually attributed recurring operating cost for the period (micro-USD). */
  attributedOperatingCostMicroUsd?: number;
}

type Sum = Omit<DailyRollup, 'day' | 'agentId' | 'businessUnitId' | 'stage' | 'block_reasons' | 'latency_buckets' | 'by_model'> & {
  latency_buckets: number[];
  block_reasons: Record<string, number>;
};

export function sumRollups(rollups: DailyRollup[]): Sum {
  const acc = emptyRollup('', '', '', 'production') as unknown as Sum & Record<string, unknown>;
  for (const r of rollups) {
    for (const [k, v] of Object.entries(r)) {
      if (typeof v === 'number') (acc as Record<string, number>)[k] = ((acc as Record<string, number>)[k] ?? 0) + v;
    }
    r.latency_buckets.forEach((v, i) => (acc.latency_buckets[i] = (acc.latency_buckets[i] ?? 0) + v));
    for (const [reason, n] of Object.entries(r.block_reasons)) acc.block_reasons[reason] = (acc.block_reasons[reason] ?? 0) + n;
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
  const costComplete = s.cost_incomplete_events === 0;
  const terminal = s.runs_succeeded + s.runs_failed;
  const active = input.agents.filter((a) => a.state !== 'retired');
  const validated = input.benefits.filter(monetaryValidated);
  const gross = validated.reduce((a, b) => a + validatedAmount(b), 0);
  const operatingCost = s.model_cost_micro_usd + (input.attributedOperatingCostMicroUsd ?? 0);
  switch (metric) {
    case 'registered_agents':
      return mv(metric, active.length);
    case 'draft_agents':
      return mv(metric, active.filter((a) => !a.hasActiveRelease).length);
    case 'active_production_agents':
      return mv(metric, active.filter((a) => a.state === 'production_active' && a.hasActiveRelease).length);
    case 'suspended_agents':
      return mv(metric, active.filter((a) => a.state === 'suspended').length);
    case 'agents_missing_owners':
      return mv(metric, active.filter((a) => !a.hasOwners).length);
    case 'run_count':
      return mv(metric, s.runs_started);
    case 'technical_success_rate':
      return mv(metric, percent(s.runs_succeeded, terminal), true, { note: `${s.runs_blocked} blocked and ${s.runs_cancelled} cancelled runs excluded` });
    case 'runs_failed':
      return mv(metric, s.runs_failed);
    case 'runs_blocked':
      return mv(metric, s.runs_blocked);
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
      return mv(metric, s.input_tokens + s.output_tokens + s.cache_read_tokens + s.cache_write_tokens);
    case 'model_cost_usd':
      return mv(metric, s.model_cost_micro_usd, costComplete, costComplete ? { note: 'estimate; not reconciled to AWS bill' } : { note: 'incomplete: some usage has unknown pricing' });
    case 'cost_per_run':
      return mv(metric, costComplete ? nullableRound(ratio(s.model_cost_micro_usd, s.runs_started)) : null, costComplete);
    case 'cost_per_success':
      return mv(metric, costComplete ? nullableRound(ratio(s.model_cost_micro_usd, s.business_success)) : null, costComplete);
    case 'budget_utilisation': {
      const limit = input.budgets.reduce((a, b) => a + b.limitMicroUsd, 0);
      const used = input.budgets.reduce((a, b) => a + b.spentMicroUsd + b.reservedMicroUsd, 0);
      return mv(metric, percent(used, limit));
    }
    case 'budget_reserved_usd':
      return mv(metric, input.budgets.reduce((a, b) => a + b.reservedMicroUsd, 0));
    case 'policy_blocks':
      return mv(metric, s.policy_blocks);
    case 'approvals_requested':
      return mv(metric, s.approvals_requested);
    case 'approvals_pending':
      return mv(metric, input.pendingApprovals.length);
    case 'approvals_expired':
      return mv(metric, s.approvals_expired);
    case 'latency_p95_ms':
      return mv(metric, percentileFromBuckets(s.latency_buckets, 0.95), true, { note: 'bucketed approximation' });
    case 'gateway_failures':
      return mv(metric, s.gateway_failures);
    case 'compliance_coverage':
      return mv(metric, percent(active.filter((a) => a.coverage === 'managed').length, active.length), true, {
        note: 'denominator is the registered estate, not all agents in the account',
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
      if (!validated.length || !costComplete) return mv(metric, null, costComplete, { note: 'requires validated benefit and complete cost' });
      return mv(metric, gross - operatingCost);
    case 'operating_roi':
      if (!validated.length || !costComplete || operatingCost <= 0) return mv(metric, null, costComplete, { note: 'N/A: insufficient validated benefit or cost data' });
      return mv(metric, Math.round(((gross - operatingCost) / operatingCost) * 10000) / 100, true, { provisional: new Set(input.rollups.map((r) => r.day)).size < 7 });
    default:
      return mv(metric, null, false, { note: 'unknown metric' });
  }
}

const nullableRound = (v: number | null): number | null => (v === null ? null : Math.round(v));

export type GroupBy = 'day' | 'month' | 'agent' | 'business_unit' | 'model' | 'stage' | 'reason';

export interface GroupedSeries {
  key: string;
  values: MetricValue[];
}

/** Groups inputs by a known dimension and computes each metric per group. */
export function computeGrouped(metrics: string[], groupBy: GroupBy, input: MetricInputs, limit = 50): GroupedSeries[] {
  if (groupBy === 'reason') {
    const s = sumRollups(input.rollups);
    return Object.entries(s.block_reasons)
      .sort((a, b) => b[1] - a[1])
      .slice(0, limit)
      .map(([reason, n]) => ({ key: reason, values: metrics.map((m) => mv(m, m === 'policy_blocks' ? n : null, m === 'policy_blocks')) }));
  }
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
      pendingApprovals: groupBy === 'business_unit' ? input.pendingApprovals.filter((p) => p.businessUnitId === key) : input.pendingApprovals,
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
