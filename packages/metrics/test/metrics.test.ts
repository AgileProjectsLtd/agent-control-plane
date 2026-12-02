import { describe, expect, it } from 'vitest';
import type { BenefitRecord } from '@acp/contracts';
import { computeMetric, computeGrouped, emptyRollup, tokenCostMicroUsd, formatUsd, csvCell, percentileFromBuckets, latencyBucketIndex, type MetricInputs } from '../src/index';

const r = (day: string, agentId: string, patch: Partial<ReturnType<typeof emptyRollup>>) => ({ ...emptyRollup(day, agentId, 'finance', 'production'), ...patch });
const benefit = (p: Partial<BenefitRecord>): BenefitRecord => ({
  benefitId: 'b1', agentId: 'a', businessUnitId: 'finance', version: 1, type: 'realised_cost_saving', periodStart: '2026-11-01', periodEnd: '2026-11-30',
  quantity: 1, unit: 'usd', unitValueMicroUsd: 1, amountMicroUsd: 50_000_000, monetary: true, evidence: 'e', assumptions: 'a', attributionRef: 'ref', state: 'claimed',
  createdBy: 'u', createdAt: '2026-11-30T00:00:00Z', ...p,
});
const base = (p: Partial<MetricInputs> = {}): MetricInputs => ({ rollups: [], benefits: [], agents: [], budgets: [], pendingApprovals: [], ...p });

describe('money', () => {
  it('computes token cost in integer micro-USD rounding up', () => {
    expect(tokenCostMicroUsd(1_000_000, 3_000_000)).toBe(3_000_000);
    expect(tokenCostMicroUsd(1, 3_000_000)).toBe(3);
    expect(tokenCostMicroUsd(1, 1)).toBe(1); // 1e-6 rounds up to 1 micro
    expect(tokenCostMicroUsd(0, 15_000_000)).toBe(0);
    expect(() => tokenCostMicroUsd(1.5, 1)).toThrow();
  });
  it('formats with N/A for unknown', () => {
    expect(formatUsd(null)).toBe('N/A');
    expect(formatUsd(12_340_000)).toBe('$12.34');
    expect(formatUsd(1_234)).toBe('$0.0012');
  });
});

describe('ratios use summed numerators and denominators', () => {
  it('does not average percentages across agents', () => {
    const input = base({ rollups: [r('2026-12-01', 'a', { runs_started: 1, runs_succeeded: 1 }), r('2026-12-01', 'b', { runs_started: 99, runs_succeeded: 9, runs_failed: 90 })] });
    expect(computeMetric('technical_success_rate', input).value).toBe(10); // 10/100, not avg(100%, 9.09%)
  });
  it('excludes in-progress, blocked and cancelled runs from technical success', () => {
    const input = base({ rollups: [r('2026-12-01', 'a', { runs_started: 10, runs_succeeded: 3, runs_failed: 1, runs_blocked: 2, runs_cancelled: 1 })] });
    expect(computeMetric('technical_success_rate', input).value).toBe(75);
  });
  it('returns N/A rather than zero for empty denominators', () => {
    expect(computeMetric('technical_success_rate', base()).value).toBeNull();
    expect(computeMetric('cost_per_success', base()).value).toBeNull();
  });
});

describe('financial metrics', () => {
  it('shows N/A for unverified benefit and ROI', () => {
    const input = base({ rollups: [r('2026-11-02', 'a', { model_cost_micro_usd: 5_000_000 })], benefits: [benefit({})] });
    expect(computeMetric('verified_gross_benefit_usd', input).value).toBeNull();
    expect(computeMetric('operating_roi', input).value).toBeNull();
    expect(computeMetric('claimed_benefit_usd', input).value).toBe(50_000_000);
  });
  it('computes ROI from validated monetary benefits', () => {
    const v = benefit({ state: 'validated', validation: { by: 'cfo', at: 'x', decision: 'approve' } });
    const input = base({ rollups: [r('2026-11-02', 'a', { model_cost_micro_usd: 10_000_000 })], benefits: [v] });
    expect(computeMetric('verified_gross_benefit_usd', input).value).toBe(50_000_000);
    expect(computeMetric('net_operating_benefit_usd', input).value).toBe(40_000_000);
    expect(computeMetric('operating_roi', input).value).toBe(400);
  });
  it('does not count capacity hours as cash unless converted', () => {
    const cap = benefit({ type: 'capacity_released', monetary: false, quantity: 12, unit: 'hours', amountMicroUsd: null, state: 'validated', validation: { by: 'cfo', at: 'x', decision: 'approve' } });
    const input = base({ benefits: [cap] });
    expect(computeMetric('verified_gross_benefit_usd', input).value).toBeNull();
    expect(computeMetric('capacity_released_hours', input).value).toBe(12);
  });
  it('marks cost incomplete when pricing is unknown', () => {
    const input = base({ rollups: [r('2026-12-01', 'a', { model_cost_micro_usd: 100, cost_incomplete_events: 1, runs_started: 1 })] });
    expect(computeMetric('model_cost_usd', input).complete).toBe(false);
    expect(computeMetric('cost_per_run', input).value).toBeNull();
  });
});

describe('grouping', () => {
  it('groups by day and agent', () => {
    const input = base({ rollups: [r('2026-12-01', 'a', { runs_started: 2 }), r('2026-12-02', 'a', { runs_started: 3 }), r('2026-12-02', 'b', { runs_started: 7 })] });
    expect(computeGrouped(['run_count'], 'day', input).map((s) => [s.key, s.values[0]!.value])).toEqual([['2026-12-01', 2], ['2026-12-02', 10]]);
    expect(computeGrouped(['run_count'], 'agent', input).map((s) => [s.key, s.values[0]!.value])).toEqual([['b', 7], ['a', 5]]);
  });
  it('groups blocks by reason', () => {
    const input = base({ rollups: [r('2026-12-01', 'a', { policy_blocks: 3, block_reasons: { policy_denied: 2, budget_exceeded: 1 } })] });
    expect(computeGrouped(['policy_blocks'], 'reason', input).map((s) => s.key)).toEqual(['policy_denied', 'budget_exceeded']);
  });
});

describe('latency and csv', () => {
  it('computes bucketed percentiles', () => {
    const b = emptyRollup('d', 'a', 'u', 'production').latency_buckets;
    for (let i = 0; i < 95; i++) b[latencyBucketIndex(80)]!++;
    for (let i = 0; i < 5; i++) b[latencyBucketIndex(4000)]!++;
    expect(percentileFromBuckets(b, 0.95)).toBe(100);
    expect(percentileFromBuckets(b, 0.99)).toBe(5000);
  });
  it('neutralises spreadsheet formulas', () => {
    expect(csvCell('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`);
    expect(csvCell('@SUM(A1)')).toBe("'@SUM(A1)");
    expect(csvCell(-5)).toBe('-5');
    expect(csvCell('a,b')).toBe('"a,b"');
  });
});
