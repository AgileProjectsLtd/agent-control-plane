// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { METRIC_IDS, type BenefitRecord } from '@acp/contracts';
import {
  LATENCY_BUCKETS_MS,
  computeGrouped,
  computeMetric,
  csvCell,
  emptyRollup,
  formatUsd,
  latencyBucketIndex,
  percent,
  percentileFromBuckets,
  ratio,
  sumRollups,
  toCsv,
  tokenCostMicroUsd,
  type AgentSnapshot,
  type DailyRollup,
  type MetricInputs,
} from '../src/index';

const roll = (day: string, agentId: string, patch: Partial<DailyRollup> = {}, bu = 'finance', stage: DailyRollup['stage'] = 'production'): DailyRollup => ({
  ...emptyRollup(day, agentId, bu, stage),
  ...patch,
});
const benefit = (p: Partial<BenefitRecord>): BenefitRecord => ({
  benefitId: 'b1',
  agentId: 'a',
  businessUnitId: 'finance',
  version: 1,
  type: 'realised_cost_saving',
  periodStart: '2026-11-01',
  periodEnd: '2026-11-30',
  quantity: 1,
  unit: 'usd',
  unitValueMicroUsd: 1,
  amountMicroUsd: 10_000_000,
  monetary: true,
  evidence: 'e',
  assumptions: 'a',
  attributionRef: 'ref',
  state: 'claimed',
  createdBy: 'u',
  createdAt: '2026-11-30T00:00:00Z',
  ...p,
});
const approve = { by: 'cfo', at: '2026-12-01T00:00:00Z', decision: 'approve' as const };
const agent = (agentId: string, p: Partial<AgentSnapshot> = {}): AgentSnapshot => ({
  agentId,
  businessUnitId: 'finance',
  state: 'production_active',
  hasActiveRelease: true,
  hasOwners: true,
  coverage: 'managed',
  ...p,
});
const base = (p: Partial<MetricInputs> = {}): MetricInputs => ({ rollups: [], benefits: [], agents: [], budgets: [], pendingApprovals: [], ...p });
const value = (metric: string, input: MetricInputs) => computeMetric(metric, input).value;

describe('helpers', () => {
  it('ratio and percent return null for zero or negative denominators', () => {
    expect(ratio(1, 0)).toBeNull();
    expect(ratio(1, -1)).toBeNull();
    expect(ratio(3, 4)).toBe(0.75);
    expect(percent(0, 0)).toBeNull();
    expect(percent(1, 3)).toBe(33.33);
    expect(percent(2, 3)).toBe(66.67);
  });

  it('maps latencies to histogram buckets including the overflow bucket', () => {
    expect(latencyBucketIndex(0)).toBe(0);
    expect(latencyBucketIndex(100)).toBe(0);
    expect(latencyBucketIndex(101)).toBe(1);
    expect(latencyBucketIndex(60_000)).toBe(LATENCY_BUCKETS_MS.length - 1);
    expect(latencyBucketIndex(60_001)).toBe(LATENCY_BUCKETS_MS.length);
  });

  it('reports the overflow bucket as twice the largest bound and null for empty histograms', () => {
    const b = emptyRollup('d', 'a', 'u', 'production').latency_buckets;
    expect(b).toHaveLength(LATENCY_BUCKETS_MS.length + 1);
    expect(percentileFromBuckets(b, 0.95)).toBeNull();
    b[b.length - 1] = 1;
    expect(percentileFromBuckets(b, 0.5)).toBe(120_000);
    expect(percentileFromBuckets([0, 3, 1], 0.5)).toBe(250);
  });

  it('returns null when the target exceeds the histogram (p > 1)', () => {
    expect(percentileFromBuckets([1, 1], 2)).toBeNull();
  });

  it('rejects invalid token and rate inputs', () => {
    expect(() => tokenCostMicroUsd(-1, 1)).toThrow('tokens must be a non-negative integer');
    expect(() => tokenCostMicroUsd(1.5, 1)).toThrow('tokens must be a non-negative integer');
    expect(() => tokenCostMicroUsd(1, -1)).toThrow('rate must be a non-negative integer');
    expect(() => tokenCostMicroUsd(1, Number.NaN)).toThrow('rate must be a non-negative integer');
    expect(tokenCostMicroUsd(0, 5)).toBe(0);
    expect(tokenCostMicroUsd(1_000_000, 3)).toBe(3);
    expect(tokenCostMicroUsd(1, 1)).toBe(1);
    expect(tokenCostMicroUsd(Number.MAX_SAFE_INTEGER, 1_000_000)).toBe(Number.MAX_SAFE_INTEGER);
  });

  it('formats negative, large, precise and NaN amounts', () => {
    expect(formatUsd(-2_500_000)).toBe('-$2.50');
    expect(formatUsd(1_234_567_890_000)).toBe('$1,234,567.89');
    expect(formatUsd(2_500_000, { precise: true })).toBe('$2.5000');
    expect(formatUsd(500)).toBe('$0.0005');
    expect(formatUsd(Number.NaN)).toBe('N/A');
    expect(formatUsd(undefined as never)).toBe('N/A');
  });

  it('sums numeric rollup fields, histograms and block reasons', () => {
    const a = roll('2026-11-01', 'a', { runs_started: 2, block_reasons: { x: 1 }, latency_buckets: [1, 0, 0, 0, 0, 0, 0, 0, 0, 0] });
    const b = roll('2026-11-02', 'b', { runs_started: 3, block_reasons: { x: 2, y: 1 }, latency_buckets: [0, 2, 0, 0, 0, 0, 0, 0, 0, 1] });
    const s = sumRollups([a, b]);
    expect(s.runs_started).toBe(5);
    expect(s.block_reasons).toEqual({ x: 3, y: 1 });
    expect(s.latency_buckets).toEqual([1, 2, 0, 0, 0, 0, 0, 0, 0, 1]);
    expect(sumRollups([]).runs_started).toBe(0);
  });

  it('escapes CSV cells and joins rows with CRLF', () => {
    expect(csvCell(null)).toBe('');
    expect(csvCell(undefined)).toBe('');
    expect(csvCell(-5)).toBe('-5');
    expect(csvCell(true)).toBe('true');
    expect(csvCell('-1+1')).toBe("'-1+1");
    expect(csvCell('@SUM(A1)')).toBe("'@SUM(A1)");
    expect(csvCell('\tx')).toBe("'\tx");
    expect(csvCell('a\nb')).toBe('"a\nb"');
    expect(csvCell('say "hi", ok')).toBe('"say ""hi"", ok"');
    expect(toCsv([['a', 1], [null, '=x']])).toBe("a,1\r\n,'=x\r\n");
    expect(toCsv([])).toBe('\r\n');
  });
});

describe('computeMetric: estate metrics', () => {
  const agents = [
    agent('a'),
    agent('b', { hasActiveRelease: false, state: 'draft', hasOwners: false, coverage: 'observed' }),
    agent('c', { state: 'suspended' }),
    agent('d', { state: 'retired', hasOwners: false }),
    agent('e', { state: 'production_active', hasActiveRelease: false }),
  ];
  it('excludes retired agents from every estate count', () => {
    const input = base({ agents });
    expect(value('registered_agents', input)).toBe(4);
    expect(value('draft_agents', input)).toBe(2);
    expect(value('active_production_agents', input)).toBe(1);
    expect(value('suspended_agents', input)).toBe(1);
    expect(value('agents_missing_owners', input)).toBe(1);
    expect(value('compliance_coverage', input)).toBe(75);
    expect(value('compliance_coverage', base())).toBeNull();
  });
});

describe('computeMetric: run and usage counters', () => {
  const input = base({
    rollups: [
      roll('2026-11-01', 'a', {
        runs_started: 10,
        runs_succeeded: 6,
        runs_failed: 2,
        runs_blocked: 1,
        runs_cancelled: 1,
        runs_with_intervention: 3,
        functional_passed: 4,
        functional_evaluated: 5,
        business_success: 2,
        business_verified: 4,
        model_calls: 7,
        input_tokens: 100,
        output_tokens: 50,
        cache_read_tokens: 10,
        cache_write_tokens: 5,
        policy_blocks: 2,
        approvals_requested: 3,
        approvals_expired: 1,
        gateway_failures: 4,
        model_cost_micro_usd: 1001,
      }),
    ],
    pendingApprovals: [{ businessUnitId: 'finance' }, { businessUnitId: 'ops' }],
  });

  it.each([
    ['run_count', 10],
    ['runs_failed', 2],
    ['runs_blocked', 1],
    ['runs_cancelled', 1],
    ['technical_success_rate', 75],
    ['functional_success_rate', 80],
    ['business_success_rate', 50],
    ['business_outcome_coverage', 40],
    ['human_intervention_rate', 30],
    ['model_calls', 7],
    ['input_tokens', 100],
    ['output_tokens', 50],
    ['total_tokens', 165],
    ['policy_blocks', 2],
    ['approvals_requested', 3],
    ['approvals_pending', 2],
    ['approvals_expired', 1],
    ['gateway_failures', 4],
    ['cost_per_run', 100],
    ['cost_per_success', 501],
  ])('%s = %s', (metric, expected) => {
    expect(value(metric, input)).toBe(expected);
  });

  it('annotates technical and business success rates', () => {
    expect(computeMetric('technical_success_rate', input).note).toBe('1 blocked and 1 cancelled runs excluded');
    expect(computeMetric('business_success_rate', input).note).toBe('outcome coverage 40% of runs');
    expect(computeMetric('business_success_rate', base()).note).toBe('outcome coverage N/A% of runs');
  });

  it('returns null cost ratios for zero denominators and incomplete cost', () => {
    expect(value('cost_per_run', base())).toBeNull();
    expect(value('cost_per_success', base({ rollups: [roll('d', 'a', { runs_started: 1, model_cost_micro_usd: 5 })] }))).toBeNull();
    const incomplete = base({ rollups: [roll('d', 'a', { runs_started: 1, business_success: 1, model_cost_micro_usd: 5, cost_incomplete_events: 1 })] });
    expect(computeMetric('cost_per_run', incomplete)).toMatchObject({ value: null, complete: false });
    expect(computeMetric('cost_per_success', incomplete)).toMatchObject({ value: null, complete: false });
    expect(computeMetric('model_cost_usd', incomplete)).toMatchObject({ value: 5, complete: false, note: 'incomplete: some usage has unknown pricing' });
    expect(computeMetric('model_cost_usd', input)).toMatchObject({ value: 1001, complete: true, note: 'estimate; not reconciled to AWS bill' });
  });

  it('computes p95 latency from the summed histogram', () => {
    const lat = base({ rollups: [roll('d', 'a', { latency_buckets: [0, 0, 0, 95, 5, 0, 0, 0, 0, 0] })] });
    expect(computeMetric('latency_p95_ms', lat)).toMatchObject({ value: 1000, note: 'bucketed approximation' });
    expect(value('latency_p95_ms', base())).toBeNull();
  });

  it('returns an incomplete null for unknown metrics', () => {
    expect(computeMetric('nope', input)).toEqual({ metric: 'nope', value: null, unit: 'count', complete: false, note: 'unknown metric' });
  });

  it('computes every defined metric without throwing on empty input', () => {
    for (const id of METRIC_IDS) {
      const v = computeMetric(id, base());
      expect(v.metric).toBe(id);
      expect(v.note).not.toBe('unknown metric');
    }
  });
});

describe('computeMetric: budgets', () => {
  it('includes reservations in utilisation and is null without limits', () => {
    const budgets = [
      { agentId: 'a', stage: 'production' as const, limitMicroUsd: 1000, spentMicroUsd: 200, reservedMicroUsd: 50 },
      { agentId: 'b', stage: 'sandbox' as const, limitMicroUsd: 1000, spentMicroUsd: 0, reservedMicroUsd: 250 },
    ];
    expect(value('budget_utilisation', base({ budgets }))).toBe(25);
    expect(value('budget_reserved_usd', base({ budgets }))).toBe(300);
    expect(value('budget_utilisation', base())).toBeNull();
    expect(value('budget_utilisation', base({ budgets: [{ ...budgets[0]!, limitMicroUsd: 0 }] }))).toBeNull();
  });
});

describe('computeMetric: benefits', () => {
  it('sums claimed monetary benefits only', () => {
    const benefits = [benefit({}), benefit({ monetary: false }), benefit({ amountMicroUsd: null }), benefit({ state: 'validated', validation: approve })];
    expect(value('claimed_benefit_usd', base({ benefits }))).toBe(10_000_000);
  });

  it('uses the converted amount when validating and ignores rejected validations', () => {
    const benefits = [
      benefit({ state: 'validated', validation: { ...approve, convertedAmountMicroUsd: 4_000_000 } }),
      benefit({ state: 'realised', validation: approve }),
      benefit({ state: 'validated', validation: { ...approve, decision: 'reject' } }),
      benefit({ state: 'validated' }),
      benefit({ state: 'validated', amountMicroUsd: null, validation: approve }),
    ];
    expect(value('verified_gross_benefit_usd', base({ benefits }))).toBe(14_000_000);
    expect(value('realised_benefit_usd', base({ benefits }))).toBe(10_000_000);
  });

  it('reports N/A with notes when nothing is validated or realised', () => {
    expect(computeMetric('verified_gross_benefit_usd', base())).toMatchObject({ value: null, note: 'no validated monetary benefit' });
    expect(computeMetric('realised_benefit_usd', base({ benefits: [benefit({ state: 'validated', validation: approve })] }))).toMatchObject({
      value: null,
      note: 'no benefit confirmed as realised',
    });
  });

  it('sums capacity hours for validated and realised capacity benefits only', () => {
    const benefits = [
      benefit({ type: 'capacity_released', monetary: false, quantity: 3, state: 'validated' }),
      benefit({ type: 'capacity_released', monetary: false, quantity: 4, state: 'realised' }),
      benefit({ type: 'capacity_released', monetary: false, quantity: 100, state: 'claimed' }),
      benefit({ type: 'quality', quantity: 9, state: 'validated' }),
    ];
    expect(value('capacity_released_hours', base({ benefits }))).toBe(7);
  });

  it('computes net benefit including attributed operating cost', () => {
    const input = base({
      rollups: [roll('d', 'a', { model_cost_micro_usd: 1_000_000 })],
      benefits: [benefit({ state: 'validated', validation: approve })],
      attributedOperatingCostMicroUsd: 2_000_000,
    });
    expect(value('net_operating_benefit_usd', input)).toBe(7_000_000);
    expect(computeMetric('operating_roi', input)).toMatchObject({ value: 233.33, complete: true, provisional: true });
  });

  it('withholds net benefit and ROI when cost is incomplete or there is no validated benefit', () => {
    const incomplete = base({ rollups: [roll('d', 'a', { model_cost_micro_usd: 1, cost_incomplete_events: 1 })], benefits: [benefit({ state: 'validated', validation: approve })] });
    expect(computeMetric('net_operating_benefit_usd', incomplete)).toMatchObject({ value: null, complete: false, note: 'requires validated benefit and complete cost' });
    expect(computeMetric('operating_roi', incomplete)).toMatchObject({ value: null, complete: false });
    expect(computeMetric('net_operating_benefit_usd', base())).toMatchObject({ value: null, complete: true });
  });

  it('withholds ROI when there is no operating cost (division by zero)', () => {
    const input = base({ benefits: [benefit({ state: 'validated', validation: approve })] });
    expect(computeMetric('operating_roi', input)).toMatchObject({ value: null, complete: true, note: 'N/A: insufficient validated benefit or cost data' });
    expect(value('net_operating_benefit_usd', input)).toBe(10_000_000);
  });

  it('marks ROI as final with at least seven rollups', () => {
    const rollups = Array.from({ length: 7 }, (_, i) => roll(`2026-11-0${i + 1}`, 'a', { model_cost_micro_usd: 1_000_000 }));
    const input = base({ rollups, benefits: [benefit({ state: 'validated', amountMicroUsd: 14_000_000, validation: approve })] });
    expect(computeMetric('operating_roi', input)).toMatchObject({ value: 100, provisional: false });
  });

  it('counts distinct days, not rollup rows, when deciding whether ROI is provisional', () => {
    const rollups = Array.from({ length: 7 }, (_, i) => roll('2026-11-01', `agent-${i}`, { model_cost_micro_usd: 1_000_000 }));
    const input = base({ rollups, benefits: [benefit({ state: 'validated', amountMicroUsd: 14_000_000, validation: approve })] });
    expect(computeMetric('operating_roi', input)).toMatchObject({ value: 100, provisional: true });
  });
});

describe('computeGrouped', () => {
  const rollups = [
    roll('2026-10-31', 'a', { runs_started: 1, model_cost_micro_usd: 10, by_model: { m1: { calls: 1, tokens: 10, cost_micro_usd: 10 } } }),
    roll('2026-11-01', 'a', { runs_started: 2, model_cost_micro_usd: 30, by_model: { m1: { calls: 2, tokens: 20, cost_micro_usd: 20 }, m2: { calls: 5, tokens: 5, cost_micro_usd: 10 } } }),
    roll('2026-11-01', 'b', { runs_started: 4, model_cost_micro_usd: 5, by_model: { m3: { calls: 9, tokens: 1, cost_micro_usd: 10 } } }, 'ops', 'sandbox'),
  ];

  it('groups by model, ordering by cost then calls', () => {
    const g = computeGrouped(['model_calls', 'model_cost_usd', 'total_tokens', 'run_count'], 'model', base({ rollups }));
    expect(g.map((x) => x.key)).toEqual(['m1', 'm3', 'm2']);
    expect(g[0]!.values.map((v) => v.value)).toEqual([3, 30, 30, null]);
    expect(g[0]!.values[3]!.complete).toBe(false);
    expect(computeGrouped(['model_calls'], 'model', base({ rollups }), 1)).toHaveLength(1);
  });

  it('groups by month including benefit periods, sorted ascending', () => {
    const benefits = [benefit({ periodStart: '2026-09-01', state: 'validated', validation: approve })];
    const g = computeGrouped(['run_count', 'verified_gross_benefit_usd'], 'month', base({ rollups, benefits }));
    expect(g.map((x) => x.key)).toEqual(['2026-09', '2026-10', '2026-11']);
    expect(g.map((x) => x.values[0]!.value)).toEqual([0, 1, 6]);
    expect(g[0]!.values[1]!.value).toBe(10_000_000);
    expect(g[2]!.values[1]!.value).toBeNull();
  });

  it('groups by day without attributing benefits to days', () => {
    const benefits = [benefit({ state: 'validated', validation: approve })];
    const g = computeGrouped(['run_count', 'verified_gross_benefit_usd'], 'day', base({ rollups, benefits }));
    expect(g.map((x) => [x.key, x.values[0]!.value, x.values[1]!.value])).toEqual([
      ['2026-10-31', 1, null],
      ['2026-11-01', 6, null],
    ]);
  });

  it('groups by business unit including agents, benefits and pending approvals', () => {
    const input = base({
      rollups,
      agents: [agent('a'), agent('z', { businessUnitId: 'legal' })],
      benefits: [benefit({ businessUnitId: 'ops' })],
      pendingApprovals: [{ businessUnitId: 'ops' }, { businessUnitId: 'ops' }, { businessUnitId: 'finance' }],
    });
    const g = computeGrouped(['approvals_pending', 'registered_agents', 'claimed_benefit_usd'], 'business_unit', input);
    expect(g.map((x) => [x.key, ...x.values.map((v) => v.value)])).toEqual([
      ['ops', 2, 0, 10_000_000],
      ['finance', 1, 1, 0],
      ['legal', 0, 1, 0],
    ]);
  });

  it('groups by stage with budgets filtered per stage', () => {
    const budgets = [
      { agentId: 'a', stage: 'production' as const, limitMicroUsd: 100, spentMicroUsd: 50, reservedMicroUsd: 0 },
      { agentId: 'b', stage: 'sandbox' as const, limitMicroUsd: 100, spentMicroUsd: 10, reservedMicroUsd: 0 },
    ];
    const g = computeGrouped(['budget_utilisation', 'run_count'], 'stage', base({ rollups, budgets }));
    expect(g.map((x) => [x.key, x.values[0]!.value, x.values[1]!.value])).toEqual([
      ['production', 50, 3],
      ['sandbox', 10, 4],
    ]);
  });

  it('groups by agent with budgets and limits the number of groups', () => {
    const budgets = [{ agentId: 'b', stage: 'production' as const, limitMicroUsd: 10, spentMicroUsd: 1, reservedMicroUsd: 0 }];
    const g = computeGrouped(['run_count', 'budget_utilisation'], 'agent', base({ rollups, budgets, agents: [agent('c')] }));
    expect(g.map((x) => [x.key, x.values[0]!.value, x.values[1]!.value])).toEqual([
      ['b', 4, 10],
      ['a', 3, null],
      ['c', 0, null],
    ]);
    expect(computeGrouped(['run_count'], 'agent', base({ rollups }), 1).map((x) => x.key)).toEqual(['b']);
  });

  it('orders groups with null leading metrics last and handles empty metric lists', () => {
    const g = computeGrouped(['cost_per_run'], 'agent', base({ rollups, agents: [agent('idle')] }));
    expect(g.at(-1)).toMatchObject({ key: 'idle', values: [{ value: null }] });
    expect(computeGrouped([], 'agent', base({ rollups })).map((x) => x.values)).toEqual([[], []]);
  });

  it('limits reason groups and reports non-block metrics as N/A', () => {
    const r1 = roll('d', 'a', { block_reasons: { a: 1, b: 5, c: 3 } });
    const g = computeGrouped(['policy_blocks', 'run_count'], 'reason', base({ rollups: [r1] }), 2);
    expect(g.map((x) => x.key)).toEqual(['b', 'c']);
    expect(g[0]!.values).toEqual([
      expect.objectContaining({ metric: 'policy_blocks', value: 5, complete: true }),
      expect.objectContaining({ metric: 'run_count', value: null, complete: false }),
    ]);
  });
});
