// SPDX-License-Identifier: Apache-2.0
// Idempotent daily rollups recomputed from immutable events (runs, actions, usage ledger,
// outcomes), and the dashboard API over those rollups. No arbitrary queries.
import { DATE_PRESETS, METRIC_IDS, metricDefinition, type DashboardResponse, type DashboardWidgetData, type DatePreset, type MetricValue, type Stage, type BenefitRecord } from '@acp/contracts';
import { computeGrouped, computeMetric, emptyRollup, formatUsd, toCsv, type DailyRollup, type GroupBy, type MetricInputs } from '@acp/metrics';
import type { AppContext } from '../ports';
import { invalid, notFound } from '../errors';
import { utcDay, utcMonth } from '../ids';
import { queryAll } from '../store';
import { loadActiveConfig } from './config';
import type { DailySummaryImport } from './imports';
import { budgetSnapshot } from './budgets';
import { listBenefits } from './benefits';
import { computeCoverage, listAgentItems, type AgentItem } from './registry';

/** Recomputes rollups for a UTC day from source events. Safe to repeat; duplicates are impossible by key. */
export async function computeDay(ctx: AppContext, day: string): Promise<DailyRollup[]> {
  const rollups = new Map<string, DailyRollup>();
  const get = (agentId: string, businessUnitId: string, stage: Stage) => {
    const k = `${agentId}#${stage}`;
    let r = rollups.get(k);
    if (!r) rollups.set(k, (r = emptyRollup(day, agentId, businessUnitId, stage)));
    return r;
  };
  const dayItems = await queryAll(ctx.store, 'runs', { index: 'gsi2', pk: `DAY#${day}` }, 100_000);
  const runsWithActions = new Map<string, { intervention: boolean }>();
  for (const i of dayItems) {
    const sk = i.gsi2sk as string;
    if (sk.startsWith('RUN#')) {
      const r = get(i.agentId as string, i.businessUnitId as string, i.stage as Stage);
      r.runs_started++;
      const status = i.status as string;
      if (status === 'succeeded') r.runs_succeeded++;
      else if (status === 'failed') r.runs_failed++;
      else if (status === 'cancelled') r.runs_cancelled++;
      else if (status === 'blocked') r.runs_blocked++;
      if (i.functionalStatus === 'passed' || i.functionalStatus === 'failed') {
        r.functional_evaluated++;
        if (i.functionalStatus === 'passed') r.functional_passed++;
      }
      if ((i.interventions as number) > 0) r.runs_with_intervention++;
    } else if (sk.startsWith('ACTION#')) {
      const r = get(i.agentId as string, i.businessUnitId as string, i.stage as Stage);
      const status = i.status as string;
      if (status === 'denied') {
        r.policy_blocks++;
        const reason = (i.reason as string) ?? 'policy_denied';
        r.block_reasons[reason] = (r.block_reasons[reason] ?? 0) + 1;
      }
      if (i.decision === 'require_approval') r.approvals_requested++;
      if (status === 'expired') r.approvals_expired++;
      if (status === 'failed' || status === 'outcome_unknown') r.gateway_failures++;
      runsWithActions.set(i.runId as string, { intervention: i.decision === 'require_approval' });
    } else if (sk.startsWith('IMPORT#')) {
      // Imported historical summaries (labelled source); usage comes from the ledger below.
      const r = get(i.agentId as string, i.businessUnitId as string, i.stage as Stage);
      const runs = i.runs as DailySummaryImport['runs'];
      r.runs_started += runs.started;
      r.runs_succeeded += runs.succeeded;
      r.runs_failed += runs.failed;
      r.runs_cancelled += runs.cancelled;
      r.runs_blocked += runs.blocked;
      r.runs_with_intervention += runs.withIntervention;
      const f = i.functional as DailySummaryImport['functional'];
      r.functional_evaluated += f.evaluated;
      r.functional_passed += f.passed;
      const b = i.business as DailySummaryImport['business'];
      r.business_verified += b.verified;
      r.business_success += b.success;
      r.approvals_requested += i.approvalsRequested as number;
      for (const [reason, n] of Object.entries(i.policyBlocks as Record<string, number>)) {
        r.policy_blocks += n;
        r.block_reasons[reason] = (r.block_reasons[reason] ?? 0) + n;
      }
      r.imported_days = (r.imported_days ?? 0) + 1;
    } else if (sk.startsWith('OUTCOME#')) {
      const r = get(i.agentId as string, i.businessUnitId as string, i.stage as Stage);
      r.business_verified++;
      if (i.success === true) r.business_success++;
    }
  }
  const usage = await queryAll(ctx.store, 'ledger', { index: 'gsi1', pk: `DAY#${day}` }, 100_000);
  for (const u of usage) {
    const r = get(u.agentId as string, u.businessUnitId as string, u.stage as Stage);
    const calls = typeof u.calls === 'number' ? u.calls : 1;
    r.model_calls += calls;
    r.input_tokens += u.inputTokens as number;
    r.output_tokens += u.outputTokens as number;
    r.cache_read_tokens += u.cacheReadTokens as number;
    r.cache_write_tokens += u.cacheWriteTokens as number;
    r.model_cost_micro_usd += u.costMicroUsd as number;
    if (u.costIncomplete) r.cost_incomplete_events++;
    if (u.tokensSource === 'synthetic') r.synthetic_calls += calls;
    const b = u.latencyBucket as number;
    if (Number.isInteger(b) && b >= 0 && b < r.latency_buckets.length) r.latency_buckets[b]! += calls;
    const m = (r.by_model[u.modelRef as string] ??= { calls: 0, tokens: 0, cost_micro_usd: 0 });
    m.calls += calls;
    m.tokens += (u.inputTokens as number) + (u.outputTokens as number) + (u.cacheReadTokens as number) + (u.cacheWriteTokens as number);
    m.cost_micro_usd += u.costMicroUsd as number;
  }
  void runsWithActions;
  return [...rollups.values()];
}

export async function writeRollups(ctx: AppContext, day: string, rollups: DailyRollup[]): Promise<void> {
  for (const r of rollups) {
    await ctx.store.put('aggregates', { pk: `ROLLUP#${day}`, sk: `${r.agentId}#${r.stage}`, ...r, computedAt: ctx.clock.now().toISOString() });
  }
}

/** Scheduled aggregation (~5 minutes): recompute today and yesterday, then update the watermark. */
export async function runAggregation(ctx: AppContext, days = 2): Promise<{ days: string[]; rollups: number }> {
  const now = ctx.clock.now();
  const list: string[] = [];
  let count = 0;
  for (let i = 0; i < days; i++) {
    const day = utcDay(new Date(now.getTime() - i * 86400000));
    const rollups = await computeDay(ctx, day);
    await writeRollups(ctx, day, rollups);
    list.push(day);
    count += rollups.length;
  }
  await ctx.store.put('aggregates', { pk: 'WATERMARK', sk: 'META', computedAt: now.toISOString(), watermark: now.toISOString(), days: list });
  return { days: list, rollups: count };
}

/** Reconciliation check: rollup cost totals must equal the usage ledger. */
export async function reconcileDay(ctx: AppContext, day: string): Promise<{ ledgerMicroUsd: number; rollupMicroUsd: number; ledgerTokens: number; rollupTokens: number; consistent: boolean }> {
  const usage = await queryAll(ctx.store, 'ledger', { index: 'gsi1', pk: `DAY#${day}` }, 100_000);
  const rollups = (await queryAll(ctx.store, 'aggregates', { pk: `ROLLUP#${day}` }, 10_000)) as unknown as DailyRollup[];
  const ledgerMicroUsd = usage.reduce((a, u) => a + (u.costMicroUsd as number), 0);
  const ledgerTokens = usage.reduce((a, u) => a + (u.inputTokens as number) + (u.outputTokens as number), 0);
  const rollupMicroUsd = rollups.reduce((a, r) => a + r.model_cost_micro_usd, 0);
  const rollupTokens = rollups.reduce((a, r) => a + r.input_tokens + r.output_tokens, 0);
  return { ledgerMicroUsd, rollupMicroUsd, ledgerTokens, rollupTokens, consistent: ledgerMicroUsd === rollupMicroUsd && ledgerTokens === rollupTokens };
}

export function presetRange(preset: DatePreset, now: Date): { from: string; to: string } {
  const today = utcDay(now);
  const back = (n: number) => utcDay(new Date(now.getTime() - n * 86400000));
  switch (preset) {
    case 'last_7_days':
      return { from: back(6), to: today };
    case 'last_30_days':
      return { from: back(29), to: today };
    case 'last_90_days':
      return { from: back(89), to: today };
    case 'month_to_date':
      return { from: `${utcMonth(now)}-01`, to: today };
    case 'previous_month': {
      const first = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
      const last = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 0));
      return { from: utcDay(first), to: utcDay(last) };
    }
  }
}

/** Reporting scope. Every reported dataset is per agent, so agent visibility is the single scope rule. */
export interface ReportScope {
  agentVisible: (a: Pick<AgentItem, 'businessUnitId' | 'businessOwnerUserId' | 'technicalOwnerUserId'>) => boolean;
}

export async function loadMetricInputs(ctx: AppContext, range: { from: string; to: string }, stage: 'production' | 'sandbox' | 'combined', scope: ReportScope, filter: { agentId?: string } = {}): Promise<{ input: MetricInputs; agents: AgentItem[]; computedAt?: string }> {
  const start = new Date(`${range.from}T00:00:00Z`).getTime();
  const end = new Date(`${range.to}T00:00:00Z`).getTime();
  if (!(end >= start) || end - start > 366 * 86400000) throw invalid('date range must be at most 366 days');
  const rollups: DailyRollup[] = [];
  for (let t = start; t <= end; t += 86400000) {
    const items = (await queryAll(ctx.store, 'aggregates', { pk: `ROLLUP#${utcDay(new Date(t))}` }, 10_000)) as unknown as DailyRollup[];
    rollups.push(...items);
  }
  const agents = (await listAgentItems(ctx)).filter((a) => scope.agentVisible(a) && (!filter.agentId || a.agentId === filter.agentId));
  const visible = new Set(agents.map((a) => a.agentId));
  const scoped = rollups.filter((r) => visible.has(r.agentId) && (stage === 'combined' || r.stage === stage));
  const benefits: BenefitRecord[] = (await listBenefits(ctx)).filter((b) => visible.has(b.agentId) && b.periodEnd >= range.from && b.periodStart <= range.to);
  const budgets = (await budgetSnapshot(ctx, utcMonth(ctx.clock.now()))).filter((b) => visible.has(b.agentId) && (stage === 'combined' || b.stage === stage));
  const pending = (await queryAll(ctx.store, 'approvals', { index: 'gsi1', pk: 'PENDING' }, 2000)).filter((a) => visible.has(a.agentId as string)).map((a) => ({ businessUnitId: a.businessUnitId as string }));
  const coverage = await Promise.all(agents.map((a) => computeCoverage(ctx, a)));
  const wm = await ctx.store.get('aggregates', 'WATERMARK', 'META');
  return {
    agents,
    computedAt: wm?.computedAt as string | undefined,
    input: {
      rollups: scoped,
      benefits,
      budgets,
      pendingApprovals: pending,
      agents: agents.map((a, i) => ({
        agentId: a.agentId,
        businessUnitId: a.businessUnitId,
        state: a.state,
        hasActiveRelease: Boolean(a.activeReleaseId),
        hasOwners: Boolean(a.businessOwnerUserId && a.technicalOwnerUserId),
        coverage: coverage[i]!.overall,
      })),
    },
  };
}

function describe(v: MetricValue): string {
  const def = metricDefinition(v.metric);
  const label = def?.label ?? v.metric;
  if (v.value === null) return `${label}: N/A`;
  const val = v.unit === 'micro_usd' ? formatUsd(v.value) : v.unit === 'percent' ? `${v.value}%` : `${v.value}`;
  return `${label}: ${val}${v.complete ? '' : ' (incomplete)'}`;
}

export async function buildDashboard(ctx: AppContext, dashboardId: string, query: { preset?: string; from?: string; to?: string; stage?: string }, scope: ReportScope): Promise<DashboardResponse> {
  const config = await loadActiveConfig(ctx);
  const doc = config.dashboard(dashboardId);
  if (!doc) throw notFound('dashboard');
  const preset = (query.preset ?? doc.period) as DatePreset;
  if (!DATE_PRESETS.includes(preset) && !(query.from && query.to)) throw invalid('unknown date preset');
  const stage = (query.stage ?? doc.stage) as 'production' | 'sandbox' | 'combined';
  if (!['production', 'sandbox', 'combined'].includes(stage)) throw invalid('stage must be production, sandbox or combined');
  const DATE = /^\d{4}-\d{2}-\d{2}$/;
  const range = query.from && query.to ? (DATE.test(query.from) && DATE.test(query.to) ? { from: query.from, to: query.to } : (() => { throw invalid('from/to must be YYYY-MM-DD'); })()) : presetRange(preset, ctx.clock.now());
  const { input, computedAt } = await loadMetricInputs(ctx, range, stage, scope);
  const widgets: DashboardWidgetData[] = doc.widgets.map((w) => {
    const metrics = w.metric ? [w.metric] : w.metrics ?? [];
    const title = w.title ?? metrics.map((m) => metricDefinition(m)?.label ?? m).join(', ');
    if (w.type === 'kpi') {
      const v = computeMetric(metrics[0]!, input);
      return { type: 'kpi', title, metrics, values: [v], alternativeText: describe(v) };
    }
    const series = computeGrouped(metrics, w.groupBy as GroupBy, input, w.limit ?? 50).map((s) => ({ key: s.key, label: s.key, values: s.values }));
    const alt = series.length === 0 ? `${title}: no data for this period` : `${title}: ${series.slice(0, 10).map((s) => `${s.label} — ${s.values.map(describe).join('; ')}`).join(' | ')}`;
    return { type: w.type, title, metrics, groupBy: w.groupBy, series, alternativeText: alt };
  });
  const costComplete = input.rollups.every((r) => r.cost_incomplete_events === 0);
  const notes: string[] = ['Costs are estimates from gateway usage × configured prices and are not an AWS bill unless reconciled.'];
  if (!costComplete) notes.push('Some usage has unknown pricing; cost totals are incomplete.');
  if (input.rollups.some((r) => r.synthetic_calls > 0)) notes.push('Includes synthetic model calls (no real inference; any costs shown are simulated).');
  if (input.rollups.some((r) => (r.imported_days ?? 0) > 0)) notes.push('Includes imported historical daily summaries (source labelled); per-run detail is not available for imported days.');
  notes.push('Agent-reported business outcomes are self-reported unless independently verified.');
  const stale = !computedAt || ctx.clock.now().getTime() - Date.parse(computedAt) > 15 * 60_000;
  return {
    dashboardId,
    title: doc.title ?? dashboardId,
    stage,
    period: { ...range, preset: query.from ? 'custom' : preset },
    widgets,
    freshness: { computedAt, stale, watermark: computedAt },
    completeness: { costComplete, benefitDataAvailable: input.benefits.some((b) => b.state === 'validated'), notes },
    demo: config.deployment.demoMode,
  };
}

export async function metricDrilldown(ctx: AppContext, metric: string, query: { groupBy?: string; preset?: string; stage?: string }, scope: ReportScope) {
  if (!METRIC_IDS.includes(metric)) throw notFound('metric');
  const def = metricDefinition(metric)!;
  const groupBy = (query.groupBy ?? 'agent') as GroupBy;
  if (!def.groupable.includes(groupBy)) throw invalid(`metric cannot be grouped by ${groupBy}`);
  const preset = (query.preset ?? 'last_30_days') as DatePreset;
  if (!DATE_PRESETS.includes(preset)) throw invalid('unknown preset');
  const stage = (query.stage ?? 'production') as 'production' | 'sandbox' | 'combined';
  const range = presetRange(preset, ctx.clock.now());
  const { input } = await loadMetricInputs(ctx, range, stage, scope);
  return { metric: def, groupBy, period: range, stage, total: computeMetric(metric, input), series: computeGrouped([metric], groupBy, input, 200) };
}

export function dashboardCsv(d: DashboardResponse): string {
  const rows: unknown[][] = [['dashboard', 'widget', 'group', 'metric', 'value', 'unit', 'complete', 'period_from', 'period_to', 'stage']];
  for (const w of d.widgets) {
    for (const v of w.values ?? []) rows.push([d.dashboardId, w.title, '', v.metric, v.value ?? 'N/A', v.unit, v.complete, d.period.from, d.period.to, d.stage]);
    for (const s of w.series ?? []) for (const v of s.values) rows.push([d.dashboardId, w.title, s.label, v.metric, v.value ?? 'N/A', v.unit, v.complete, d.period.from, d.period.to, d.stage]);
  }
  return toCsv(rows);
}
