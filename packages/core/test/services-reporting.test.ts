// SPDX-License-Identifier: Apache-2.0
// Direct tests of rollups, reconciliation and the dashboard service over recorded daily summaries (in-memory data).
import { describe, expect, it } from 'vitest';
import * as reportingService from '../src/services/reporting';
import { importDailySummary } from '../src/services/imports';
import { errorOf, registerAgent, setup, summary, testClock } from './service-fixtures';

const everything: reportingService.ReportScope = { agentVisible: () => true };
const nothing: reportingService.ReportScope = { agentVisible: () => false };

/**
 * A draft agent with production summaries for 1 and 2 December and a synthetic sandbox summary
 * for 2 December.
 */
async function seeded() {
  const clock = testClock('2026-12-02T10:00:00.000Z');
  const h = await setup({ clock });
  await registerAgent(h);
  await importDailySummary(h.ctx, summary('invoice-review', '2026-12-02'));
  await importDailySummary(
    h.ctx,
    summary('invoice-review', '2026-12-01', {
      runs: { started: 4, succeeded: 3, failed: 1, cancelled: 0, withIntervention: 1 },
      functional: { evaluated: 2, passed: 2 },
      business: { verified: 1, success: 1 },
      usage: { modelCalls: 4, inputTokens: 100, outputTokens: 50, costMicroUsd: 40, modelRef: 'demo-model' },
    }),
  );
  await importDailySummary(
    h.ctx,
    summary('invoice-review', '2026-12-02', {
      stage: 'sandbox',
      source: 'synthetic-demo',
      runs: { started: 2, succeeded: 2, failed: 0, cancelled: 0, withIntervention: 0 },
      functional: { evaluated: 0, passed: 0 },
      business: { verified: 0, success: 0 },
      usage: { modelCalls: 3, inputTokens: 10, outputTokens: 5, costMicroUsd: 0, modelRef: 'primary-model' },
    }),
  );
  return { h, clock };
}

describe('reporting: rollups', () => {
  it('computes a day per agent stage from its summary and usage', async () => {
    const { h } = await seeded();
    const day = await reportingService.computeDay(h.ctx, '2026-12-02');
    expect(day).toHaveLength(2);
    const production = day.find((r) => r.stage === 'production');
    expect(production).toEqual({
      day: '2026-12-02',
      agentId: 'invoice-review',
      businessUnitId: 'finance',
      stage: 'production',
      runs_started: 10,
      runs_succeeded: 8,
      runs_failed: 1,
      runs_cancelled: 1,
      runs_with_intervention: 2,
      functional_evaluated: 8,
      functional_passed: 6,
      business_verified: 8,
      business_success: 4,
      model_calls: 20,
      input_tokens: 1000,
      output_tokens: 400,
      model_cost_micro_usd: 250_000,
      synthetic_calls: 0,
      by_model: { 'demo-model': { calls: 20, tokens: 1400, cost_micro_usd: 250_000 } },
      summary_days: 1,
    });
    const sandbox = day.find((r) => r.stage === 'sandbox');
    expect(sandbox).toMatchObject({ runs_started: 2, model_calls: 3, synthetic_calls: 3, model_cost_micro_usd: 0, by_model: { 'primary-model': { calls: 3, tokens: 15, cost_micro_usd: 0 } } });

    const [earlier] = await reportingService.computeDay(h.ctx, '2026-12-01');
    expect(earlier).toMatchObject({ runs_started: 4, runs_succeeded: 3, runs_with_intervention: 1, functional_passed: 2, business_success: 1, summary_days: 1, model_calls: 4, model_cost_micro_usd: 40 });
    expect(await reportingService.computeDay(h.ctx, '2026-11-01')).toEqual([]);
  });

  it('is repeatable: recomputing a day rewrites the same rollups', async () => {
    const { h } = await seeded();
    await reportingService.runAggregation(h.ctx);
    const first = await h.ctx.store.query('aggregates', { pk: 'ROLLUP#2026-12-02' });
    await reportingService.runAggregation(h.ctx);
    const second = await h.ctx.store.query('aggregates', { pk: 'ROLLUP#2026-12-02' });
    expect(second.items).toEqual(first.items);
    expect(second.items.map((i) => i.sk)).toEqual(['invoice-review#production', 'invoice-review#sandbox']);
  });

  it('aggregates today and yesterday, records the watermark and reconciles against the ledger', async () => {
    const { h } = await seeded();
    const r = await reportingService.runAggregation(h.ctx);
    expect(r).toEqual({ days: ['2026-12-02', '2026-12-01'], rollups: 3 });
    expect(await h.ctx.store.get('aggregates', 'WATERMARK', 'META')).toMatchObject({ computedAt: '2026-12-02T10:00:00.000Z', days: r.days });
    expect(await reportingService.reconcileDay(h.ctx, '2026-12-02')).toEqual({ ledgerMicroUsd: 250_000, rollupMicroUsd: 250_000, ledgerTokens: 1415, rollupTokens: 1415, consistent: true });
    await h.ctx.store.put('ledger', { pk: 'USAGE#late', sk: 'META', gsi1pk: 'DAY#2026-12-02', gsi1sk: 'z', agentId: 'invoice-review', stage: 'production', inputTokens: 1, outputTokens: 1, costMicroUsd: 5 });
    expect(await reportingService.reconcileDay(h.ctx, '2026-12-02')).toMatchObject({ ledgerMicroUsd: 250_005, rollupMicroUsd: 250_000, consistent: false });
    expect((await reportingService.runAggregation(h.ctx, 1)).days).toEqual(['2026-12-02']);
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

  it('bounds ranges and filters by stage, scope and agent', async () => {
    const { h } = await seeded();
    await reportingService.runAggregation(h.ctx);
    expect(await errorOf(reportingService.loadMetricInputs(h.ctx, { from: '2026-12-02', to: '2026-12-01' }, 'production', everything))).toMatchObject({ message: 'date range must be at most 366 days' });
    expect(await errorOf(reportingService.loadMetricInputs(h.ctx, { from: '2025-01-01', to: '2026-12-01' }, 'production', everything))).toMatchObject({ code: 'validation_failed' });
    const all = await reportingService.loadMetricInputs(h.ctx, { from: '2026-12-01', to: '2026-12-02' }, 'combined', everything);
    expect(all.input.rollups).toHaveLength(3);
    expect(all.input.agents).toEqual([{ agentId: 'invoice-review', businessUnitId: 'finance', state: 'draft', hasOwners: true, coverage: 'declared' }]);
    // Current-month spend against the production limit; the free sandbox day records none.
    expect(all.input.budgets).toEqual([{ agentId: 'invoice-review', stage: 'production', limitMicroUsd: 10_000_000, spentMicroUsd: 250_040 }]);
    expect(all.input.benefits).toEqual([]);
    expect(all.computedAt).toBe('2026-12-02T10:00:00.000Z');
    const production = await reportingService.loadMetricInputs(h.ctx, { from: '2026-12-01', to: '2026-12-02' }, 'production', everything);
    expect(production.input.rollups.map((r) => r.day).sort()).toEqual(['2026-12-01', '2026-12-02']);
    const sandbox = await reportingService.loadMetricInputs(h.ctx, { from: '2026-12-01', to: '2026-12-02' }, 'sandbox', everything);
    expect(sandbox.input.rollups).toHaveLength(1);
    expect(sandbox.input.budgets).toEqual([]);
    const hidden = await reportingService.loadMetricInputs(h.ctx, { from: '2026-12-01', to: '2026-12-02' }, 'combined', nothing);
    expect(hidden.input).toMatchObject({ rollups: [], agents: [], budgets: [] });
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
    expect(d).toMatchObject({ dashboardId: 'cfo', title: 'Cost, budgets and value', stage: 'combined', period: { from: '2026-12-01', to: '2026-12-02', preset: 'custom' }, freshness: { computedAt: '2026-12-02T10:00:00.000Z', stale: false }, demo: false });
    expect(d.completeness).toEqual({
      benefitDataAvailable: false,
      notes: [
        'Activity and cost figures come from recorded daily summaries. They are as entered or imported, not read from a provider, and are not reconciled to a bill.',
        'Includes synthetic demonstration data.',
        'Business outcomes are as reported by the owner unless independently verified.',
      ],
    });
    const cost = d.widgets.find((w) => w.type === 'kpi' && w.metrics[0] === 'model_cost_usd')!;
    expect(cost.values![0]).toMatchObject({ value: 250_040, unit: 'micro_usd' });
    expect(cost.alternativeText).toMatch(/\$0\.25/);
    const byDay = d.widgets.find((w) => w.groupBy === 'day')!;
    expect(byDay.series!.map((s) => [s.key, s.values[0]!.value])).toEqual([
      ['2026-12-01', 40],
      ['2026-12-02', 250_000],
    ]);
    for (const w of d.widgets) expect(w.alternativeText.length).toBeGreaterThan(0);
    const csv = reportingService.dashboardCsv(d);
    expect(csv.split('\r\n')[0]).toBe('dashboard,widget,group,metric,value,unit,complete,period_from,period_to,stage');
    expect(csv).toContain('cfo,AI running cost (recorded),,model_cost_usd,250040,micro_usd,true,2026-12-01,2026-12-02,combined\r\n');
    expect(csv).toContain('cfo,AI running cost by day (recorded),2026-12-01,model_cost_usd,40,micro_usd,true,2026-12-01,2026-12-02,combined\r\n');

    // The default production view has no synthetic data, so it carries no synthetic note.
    const production = await reportingService.buildDashboard(h.ctx, 'cfo', {}, everything);
    expect(production.completeness.notes).toHaveLength(2);
    // Aggregates older than fifteen minutes are stale.
    clock.advance(15 * 60_000);
    expect((await reportingService.buildDashboard(h.ctx, 'cfo', {}, everything)).freshness.stale).toBe(true);

    const empty = await reportingService.buildDashboard(h.ctx, 'ceo', { preset: 'previous_month' }, nothing);
    expect(empty.period).toEqual({ from: '2026-11-01', to: '2026-11-30', preset: 'previous_month' });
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
    expect(r).toMatchObject({ groupBy: 'day', stage: 'combined', period: { from: '2026-11-26', to: '2026-12-02' }, total: { metric: 'run_count', value: 16 } });
    expect(Object.fromEntries(r.series.map((s) => [s.key, s.values[0]!.value]))).toEqual({ '2026-12-01': 4, '2026-12-02': 12 });
    const cost = await reportingService.metricDrilldown(h.ctx, 'model_cost_usd', {}, everything);
    expect(cost).toMatchObject({ groupBy: 'agent', stage: 'production', total: { value: 250_040, complete: true } });
    expect((await reportingService.metricDrilldown(h.ctx, 'run_count', {}, nothing)).total.value).toBe(0);
  });
});
