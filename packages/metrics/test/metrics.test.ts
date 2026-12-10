// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { METRIC_DEFINITIONS, type ActivityRecord, type BenefitRecord } from '@acp/contracts';
import { computeGrouped, computeMetric, csvCell, formatMoney, percent, ratio, toCsv, type BudgetSnapshot, type MetricInputs, type UseCaseSnapshot } from '../src/index';

const useCase = (useCaseId: string, extra: Partial<UseCaseSnapshot> = {}): UseCaseSnapshot => ({
  useCaseId,
  businessUnitId: 'surgery',
  provider: 'Microsoft',
  type: 'assistant',
  risk: 'low',
  state: 'live',
  hasOwner: true,
  coverage: 'declared',
  approval: 'approved',
  sensitiveData: false,
  flagged: false,
  reviewDue: false,
  ...extra,
});
const month = (useCaseId: string, m: string, uses: number, costMicros: number, activeUsers: number | null = null): ActivityRecord => ({
  useCaseId,
  month: m,
  uses,
  activeUsers,
  costMicros,
  source: 'manual',
  recordedBy: 'u1',
  recordedAt: `${m}-28T00:00:00.000Z`,
  version: 1,
});
const benefit = (useCaseId: string, state: BenefitRecord['state'], amountMicros: number | null, extra: Partial<BenefitRecord> = {}): BenefitRecord => ({
  benefitId: `ben-${useCaseId}-${state}-${amountMicros}`,
  useCaseId,
  businessUnitId: 'surgery',
  version: 1,
  type: 'avoided_cost',
  periodStart: '2026-10-01',
  periodEnd: '2026-10-31',
  quantity: 10,
  unit: 'hours',
  unitValueMicros: null,
  amountMicros,
  monetary: amountMicros !== null,
  evidence: 'evidence',
  assumptions: 'assumptions',
  attributionRef: `ref-${useCaseId}-${state}`,
  state,
  createdBy: 'owner',
  createdAt: '2026-10-31T00:00:00.000Z',
  ...(state === 'validated' || state === 'realised' ? { validation: { by: 'cfo', at: '2026-11-01T00:00:00.000Z', decision: 'approve' as const } } : {}),
  ...extra,
});
const inputs = (over: Partial<MetricInputs> = {}): MetricInputs => ({ useCases: [], activity: [], benefits: [], budgets: [], ...over });
const value = (metric: string, input: MetricInputs) => computeMetric(metric, input).value;

describe('money and ratios', () => {
  it('formats millionths in the workspace currency', () => {
    expect(formatMoney(1_250_000_000, 'AUD')).toBe('A$1,250.00');
    expect(formatMoney(1_250_000_000, 'INR')).toBe('₹1,250.00');
    expect(formatMoney(1_250_000_000)).toBe('$1,250.00');
    expect(formatMoney(-2_500_000, 'MYR')).toBe('-RM2.50');
    // Won and yen are written whole, and the yen and the yuan are told apart.
    expect(formatMoney(1_250_000_000, 'JPY')).toBe('JP¥1,250');
    expect(formatMoney(500_000, 'KRW')).toBe('₩1');
    expect(formatMoney(1_250_500_000, 'CNY')).toBe('CN¥1,250.50');
    expect(formatMoney(2_500, 'USD')).toBe('$0.0025');
    expect(formatMoney(0, 'SGD')).toBe('S$0.00');
    expect(formatMoney(1_000_000, 'XYZ')).toBe('XYZ 1.00');
  });
  it('shows an unknown amount as N/A, never as zero', () => {
    expect(formatMoney(null)).toBe('N/A');
    expect(formatMoney(Number.NaN)).toBe('N/A');
  });
  it('returns null rather than dividing by zero', () => {
    expect(ratio(1, 0)).toBeNull();
    expect(percent(1, 0)).toBeNull();
    expect(ratio(1, 4)).toBe(0.25);
    expect(percent(1, 3)).toBe(33.33);
  });
});

describe('register counts', () => {
  const useCases = [
    useCase('idea', { state: 'idea', approval: 'none' }),
    useCase('assessed', { state: 'assessed', approval: 'pending' }),
    useCase('approved', { state: 'approved' }),
    useCase('live'),
    useCase('unapproved', { approval: 'none', flagged: true }),
    useCase('paused', { state: 'paused', approval: 'rejected' }),
    useCase('risky', { risk: 'critical', sensitiveData: true, hasOwner: false, reviewDue: true }),
    useCase('gone', { state: 'retired', approval: 'none', hasOwner: false, flagged: true, reviewDue: true, risk: 'high', sensitiveData: true }),
  ];
  const input = inputs({ useCases });
  it('counts entries by state and leaves retired ones out of everything', () => {
    expect(value('registered_use_cases', input)).toBe(7);
    expect(computeMetric('registered_use_cases', input).note).toBe('plus 1 retired; 8 in the list');
    expect(computeMetric('registered_use_cases', inputs({ useCases: useCases.filter((u) => u.state !== 'retired') })).note).toBeUndefined();
    expect(value('live_use_cases', input)).toBe(3);
    expect(value('pipeline_use_cases', input)).toBe(3);
    expect(value('paused_use_cases', input)).toBe(1);
  });
  it('counts what needs attention', () => {
    expect(value('use_cases_missing_owner', input)).toBe(1);
    expect(value('awaiting_approval', input)).toBe(1);
    expect(value('high_risk_use_cases', input)).toBe(1);
    expect(value('sensitive_data_use_cases', input)).toBe(1);
    expect(value('flagged_use_cases', input)).toBe(1);
    expect(value('review_due_use_cases', input)).toBe(1);
  });
  it('counts a use case in use without approval whether it is live or paused', () => {
    expect(value('live_without_approval', input)).toBe(2); // unapproved (live) and paused (rejected)
  });
  it('reports connected coverage as 0% while everything is declared, and N/A for an empty register', () => {
    expect(computeMetric('connected_coverage', input)).toMatchObject({ value: 0, unit: 'percent' });
    expect(value('connected_coverage', inputs({ useCases: [useCase('a', { coverage: 'connected' }), useCase('b')] }))).toBe(50);
    expect(value('connected_coverage', inputs())).toBeNull();
  });
});

describe('usage and cost', () => {
  const activity = [month('a', '2026-09', 100, 1_000_000_000, 10), month('a', '2026-10', 300, 2_000_000_000, 30), month('b', '2026-10', 0, 500_000_000)];
  const input = inputs({ useCases: [useCase('a'), useCase('b', { provider: 'OpenAI' })], activity });
  it('sums uses and cost over the period', () => {
    expect(value('uses', input)).toBe(400);
    expect(computeMetric('ai_cost', input)).toMatchObject({ value: 3_500_000_000, unit: 'money' });
  });
  it('recomputes cost per use from the summed parts', () => {
    expect(value('cost_per_use', input)).toBe(8_750_000);
    expect(value('cost_per_use', inputs({ activity: [month('b', '2026-10', 0, 500_000_000)] }))).toBeNull();
  });
  it('counts people from each use case’s latest month that reported them', () => {
    expect(computeMetric('active_users', input)).toMatchObject({ value: 30 });
    expect(computeMetric('active_users', input).note).toContain('1 use case');
    expect(computeMetric('active_users', inputs({ activity: [month('b', '2026-10', 5, 0)] }))).toMatchObject({ value: null, note: 'no figures recorded' });
  });
});

describe('budgets', () => {
  const budgets: BudgetSnapshot[] = [
    { useCaseId: 'a', limitMicros: 1_000_000_000, spentMicros: 1_200_000_000 },
    { useCaseId: 'b', limitMicros: 2_000_000_000, spentMicros: 500_000_000 },
  ];
  it('uses the organisation’s own limit when there is one', () => {
    expect(value('budget_utilisation', inputs({ budgets, organisationBudget: { limitMicros: 10_000_000_000, spentMicros: 1_700_000_000 } }))).toBe(17);
  });
  it('falls back to the use-case limits added up, and is N/A with no limits at all', () => {
    expect(value('budget_utilisation', inputs({ budgets }))).toBe(56.67);
    expect(value('budget_utilisation', inputs())).toBeNull();
  });
  it('counts use cases above their limit; exactly at the limit is not over', () => {
    expect(value('use_cases_over_budget', inputs({ budgets }))).toBe(1);
    expect(value('use_cases_over_budget', inputs({ budgets: [{ useCaseId: 'c', limitMicros: 5, spentMicros: 5 }] }))).toBe(0);
  });
});

describe('benefits', () => {
  const activity = [month('a', '2026-10', 10, 1_000_000_000)];
  it('keeps claimed, validated and realised apart', () => {
    const input = inputs({ activity, benefits: [benefit('a', 'claimed', 9_000_000_000), benefit('a', 'validated', 3_000_000_000), benefit('a', 'realised', 2_000_000_000), benefit('a', 'rejected', 7_000_000_000)] });
    expect(value('claimed_benefit', input)).toBe(9_000_000_000);
    expect(value('validated_benefit', input)).toBe(5_000_000_000); // realised benefits are validated too
    expect(value('realised_benefit', input)).toBe(2_000_000_000);
    expect(value('net_benefit', input)).toBe(4_000_000_000);
    expect(value('return_on_cost', input)).toBe(400);
  });
  it('is N/A, not zero, until Finance has validated something', () => {
    const input = inputs({ activity, benefits: [benefit('a', 'claimed', 9_000_000_000)] });
    expect(computeMetric('validated_benefit', input)).toMatchObject({ value: null, note: 'no validated monetary benefit' });
    expect(value('realised_benefit', input)).toBeNull();
    expect(value('net_benefit', input)).toBeNull();
    expect(value('return_on_cost', input)).toBeNull();
  });
  it('has no return without recorded cost', () => {
    expect(value('return_on_cost', inputs({ benefits: [benefit('a', 'validated', 3_000_000_000)] }))).toBeNull();
  });
  it('uses the amount Finance converted a non-cash benefit to', () => {
    const converted = benefit('a', 'validated', null, { type: 'capacity_released', monetary: true, validation: { by: 'cfo', at: 'x', decision: 'approve', convertedAmountMicros: 4_000_000_000 } });
    expect(value('validated_benefit', inputs({ benefits: [converted] }))).toBe(4_000_000_000);
  });
  it('counts capacity released in hours only once validated', () => {
    const hours = (state: BenefitRecord['state'], quantity: number) => benefit('a', state, null, { type: 'capacity_released', quantity, attributionRef: `h-${state}-${quantity}` });
    expect(computeMetric('capacity_released_hours', inputs({ benefits: [hours('validated', 40), hours('realised', 10), hours('claimed', 500)] }))).toMatchObject({ value: 50, unit: 'hours' });
  });
});

describe('grouping', () => {
  const useCases = [useCase('a'), useCase('b', { businessUnitId: 'laboratory', provider: 'OpenAI', type: 'public_tool', risk: 'high' }), useCase('old', { state: 'retired' }), useCase('old-quiet', { state: 'retired' })];
  const activity = [month('a', '2026-09', 100, 1_000_000_000), month('a', '2026-10', 300, 2_000_000_000), month('b', '2026-10', 50, 500_000_000), month('old', '2026-09', 5, 100_000_000)];
  const benefits = [benefit('a', 'validated', 3_000_000_000)];
  const input = inputs({ useCases, activity, benefits, budgets: [{ useCaseId: 'a', limitMicros: 1_000_000_000, spentMicros: 2_000_000_000 }], organisationBudget: { limitMicros: 1, spentMicros: 1 } });
  it('groups by month in order, and puts a benefit in the month its period starts', () => {
    const series = computeGrouped(['ai_cost', 'validated_benefit'], 'month', input);
    expect(series.map((s) => s.key)).toEqual(['2026-09', '2026-10']);
    expect(series[0]!.values.map((v) => v.value)).toEqual([1_100_000_000, null]);
    expect(series[1]!.values.map((v) => v.value)).toEqual([2_500_000_000, 3_000_000_000]);
  });
  it('groups the register by business unit, provider, kind and risk; a retired entry counts only through its figures', () => {
    expect(computeGrouped(['registered_use_cases'], 'business_unit', input).map((s) => [s.key, s.values[0]!.value])).toEqual([['laboratory', 1], ['surgery', 1]]);
    expect(computeGrouped(['ai_cost'], 'provider', input).map((s) => [s.key, s.values[0]!.value])).toEqual([['Microsoft', 3_100_000_000], ['OpenAI', 500_000_000]]);
    // Every breakdown of cost adds up to the total, retired use cases included.
    for (const by of ['business_unit', 'provider', 'type', 'risk', 'use_case'] as const) {
      expect(computeGrouped(['ai_cost'], by, input).reduce((n, s) => n + (s.values[0]!.value ?? 0), 0), by).toBe(computeMetric('ai_cost', input).value);
    }
    // Providers are grouped whatever their capitals, under the first spelling met.
    const mixed = { ...input, useCases: input.useCases.map((u) => (u.useCaseId === 'old' ? { ...u, provider: 'MICROSOFT ' } : u)) };
    expect(computeGrouped(['ai_cost'], 'provider', mixed).map((s) => [s.key, s.values[0]!.value])).toEqual([['Microsoft', 3_100_000_000], ['OpenAI', 500_000_000]]);
    expect(computeGrouped(['registered_use_cases'], 'type', input).map((s) => s.key).sort()).toEqual(['assistant', 'public_tool']);
    expect(computeGrouped(['registered_use_cases'], 'risk', input).map((s) => s.key).sort()).toEqual(['high', 'low']);
  });
  it('groups by use case, largest first, keeping a retired use case only when it has figures in the period', () => {
    const series = computeGrouped(['ai_cost', 'uses'], 'use_case', input);
    expect(series.map((s) => s.key)).toEqual(['a', 'b', 'old']);
  });
  it('gives each use case its own budget figure, not the organisation’s', () => {
    const series = computeGrouped(['budget_utilisation'], 'use_case', input);
    expect(series.find((s) => s.key === 'a')!.values[0]!.value).toBe(200);
    expect(series.find((s) => s.key === 'b')!.values[0]!.value).toBeNull();
  });
  it('honours the limit', () => {
    expect(computeGrouped(['ai_cost'], 'use_case', input, 1).map((s) => s.key)).toEqual(['a']);
  });
});

describe('the metric dictionary', () => {
  it('computes every defined metric with its declared unit, and nothing else', () => {
    for (const def of METRIC_DEFINITIONS) expect(computeMetric(def.id, inputs())).toMatchObject({ metric: def.id, unit: def.unit, complete: true });
    expect(computeMetric('made_up', inputs())).toMatchObject({ value: null, complete: false, note: 'unknown metric' });
  });
});

describe('CSV', () => {
  it('quotes separators and neutralises spreadsheet formulas', () => {
    expect(csvCell('plain')).toBe('plain');
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell('=SUM(A1)')).toBe("'=SUM(A1)");
    expect(csvCell('+1')).toBe("'+1");
    expect(csvCell('-1')).toBe("'-1");
    expect(csvCell('@x')).toBe("'@x");
    expect(csvCell(-1)).toBe('-1');
    expect(csvCell(null)).toBe('');
    expect(csvCell(true)).toBe('true');
  });
  it('writes rows with CRLF line endings', () => {
    expect(toCsv([['a', 'b'], [1, null]])).toBe('a,b\r\n1,\r\n');
  });
});
