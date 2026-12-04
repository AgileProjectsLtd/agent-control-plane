// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { METRIC_IDS, type BenefitRecord } from '@acp/contracts';
import { computeGrouped, computeMetric, csvCell, emptyRollup, formatUsd, percent, ratio, sumRollups, toCsv, tokenCostMicroUsd, type AgentSnapshot, type DailyRollup, type MetricInputs } from '../src/index';

const roll = (day: string, agentId: string, patch: Partial<DailyRollup> = {}, bu = 'finance', stage: DailyRollup['stage'] = 'production'): DailyRollup => ({ ...emptyRollup(day, agentId, bu, stage), ...patch });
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
const agent = (agentId: string, p: Partial<AgentSnapshot> = {}): AgentSnapshot => ({ agentId, businessUnitId: 'finance', state: 'active', hasOwners: true, coverage: 'declared', ...p });
const base = (p: Partial<MetricInputs> = {}): MetricInputs => ({ rollups: [], benefits: [], agents: [], budgets: [], ...p });
const value = (metric: string, input: MetricInputs) => computeMetric(metric, input).value;

describe('money and helpers', () => {
  it('computes token cost in integer micro-USD, rounding up', () => {
    expect(tokenCostMicroUsd(1_000_000, 3_000_000)).toBe(3_000_000);
    expect(tokenCostMicroUsd(1, 3_000_000)).toBe(3);
    expect(tokenCostMicroUsd(1, 1)).toBe(1);
    expect(tokenCostMicroUsd(0, 15_000_000)).toBe(0);
    expect(tokenCostMicroUsd(9_000_000_000, 15_000_000)).toBe(135_000_000_000);
  });

  it('rejects invalid token and rate inputs', () => {
    expect(() => tokenCostMicroUsd(1.5, 1)).toThrow('tokens must be a non-negative integer');
    expect(() => tokenCostMicroUsd(-1, 1)).toThrow('tokens must be a non-negative integer');
    expect(() => tokenCostMicroUsd(1, -1)).toThrow('rate must be a non-negative integer');
    expect(() => tokenCostMicroUsd(1, 0.5)).toThrow('rate must be a non-negative integer');
  });

  it('formats amounts, with N/A for unknown', () => {
    expect(formatUsd(null)).toBe('N/A');
    expect(formatUsd(Number.NaN)).toBe('N/A');
    expect(formatUsd(12_340_000)).toBe('$12.34');
    expect(formatUsd(1_234)).toBe('$0.0012');
    expect(formatUsd(-2_500_000)).toBe('-$2.50');
    expect(formatUsd(1_234_567_890_000)).toBe('$1,234,567.89');
    expect(formatUsd(12_340_000, { precise: true })).toBe('$12.3400');
  });

  it('ratio and percent return null for zero or negative denominators', () => {
    expect(ratio(1, 0)).toBeNull();
    expect(ratio(1, -1)).toBeNull();
    expect(ratio(1, 4)).toBe(0.25);
    expect(percent(1, 0)).toBeNull();
    expect(percent(1, 3)).toBe(33.33);
  });

  it('sums numeric rollup fields only', () => {
    const s = sumRollups([roll('2026-12-01', 'a', { runs_started: 2, model_cost_micro_usd: 5, by_model: { m: { calls: 1, tokens: 2, cost_micro_usd: 3 } } }), roll('2026-12-02', 'b', { runs_started: 3, model_cost_micro_usd: 7 })]);
    expect(s.runs_started).toBe(5);
    expect(s.model_cost_micro_usd).toBe(12);
    expect((s as unknown as { by_model: unknown }).by_model).toEqual({});
  });

  it('escapes CSV cells, neutralises spreadsheet formulas and joins rows with CRLF', () => {
    expect(csvCell('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`);
    expect(csvCell('@SUM(A1)')).toBe("'@SUM(A1)");
    expect(csvCell('+1')).toBe("'+1");
    expect(csvCell(-5)).toBe('-5');
    expect(csvCell(true)).toBe('true');
    expect(csvCell(null)).toBe('');
    expect(csvCell(undefined)).toBe('');
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell('line\nbreak')).toBe('"line\nbreak"');
    expect(toCsv([['a', 1], ['b,c', null]])).toBe('a,1\r\n"b,c",\r\n');
  });
});

describe('computeMetric: register counts', () => {
  const agents = [agent('a'), agent('b', { state: 'draft' }), agent('c', { state: 'suspended', hasOwners: false }), agent('d', { state: 'retired', hasOwners: false })];

  it('counts entries by state and excludes retired entries from every count', () => {
    const input = base({ agents });
    expect(value('registered_agents', input)).toBe(3);
    expect(value('draft_agents', input)).toBe(1);
    expect(value('active_production_agents', input)).toBe(1);
    expect(value('suspended_agents', input)).toBe(1);
    expect(value('agents_missing_owners', input)).toBe(1);
  });

  it('reports coverage as the share of entries that are not merely declared', () => {
    expect(value('compliance_coverage', base({ agents }))).toBe(0);
    expect(value('compliance_coverage', base({ agents: [agent('a', { coverage: 'connected' }), agent('b'), agent('c', { coverage: 'enforced' }), agent('d')] }))).toBe(50);
    expect(value('compliance_coverage', base())).toBeNull();
    expect(computeMetric('compliance_coverage', base()).note).toMatch(/registered here/);
  });
});

describe('computeMetric: activity', () => {
  const rollups = [
    roll('2026-12-01', 'a', { runs_started: 10, runs_succeeded: 6, runs_failed: 2, runs_cancelled: 2, runs_with_intervention: 3, functional_evaluated: 6, functional_passed: 3, business_verified: 5, business_success: 2, model_calls: 20, input_tokens: 1000, output_tokens: 500, model_cost_micro_usd: 4_000_000 }),
    roll('2026-12-02', 'b', { runs_started: 90, runs_succeeded: 3, runs_failed: 87 }),
  ];
  const input = base({ rollups });

  it('sums counters', () => {
    expect(value('run_count', input)).toBe(100);
    expect(value('runs_failed', input)).toBe(89);
    expect(value('runs_cancelled', input)).toBe(2);
    expect(value('model_calls', input)).toBe(20);
    expect(value('input_tokens', input)).toBe(1000);
    expect(value('output_tokens', input)).toBe(500);
    expect(value('total_tokens', input)).toBe(1500);
    expect(value('model_cost_usd', input)).toBe(4_000_000);
    expect(computeMetric('model_cost_usd', input).note).toMatch(/not reconciled/);
  });

  it('recomputes ratios from summed numerators and denominators, never averaging percentages', () => {
    // 9 succeeded of 98 finished; cancelled runs are excluded from the denominator.
    expect(value('technical_success_rate', input)).toBe(9.18);
    expect(computeMetric('technical_success_rate', input).note).toBe('2 cancelled runs excluded');
    expect(value('functional_success_rate', input)).toBe(50);
    expect(value('business_success_rate', input)).toBe(40);
    expect(computeMetric('business_success_rate', input).note).toBe('outcome coverage 5% of runs');
    expect(value('business_outcome_coverage', input)).toBe(5);
    expect(value('human_intervention_rate', input)).toBe(3);
    expect(value('cost_per_run', input)).toBe(40_000);
    expect(value('cost_per_success', input)).toBe(2_000_000);
  });

  it('returns N/A rather than zero for empty denominators', () => {
    for (const m of ['technical_success_rate', 'functional_success_rate', 'business_success_rate', 'business_outcome_coverage', 'human_intervention_rate', 'cost_per_run', 'cost_per_success']) {
      expect(value(m, base()), m).toBeNull();
    }
    expect(computeMetric('business_success_rate', base()).note).toBe('outcome coverage N/A% of runs');
  });

  it('returns an incomplete null for unknown metrics and computes every defined metric on empty input', () => {
    expect(computeMetric('approvals_pending', base())).toEqual({ metric: 'approvals_pending', value: null, unit: 'count', complete: false, note: 'unknown metric' });
    for (const id of METRIC_IDS) {
      const m = computeMetric(id, base());
      expect(m.metric).toBe(id);
      expect(m.complete, id).toBe(true);
    }
  });
});

describe('computeMetric: budgets', () => {
  it('compares recorded spend with the limit and is null without limits', () => {
    expect(value('budget_utilisation', base())).toBeNull();
    const budgets = [
      { agentId: 'a', stage: 'production' as const, limitMicroUsd: 10_000_000, spentMicroUsd: 2_500_000 },
      { agentId: 'b', stage: 'production' as const, limitMicroUsd: 10_000_000, spentMicroUsd: 7_500_000 },
    ];
    expect(value('budget_utilisation', base({ budgets }))).toBe(50);
    expect(value('budget_utilisation', base({ budgets: [{ agentId: 'a', stage: 'production', limitMicroUsd: 0, spentMicroUsd: 5 }] }))).toBeNull();
  });
});

describe('computeMetric: benefits', () => {
  it('sums claimed monetary benefits only', () => {
    const input = base({ benefits: [benefit({}), benefit({ benefitId: 'b2', monetary: false, amountMicroUsd: null }), benefit({ benefitId: 'b3', state: 'validated', validation: approve })] });
    expect(value('claimed_benefit_usd', input)).toBe(10_000_000);
  });

  it('uses the converted amount when validating and ignores rejected validations', () => {
    const input = base({
      benefits: [
        benefit({ state: 'validated', validation: { ...approve, convertedAmountMicroUsd: 4_000_000 } }),
        benefit({ benefitId: 'b2', state: 'validated', validation: { ...approve, decision: 'reject' } }),
        benefit({ benefitId: 'b3', state: 'realised', validation: approve }),
      ],
    });
    expect(value('verified_gross_benefit_usd', input)).toBe(14_000_000);
    expect(value('realised_benefit_usd', input)).toBe(10_000_000);
  });

  it('reports N/A with notes when nothing is validated or realised', () => {
    const input = base({ benefits: [benefit({})] });
    expect(computeMetric('verified_gross_benefit_usd', input)).toMatchObject({ value: null, note: 'no validated monetary benefit' });
    expect(computeMetric('realised_benefit_usd', input)).toMatchObject({ value: null, note: 'no benefit confirmed as realised' });
    expect(computeMetric('net_operating_benefit_usd', input)).toMatchObject({ value: null, note: 'requires validated benefit' });
    expect(computeMetric('operating_roi', input).value).toBeNull();
  });

  it('does not count capacity hours as cash unless converted', () => {
    const cap = { type: 'capacity_released' as const, monetary: false, unit: 'hours', amountMicroUsd: null };
    const input = base({ benefits: [benefit({ ...cap, quantity: 12, state: 'validated', validation: approve }), benefit({ ...cap, benefitId: 'b2', quantity: 5, state: 'realised', validation: approve }), benefit({ ...cap, benefitId: 'b3', quantity: 99 })] });
    expect(value('verified_gross_benefit_usd', input)).toBeNull();
    expect(value('capacity_released_hours', input)).toBe(17);
  });

  it('computes net benefit and ROI including attributed operating cost', () => {
    const v = benefit({ state: 'validated', amountMicroUsd: 50_000_000, validation: approve });
    const input = base({ rollups: [roll('2026-11-02', 'a', { model_cost_micro_usd: 6_000_000 })], benefits: [v], attributedOperatingCostMicroUsd: 4_000_000 });
    expect(value('net_operating_benefit_usd', input)).toBe(40_000_000);
    expect(computeMetric('operating_roi', input)).toMatchObject({ value: 400, provisional: true });
  });

  it('withholds ROI when there is no operating cost', () => {
    const input = base({ benefits: [benefit({ state: 'validated', validation: approve })] });
    expect(value('net_operating_benefit_usd', input)).toBe(10_000_000);
    expect(computeMetric('operating_roi', input)).toMatchObject({ value: null, note: 'N/A: insufficient validated benefit or cost data' });
  });

  it('counts distinct days, not rollup rows, when deciding whether ROI is provisional', () => {
    const v = benefit({ state: 'validated', validation: approve });
    const sameDay = Array.from({ length: 8 }, (_, i) => roll('2026-11-01', `a${i}`, { model_cost_micro_usd: 1 }));
    expect(computeMetric('operating_roi', base({ rollups: sameDay, benefits: [v] })).provisional).toBe(true);
    const week = Array.from({ length: 7 }, (_, i) => roll(`2026-11-0${i + 1}`, 'a', { model_cost_micro_usd: 1 }));
    expect(computeMetric('operating_roi', base({ rollups: week, benefits: [v] })).provisional).toBe(false);
  });
});

describe('computeGrouped', () => {
  const pairs = (metrics: string[], by: Parameters<typeof computeGrouped>[1], input: MetricInputs, limit?: number) => computeGrouped(metrics, by, input, limit).map((s) => [s.key, ...s.values.map((v) => v.value)]);

  it('groups by day and month in ascending order, attributing benefits to months only', () => {
    const input = base({
      rollups: [roll('2026-11-30', 'a', { runs_started: 2 }), roll('2026-12-01', 'a', { runs_started: 3 }), roll('2026-12-01', 'b', { runs_started: 7 })],
      benefits: [benefit({ state: 'validated', validation: approve, periodStart: '2026-10-01' })],
    });
    expect(pairs(['run_count'], 'day', input)).toEqual([['2026-11-30', 2], ['2026-12-01', 10]]);
    expect(pairs(['verified_gross_benefit_usd'], 'day', input)).toEqual([['2026-11-30', null], ['2026-12-01', null]]);
    expect(pairs(['run_count', 'verified_gross_benefit_usd'], 'month', input)).toEqual([['2026-10', 0, 10_000_000], ['2026-11', 2, null], ['2026-12', 10, null]]);
  });

  it('groups by agent with budgets, largest first, and limits the number of groups', () => {
    const input = base({
      rollups: [roll('2026-12-01', 'a', { runs_started: 5 }), roll('2026-12-01', 'b', { runs_started: 7 })],
      agents: [agent('c')],
      budgets: [{ agentId: 'a', stage: 'production', limitMicroUsd: 100, spentMicroUsd: 25 }],
    });
    expect(pairs(['run_count', 'budget_utilisation'], 'agent', input)).toEqual([['b', 7, null], ['a', 5, 25], ['c', 0, null]]);
    expect(pairs(['run_count'], 'agent', input, 1)).toEqual([['b', 7]]);
  });

  it('groups by business unit including entries and benefits with no activity', () => {
    const input = base({
      rollups: [roll('2026-12-01', 'a', { runs_started: 5 }, 'finance'), roll('2026-12-01', 'b', { runs_started: 1 }, 'sales')],
      agents: [agent('a'), agent('b', { businessUnitId: 'sales' }), agent('c', { businessUnitId: 'people', state: 'draft' })],
      benefits: [benefit({ businessUnitId: 'risk' })],
    });
    expect(pairs(['registered_agents', 'run_count', 'claimed_benefit_usd'], 'business_unit', input).sort()).toEqual([['finance', 1, 5, 0], ['people', 1, 0, 0], ['risk', 0, 0, 10_000_000], ['sales', 1, 1, 0]]);
  });

  it('groups by stage with budgets filtered per stage', () => {
    const input = base({
      rollups: [roll('2026-12-01', 'a', { runs_started: 5 }), roll('2026-12-01', 'a', { runs_started: 1 }, 'finance', 'sandbox')],
      budgets: [
        { agentId: 'a', stage: 'production', limitMicroUsd: 100, spentMicroUsd: 50 },
        { agentId: 'a', stage: 'sandbox', limitMicroUsd: 100, spentMicroUsd: 10 },
      ],
    });
    expect(pairs(['run_count', 'budget_utilisation'], 'stage', input)).toEqual([['production', 5, 50], ['sandbox', 1, 10]]);
  });

  it('groups by model, ordering by cost then calls, and reports other metrics as incomplete', () => {
    const input = base({
      rollups: [
        roll('2026-12-01', 'a', { by_model: { small: { calls: 9, tokens: 90, cost_micro_usd: 5 }, large: { calls: 1, tokens: 10, cost_micro_usd: 50 } } }),
        roll('2026-12-02', 'b', { by_model: { small: { calls: 1, tokens: 10, cost_micro_usd: 5 }, free: { calls: 4, tokens: 1, cost_micro_usd: 0 }, idle: { calls: 0, tokens: 0, cost_micro_usd: 0 } } }),
      ],
    });
    expect(pairs(['model_cost_usd', 'model_calls', 'total_tokens'], 'model', input)).toEqual([['large', 50, 1, 10], ['small', 10, 10, 100], ['free', 0, 4, 1], ['idle', 0, 0, 0]]);
    expect(computeGrouped(['run_count'], 'model', input, 1)).toEqual([{ key: 'large', values: [{ metric: 'run_count', value: null, unit: 'count', complete: false }] }]);
  });

  it('orders groups with a null leading metric last and handles an empty metric list', () => {
    const input = base({ rollups: [roll('2026-12-01', 'a', { runs_started: 4, runs_succeeded: 4 }), roll('2026-12-01', 'b', { runs_started: 2, runs_cancelled: 2 })] });
    expect(pairs(['technical_success_rate'], 'agent', input)).toEqual([['a', 100], ['b', null]]);
    expect(computeGrouped([], 'agent', input).map((s) => s.values)).toEqual([[], []]);
  });
});
