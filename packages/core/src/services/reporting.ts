// SPDX-License-Identifier: Apache-2.0
// The four executive views and their drill-downs, computed on request from the register, the monthly activity
// records and the benefit ledger. Reporting periods are whole UTC calendar months. No arbitrary queries.
import { DASHBOARDS, DATE_PRESETS, GROUP_BY, METRIC_IDS, USE_CASE_TYPE_LABELS, metricDefinition, type DashboardResponse, type DashboardRole, type DashboardWidgetData, type DatePreset, type GroupBy, type MetricValue, type UseCaseType } from '@acp/contracts';
import { computeGrouped, computeMetric, formatMoney, toCsv, type MetricInputs } from '@acp/metrics';
import type { AppContext } from '../ports';
import { invalid, notFound } from '../errors';
import { utcMonth } from '../ids';
import { listRange, monthsBefore } from './activity';
import { notices as agentNotices } from './agents';
import { listBenefits } from './benefits';
import { budgetSnapshots } from './budgets';
import { loadActiveConfig } from './config';
import { agentsInView, listApprovalRecords, listUseCaseItems, summariseWith } from './registry';
import { enabledRules, handlesSensitiveData } from './rules';

/** The months a preset covers, inclusive, as of `now`. */
export function presetRange(preset: DatePreset, now: Date): { from: string; to: string } {
  const month = utcMonth(now);
  switch (preset) {
    case 'this_month':
      return { from: month, to: month };
    case 'last_month':
      return { from: monthsBefore(month, 1), to: monthsBefore(month, 1) };
    case 'last_3_months':
      return { from: monthsBefore(month, 2), to: month };
    case 'last_6_months':
      return { from: monthsBefore(month, 5), to: month };
    case 'last_12_months':
      return { from: monthsBefore(month, 11), to: month };
    case 'year_to_date':
      return { from: `${month.slice(0, 4)}-01`, to: month };
  }
}

const presetOf = (value: string | undefined, fallback: DatePreset): DatePreset => {
  const preset = (value ?? fallback) as DatePreset;
  if (!DATE_PRESETS.includes(preset)) throw invalid(`period must be one of ${DATE_PRESETS.join(', ')}`);
  return preset;
};

interface Loaded {
  input: MetricInputs;
  currency: string;
  /** Display names for series keys. */
  labels: { use_case: Map<string, string>; business_unit: Map<string, string> };
  /** Use cases linked to an agent in a simulated AWS account (the demo). They are never passed off as connected. */
  simulatedLinks: number;
}

async function load(ctx: AppContext, range: { from: string; to: string }): Promise<Loaded> {
  const thisMonth = utcMonth(ctx.clock.now());
  const [config, items, approvals, recorded, allBenefits, agents] = await Promise.all([
    loadActiveConfig(ctx),
    listUseCaseItems(ctx),
    listApprovalRecords(ctx),
    // One read covers the period and the current month (budgets always compare with the current month).
    listRange(ctx, range.from < thisMonth ? range.from : thisMonth, range.to > thisMonth ? range.to : thisMonth),
    listBenefits(ctx),
    agentsInView(ctx),
  ]);
  const summaries = summariseWith(items, { rules: enabledRules(config.rules), approvals, now: ctx.clock.now(), agents });
  const budgets = budgetSnapshots(config.budgets, items, recorded.filter((r) => r.month === thisMonth));
  return {
    currency: config.organisation.currency,
    labels: { use_case: new Map(items.map((u) => [u.useCaseId, u.name])), business_unit: new Map(config.organisation.businessUnits.map((b) => [b.id, b.name])) },
    simulatedLinks: summaries.filter((u) => u.awsAgent?.simulated).length,
    input: {
      useCases: summaries.map((s) => ({
        useCaseId: s.useCaseId,
        businessUnitId: s.businessUnitId,
        provider: s.provider,
        type: s.type,
        risk: s.risk,
        state: s.state,
        hasOwner: Boolean(s.ownerEmail),
        coverage: s.coverage,
        approval: s.approval,
        sensitiveData: handlesSensitiveData(s),
        flagged: s.flags.some((f) => !f.exception),
        reviewDue: s.reviewDue,
      })),
      activity: recorded.filter((r) => r.month >= range.from && r.month <= range.to),
      // A benefit counts in the period its own period starts in.
      benefits: allBenefits.filter((b) => b.periodStart.slice(0, 7) >= range.from && b.periodStart.slice(0, 7) <= range.to),
      budgets: budgets.useCases,
      organisationBudget: budgets.organisation,
    },
  };
}

const capitalise = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
function labelFor(groupBy: GroupBy, key: string, labels: Loaded['labels']): string {
  if (groupBy === 'use_case' || groupBy === 'business_unit') return labels[groupBy].get(key) ?? key;
  if (groupBy === 'type') return USE_CASE_TYPE_LABELS[key as UseCaseType] ?? key;
  if (groupBy === 'risk') return capitalise(key);
  return key;
}

function describe(v: MetricValue, currency: string): string {
  const label = metricDefinition(v.metric)?.label ?? v.metric;
  if (v.value === null) return `${label}: N/A`;
  const val = v.unit === 'money' ? formatMoney(v.value, currency) : v.unit === 'percent' ? `${v.value}%` : `${v.value}`;
  return `${label}: ${val}`;
}

export async function buildDashboard(ctx: AppContext, role: DashboardRole, query: { period?: string }): Promise<DashboardResponse> {
  const def = DASHBOARDS[role];
  if (!def) throw notFound('dashboard');
  const preset = presetOf(query.period, def.period);
  const range = presetRange(preset, ctx.clock.now());
  const { input, currency, labels, simulatedLinks } = await load(ctx, range);
  const widgets: DashboardWidgetData[] = def.widgets.map((w) => {
    if (w.type === 'kpi') {
      const v = computeMetric(w.metrics[0]!, input);
      return { type: 'kpi', title: w.title, metrics: w.metrics, values: [v], alternativeText: describe(v, currency) };
    }
    const series = computeGrouped(w.metrics, w.groupBy!, input, w.limit ?? 50).map((s) => ({ key: s.key, label: labelFor(w.groupBy!, s.key, labels), values: s.values }));
    const alt = series.length === 0 ? `${w.title}: nothing recorded for this period` : `${w.title}: ${series.slice(0, 10).map((s) => `${s.label} — ${s.values.map((v) => describe(v, currency)).join('; ')}`).join(' | ')}`;
    return { type: w.type, title: w.title, metrics: w.metrics, groupBy: w.groupBy, series, alternativeText: alt };
  });
  const fromAws = input.activity.filter((r) => r.source === 'aws').length;
  const simulated = input.activity.some((r) => r.source === 'simulated-aws');
  const notes: string[] = [
    fromAws > 0
      ? `Usage and cost are as recorded month by month. ${fromAws} monthly figure${fromAws === 1 ? '' : 's'} of uses ${fromAws === 1 ? 'was' : 'were'} read from AWS for linked agents; everything else, and all cost, was entered by people. Nothing is reconciled to a bill.`
      : 'Usage and cost are as recorded by people in this workspace, month by month. Nothing is read from a provider or reconciled to a bill.',
  ];
  if (simulated) notes.push('Some figures are simulated AWS readings: nothing was read from AWS.');
  if (simulatedLinks > 0) notes.push(`Connected coverage counts ${simulatedLinks} use case${simulatedLinks === 1 ? '' : 's'} linked to a simulated AWS agent. Nothing here is connected to a real tool.`);
  const recordedFor = new Set(input.activity.map((r) => r.useCaseId));
  const silent = input.useCases.filter((u) => u.state === 'live' && !recordedFor.has(u.useCaseId)).length;
  if (silent > 0) notes.push(`${silent} live use case${silent === 1 ? ' has' : 's have'} no usage or cost recorded in this period, so totals understate them.`);
  if (input.activity.some((r) => r.source === 'synthetic-demo')) notes.push('Includes synthetic demonstration data.');
  notes.push('Benefits count once Finance has validated them; claimed benefits are shown separately.');
  return {
    dashboardId: def.id,
    title: def.title,
    question: def.question,
    period: { ...range, preset },
    currency: currency as DashboardResponse['currency'],
    widgets,
    completeness: { benefitDataAvailable: input.benefits.some((b) => b.state === 'validated' || b.state === 'realised'), notes },
    // The IT lead keeps the register, so their view says what the connection to AWS found that needs a person.
    ...(role === 'cto' ? { notices: await agentNotices(ctx) } : {}),
    demo: ctx.installation.demo === true,
  };
}

export async function metricDrilldown(ctx: AppContext, metric: string, query: { groupBy?: string; period?: string }) {
  if (!METRIC_IDS.includes(metric)) throw notFound('metric');
  const def = metricDefinition(metric)!;
  const groupBy = (query.groupBy ?? def.groupable[0] ?? 'use_case') as GroupBy;
  if (!GROUP_BY.includes(groupBy) || !def.groupable.includes(groupBy)) throw invalid(def.groupable.length ? `this metric can be grouped by ${def.groupable.join(', ')}` : 'this metric cannot be broken down');
  const preset = presetOf(query.period, 'last_6_months');
  const range = presetRange(preset, ctx.clock.now());
  const { input, currency, labels } = await load(ctx, range);
  return {
    metric: def,
    groupBy,
    period: { ...range, preset },
    currency,
    total: computeMetric(metric, input),
    series: computeGrouped([metric], groupBy, input, 200).map((s) => ({ key: s.key, label: labelFor(groupBy, s.key, labels), values: s.values })),
  };
}

export function dashboardCsv(d: DashboardResponse): string {
  const rows: unknown[][] = [['view', 'widget', 'group', 'metric', 'value', 'unit', 'currency', 'period_from', 'period_to']];
  const row = (title: string, group: string, v: MetricValue) => rows.push([d.dashboardId, title, group, v.metric, v.value ?? 'N/A', v.unit, v.unit === 'money' ? d.currency : '', d.period.from, d.period.to]);
  for (const w of d.widgets) {
    for (const v of w.values ?? []) row(w.title, '', v);
    for (const s of w.series ?? []) for (const v of s.values) row(w.title, s.label, v);
  }
  return toCsv(rows);
}
