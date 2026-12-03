// SPDX-License-Identifier: Apache-2.0
// Direct tests of rollups, reconciliation and the dashboard service over synthetic, in-memory data.
import { describe, expect, it } from 'vitest';
import * as reportingService from '../src/services/reporting';
import { importDailySummary } from '../src/services/imports';
import { errorOf, registerAgent, setup, testClock } from './service-fixtures';

const everything: reportingService.ReportScope = { agentVisible: () => true, unitVisible: () => true };
const nothing: reportingService.ReportScope = { agentVisible: () => false, unitVisible: () => false };

async function seeded() {
  const clock = testClock('2026-12-02T10:00:00.000Z');
  const h = await setup({ clock });
  await registerAgent(h);
  const base = { agentId: 'invoice-review', businessUnitId: 'finance', stage: 'production' };
  const put = (table: 'runs' | 'ledger', item: Record<string, unknown>) => h.ctx.store.put(table, item as never);
  const day = 'DAY#2026-12-02';
  await put('runs', { pk: 'RUN#r1', sk: 'META', gsi2pk: day, gsi2sk: 'RUN#2026-12-02T09:00:00Z#r1', ...base, status: 'failed', functionalStatus: 'passed', interventions: 1 });
  await put('runs', { pk: 'RUN#r2', sk: 'META', gsi2pk: day, gsi2sk: 'RUN#2026-12-02T09:01:00Z#r2', ...base, status: 'succeeded', functionalStatus: 'failed', interventions: 0 });
  await put('runs', { pk: 'RUN#r3', sk: 'META', gsi2pk: day, gsi2sk: 'RUN#2026-12-02T09:02:00Z#r3', ...base, status: 'cancelled' });
  await put('runs', { pk: 'RUN#r4', sk: 'META', gsi2pk: day, gsi2sk: 'RUN#2026-12-02T09:03:00Z#r4', ...base, status: 'blocked' });
  await put('runs', { pk: 'RUN#r1', sk: 'ACTION#a1', gsi2pk: day, gsi2sk: 'ACTION#t#a1', ...base, runId: 'r1', status: 'denied', reason: 'tool_not_granted' });
  await put('runs', { pk: 'RUN#r1', sk: 'ACTION#a2', gsi2pk: day, gsi2sk: 'ACTION#t#a2', ...base, runId: 'r1', status: 'denied' });
  await put('runs', { pk: 'RUN#r1', sk: 'ACTION#a3', gsi2pk: day, gsi2sk: 'ACTION#t#a3', ...base, runId: 'r1', status: 'expired', decision: 'require_approval' });
  await put('runs', { pk: 'RUN#r1', sk: 'ACTION#a4', gsi2pk: day, gsi2sk: 'ACTION#t#a4', ...base, runId: 'r1', status: 'outcome_unknown' });
  await put('runs', { pk: 'RUN#r1', sk: 'OUTCOME#o1', gsi2pk: day, gsi2sk: 'OUTCOME#t#r1#o1', ...base, success: true });
  await put('runs', { pk: 'RUN#r1', sk: 'OUTCOME#o2', gsi2pk: day, gsi2sk: 'OUTCOME#t#r1#o2', ...base, success: false });
  await put('ledger', { pk: 'USAGE#u1', sk: 'META', gsi1pk: day, gsi1sk: 't#u1', ...base, modelRef: 'demo-model', inputTokens: 10, outputTokens: 5, cacheReadTokens: 1, cacheWriteTokens: 0, costMicroUsd: 7, costIncomplete: true, tokensSource: 'synthetic', latencyBucket: 2 });
  await put('ledger', { pk: 'USAGE#u2', sk: 'META', gsi1pk: day, gsi1sk: 't#u2', ...base, modelRef: 'demo-model', calls: 3, inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, costMicroUsd: 3, latencyBucket: 99 });
  await importDailySummary(h.ctx, {
    ...base,
    stage: 'production',
    day: '2026-12-01',
    source: 'external-import',
    runs: { started: 4, succeeded: 3, failed: 1, cancelled: 0, blocked: 0, withIntervention: 1 },
    functional: { evaluated: 2, passed: 2 },
    business: { verified: 1, success: 1 },
    usage: { modelCalls: 4, inputTokens: 100, outputTokens: 50, costMicroUsd: 40, modelRef: 'demo-model', typicalLatencyBucket: 1 },
    policyBlocks: { policy_denied: 2 },
    approvalsRequested: 1,
  });
  return { h, clock };
}

describe('reporting: rollups', () => {
  it('computes a day from runs, actions, outcomes and usage', async () => {
    const { h } = await seeded();
    const [r] = await reportingService.computeDay(h.ctx, '2026-12-02');
    expect(r).toMatchObject({
      day: '2026-12-02',
      agentId: 'invoice-review',
      runs_started: 4,
      runs_succeeded: 1,
      runs_failed: 1,
      runs_cancelled: 1,
      runs_blocked: 1,
      functional_evaluated: 2,
      functional_passed: 1,
      runs_with_intervention: 1,
      policy_blocks: 2,
      block_reasons: { tool_not_granted: 1, policy_denied: 1 },
      approvals_requested: 1,
      approvals_expired: 1,
      gateway_failures: 1,
      business_verified: 2,
      business_success: 1,
      model_calls: 4,
      input_tokens: 11,
      output_tokens: 6,
      cache_read_tokens: 1,
      model_cost_micro_usd: 10,
      cost_incomplete_events: 1,
      synthetic_calls: 1,
    });
    expect(r!.latency_buckets[2]).toBe(1);
    expect(r!.by_model['demo-model']).toEqual({ calls: 4, tokens: 18, cost_micro_usd: 10 });

    const [imported] = await reportingService.computeDay(h.ctx, '2026-12-01');
    expect(imported).toMatchObject({ runs_started: 4, runs_succeeded: 3, runs_with_intervention: 1, functional_passed: 2, business_success: 1, approvals_requested: 1, policy_blocks: 2, imported_days: 1, model_calls: 4, model_cost_micro_usd: 40 });
    expect(await reportingService.computeDay(h.ctx, '2026-11-01')).toEqual([]);
  });

  it('aggregates today and yesterday, records the watermark and reconciles against the ledger', async () => {
    const { h } = await seeded();
    const r = await reportingService.runAggregation(h.ctx);
    expect(r).toEqual({ days: ['2026-12-02', '2026-12-01'], rollups: 2 });
    expect(await h.ctx.store.get('aggregates', 'WATERMARK', 'META')).toMatchObject({ computedAt: '2026-12-02T10:00:00.000Z', days: r.days });
    expect(await reportingService.reconcileDay(h.ctx, '2026-12-02')).toEqual({ ledgerMicroUsd: 10, rollupMicroUsd: 10, ledgerTokens: 17, rollupTokens: 17, consistent: true });
    await h.ctx.store.put('ledger', { pk: 'USAGE#late', sk: 'META', gsi1pk: 'DAY#2026-12-02', gsi1sk: 'z', agentId: 'invoice-review', stage: 'production', inputTokens: 1, outputTokens: 1, costMicroUsd: 5 });
    expect(await reportingService.reconcileDay(h.ctx, '2026-12-02')).toMatchObject({ ledgerMicroUsd: 15, rollupMicroUsd: 10, consistent: false });
  });
});

describe('reporting: periods and inputs', () => {
  it('maps presets to inclusive UTC ranges', () => {
    const now = new Date('2026-01-15T12:00:00Z');
    expect(reportingService.presetRange('last_7_days', now)).toEqual({ from: '2026-01-09', to: '2026-01-15' });
    expect(reportingService.presetRange('last_30_days', now)).toEqual({ from: '2025-12-17', to: '2026-01-15' });
    expect(reportingService.presetRange('last_90_days', now)).toEqual({ from: '2025-10-18', to: '2026-01-15' });
    expect(reportingService.presetRange('month_to_date', now)).toEqual({ from: '2026-01-01', to: '2026-01-15' });
    expect(reportingService.presetRange('previous_month', now)).toEqual({ from: '2025-12-01', to: '2025-12-31' });
  });

  it('bounds ranges and filters by scope and agent', async () => {
    const { h } = await seeded();
    await reportingService.runAggregation(h.ctx);
    expect(await errorOf(reportingService.loadMetricInputs(h.ctx, { from: '2026-12-02', to: '2026-12-01' }, 'production', everything))).toMatchObject({ message: 'date range must be at most 366 days' });
    expect(await errorOf(reportingService.loadMetricInputs(h.ctx, { from: '2025-01-01', to: '2026-12-01' }, 'production', everything))).toMatchObject({ code: 'validation_failed' });
    const all = await reportingService.loadMetricInputs(h.ctx, { from: '2026-12-01', to: '2026-12-02' }, 'combined', everything);
    expect(all.input.rollups).toHaveLength(2);
    expect(all.input.agents).toEqual([{ agentId: 'invoice-review', businessUnitId: 'finance', state: 'draft', hasActiveRelease: false, hasOwners: true, coverage: 'unverified' }]);
    expect(all.input.budgets).toHaveLength(1); // imported current-month spend
    expect(all.computedAt).toBe('2026-12-02T10:00:00.000Z');
    expect((await reportingService.loadMetricInputs(h.ctx, { from: '2026-12-01', to: '2026-12-02' }, 'sandbox', everything)).input.rollups).toHaveLength(0);
    expect((await reportingService.loadMetricInputs(h.ctx, { from: '2026-12-01', to: '2026-12-02' }, 'combined', nothing)).input.rollups).toHaveLength(0);
    expect((await reportingService.loadMetricInputs(h.ctx, { from: '2026-12-01', to: '2026-12-02' }, 'combined', everything, { agentId: 'other' })).agents).toHaveLength(0);
  });
});

describe('reporting: dashboards', () => {
  it('validates dashboard queries', async () => {
    const { h } = await seeded();
    expect(await errorOf(reportingService.buildDashboard(h.ctx, 'nope', {}, everything))).toMatchObject({ code: 'not_found', message: 'dashboard not found' });
    expect(await errorOf(reportingService.buildDashboard(h.ctx, 'cfo', { preset: 'last_year' }, everything))).toMatchObject({ message: 'unknown date preset' });
    expect(await errorOf(reportingService.buildDashboard(h.ctx, 'cfo', { stage: 'staging' }, everything))).toMatchObject({ message: 'stage must be production, sandbox or combined' });
    expect(await errorOf(reportingService.buildDashboard(h.ctx, 'cfo', { from: '2026/12/01', to: '2026-12-02' }, everything))).toMatchObject({ message: 'from/to must be YYYY-MM-DD' });
  });

  it('builds widgets with completeness notes and freshness, and exports CSV', async () => {
    const { h, clock } = await seeded();
    const stale = await reportingService.buildDashboard(h.ctx, 'cfo', {}, everything);
    expect(stale.freshness).toEqual({ computedAt: undefined, stale: true, watermark: undefined });
    await reportingService.runAggregation(h.ctx);
    clock.advance(60_000);
    const d = await reportingService.buildDashboard(h.ctx, 'cfo', { from: '2026-12-01', to: '2026-12-02', stage: 'combined' }, everything);
    expect(d).toMatchObject({ dashboardId: 'cfo', stage: 'combined', period: { from: '2026-12-01', to: '2026-12-02', preset: 'custom' }, freshness: { stale: false }, demo: false });
    expect(d.completeness.costComplete).toBe(false);
    expect(d.completeness.benefitDataAvailable).toBe(false);
    expect(d.completeness.notes).toEqual([
      'Costs are estimates from gateway usage × configured prices and are not an AWS bill unless reconciled.',
      'Some usage has unknown pricing; cost totals are incomplete.',
      'Includes synthetic model calls (no real inference; any costs shown are simulated).',
      'Includes imported historical daily summaries (source labelled); per-run detail is not available for imported days.',
      'Agent-reported business outcomes are self-reported unless independently verified.',
    ]);
    expect(d.widgets.length).toBeGreaterThan(0);
    for (const w of d.widgets) expect(w.alternativeText.length).toBeGreaterThan(0);
    const csv = reportingService.dashboardCsv(d);
    expect(csv.split(/\r?\n/)[0]).toBe('dashboard,widget,group,metric,value,unit,complete,period_from,period_to,stage');
    expect(csv.split(/\r?\n/).length).toBeGreaterThan(2);

    const empty = await reportingService.buildDashboard(h.ctx, 'ceo', { preset: 'previous_month' }, nothing);
    expect(empty.period).toEqual({ from: '2026-11-01', to: '2026-11-30', preset: 'previous_month' });
    expect(empty.completeness.costComplete).toBe(true);
    const series = empty.widgets.find((w) => w.series);
    expect(series!.alternativeText).toMatch(/no data for this period$/);
  });

  it('drills into a metric with validated grouping', async () => {
    const { h } = await seeded();
    await reportingService.runAggregation(h.ctx);
    expect(await errorOf(reportingService.metricDrilldown(h.ctx, 'made_up', {}, everything))).toMatchObject({ code: 'not_found', message: 'metric not found' });
    expect(await errorOf(reportingService.metricDrilldown(h.ctx, 'registered_agents', { groupBy: 'model' }, everything))).toMatchObject({ message: 'metric cannot be grouped by model' });
    expect(await errorOf(reportingService.metricDrilldown(h.ctx, 'run_count', { preset: 'forever' }, everything))).toMatchObject({ message: 'unknown preset' });
    const r = await reportingService.metricDrilldown(h.ctx, 'run_count', { groupBy: 'day', preset: 'last_7_days', stage: 'combined' }, everything);
    expect(r).toMatchObject({ groupBy: 'day', stage: 'combined', period: { from: '2026-11-26', to: '2026-12-02' }, total: { metric: 'run_count', value: 8 } });
    expect(r.series.map((s) => s.key).sort()).toEqual(['2026-12-01', '2026-12-02']);
    const cost = await reportingService.metricDrilldown(h.ctx, 'model_cost_usd', {}, everything);
    expect(cost).toMatchObject({ groupBy: 'agent', stage: 'production', total: { value: 50, complete: false } });
  });
});
