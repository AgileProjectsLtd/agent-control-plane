// SPDX-License-Identifier: Apache-2.0
// The four executive views, the drill-down and the CSV export, against a small organisation whose every figure
// is worked out by hand below. The clock is fixed at 2 December 2026, so "this month" is 2026-12.
import { beforeAll, describe, expect, it } from 'vitest';
import { DASHBOARDS, DASHBOARD_ROLES, type DashboardResponse, type DashboardWidgetData } from '@acp/contracts';
import * as activity from '../src/services/activity';
import { dashboardCsv, presetRange } from '../src/services/reporting';
import { assessed, benefitBody, live, ok, organisation, pathOf, refused, register, requestApproval, tick, type Org } from './domain-fixtures';

const AUD = 1_000_000;

/**
 * Wattlebrook Veterinary Group on 2 December 2026.
 *
 * Use cases (business unit, provider, kind, risk):
 *   visit-notes      operations, Microsoft, assistant, high, health data: approved and live
 *   roster-helper   whole organisation, Example Provider, agent, low: in use without approval, now paused
 *   public-chatbot  operations, Chat Example, public tool, medium, personal data, no owner: in use without approval
 *   idea-one        whole organisation, Microsoft, built for us, low: an idea, last confirmed in May
 *   pending-one     whole organisation, Example Provider, embedded feature, critical: assessed, waiting for approval
 *   old-tool        whole organisation, Old Vendor, assistant: retired, with one month of figures
 *
 * Recorded months (uses, people, cost in AUD):
 *   visit-notes      2026-06: 999, -, 999   2026-10: 100, 20, 300   2026-11: 200, 25, 400   2026-12: 50, 30, 250
 *   roster-helper   2026-11: 1000, -, 100  2026-12: 10, -, 900
 *   old-tool        2026-08: 5, 2, 50
 *
 * Benefits (period start, AUD):
 *   visit-notes      2026-11 avoided cost 2,000 validated; 2026-10 40 hours released, converted to 500 by Finance;
 *                   2026-11 avoided cost 100 validated and realised; 2026-05 avoided cost 9,999 validated
 *   roster-helper   2026-12 avoided cost 750 claimed; 2026-11 avoided cost 333 rejected
 *
 * Limits: organisation 5,000 a month; each use case 500 unless it has its own; visit-notes 1,000.
 */
async function wattlebrook(): Promise<Org> {
  const org = await organisation();
  ok(await org.as('admin').put('/api/v1/organisation', { businessUnits: [{ id: 'whole-organisation', name: 'Whole organisation' }, { id: 'operations', name: 'Operations' }] }));
  await live(org, { name: 'Visit notes', businessUnitId: 'operations', provider: 'Microsoft', type: 'assistant', risk: 'high', dataCategories: ['health'] });
  await register(org, { name: 'Roster helper', provider: 'Example Provider', type: 'agent', risk: 'low', ownerEmail: 'other-owner@example.org' }, { alreadyInUse: true });
  ok(await org.as('cto').post(pathOf('roster-helper', '/pause'), { reason: 'Rostering rules under review' }));
  await register(org, { name: 'Public chatbot', businessUnitId: 'operations', provider: 'Chat Example', type: 'public_tool', risk: 'medium', dataCategories: ['personal'], ownerEmail: undefined, ownerName: undefined }, { alreadyInUse: true });
  await register(org, { name: 'Idea one', provider: 'Microsoft', type: 'custom_solution', risk: 'low' });
  const idea = (await org.ctx.store.get('registry', 'USECASE#idea-one', 'META'))!;
  await org.ctx.store.put('registry', { ...idea, lastReviewedAt: '2026-05-01T00:00:00.000Z' });
  const pending = await assessed(org, { name: 'Pending one', provider: 'Example Provider', type: 'embedded_feature', risk: 'critical' });
  await requestApproval(org, pending.useCaseId);
  await register(org, { name: 'Old tool', provider: 'Old Vendor', type: 'assistant' }, { alreadyInUse: true });

  const month = (id: string, m: string, uses: number, activeUsers: number | null, cost: number) => org.as('cfo').put(pathOf(id, `/activity/${m}`), { uses, activeUsers, costMicros: cost * AUD }).then((r) => ok(r));
  await month('visit-notes', '2026-06', 999, null, 999);
  await month('visit-notes', '2026-10', 100, 20, 300);
  await month('visit-notes', '2026-11', 200, 25, 400);
  await month('visit-notes', '2026-12', 50, 30, 250);
  await month('roster-helper', '2026-11', 1000, null, 100);
  await month('roster-helper', '2026-12', 10, null, 900);
  await month('old-tool', '2026-08', 5, 2, 50);
  ok(await org.as('cto').post(pathOf('old-tool', '/retire')));

  const claim = async (who: string, id: string, ref: string, extra: Record<string, unknown>) => ok(await org.as(who).post(pathOf(id, '/benefits'), benefitBody(ref, extra)), 201).benefitId as string;
  const validate = async (benefitId: string, body: Record<string, unknown> = { decision: 'approve' }) => ok(await org.as('cfo').post(`/api/v1/benefits/${benefitId}/validate`, body));
  await validate(await claim('owner', 'visit-notes', 'wn-nov', { quantity: 10, unitValueMicros: 200 * AUD }));
  await validate(await claim('owner', 'visit-notes', 'wn-hours', { type: 'capacity_released', periodStart: '2026-10-01', periodEnd: '2026-10-31', quantity: 40, unit: 'hours', unitValueMicros: null }), { decision: 'approve', convertedAmountMicros: 500 * AUD });
  const realised = await claim('owner', 'visit-notes', 'wn-realised', { quantity: 1, unitValueMicros: 100 * AUD });
  await validate(realised);
  ok(await org.as('cfo').post(`/api/v1/benefits/${realised}/realise`, {}));
  await validate(await claim('owner', 'visit-notes', 'wn-may', { periodStart: '2026-05-01', periodEnd: '2026-05-31', quantity: 1, unitValueMicros: 9_999 * AUD }));
  await claim('other-owner', 'roster-helper', 'rh-dec', { periodStart: '2026-12-01', periodEnd: '2026-12-31', quantity: 1, unitValueMicros: 750 * AUD });
  await validate(await claim('other-owner', 'roster-helper', 'rh-rejected', { quantity: 1, unitValueMicros: 333 * AUD }), { decision: 'reject', comment: 'No evidence' });

  ok(await org.as('cfo').put('/api/v1/budgets', { organisationMonthlyLimitMicros: 5_000 * AUD, defaultUseCaseMonthlyLimitMicros: 500 * AUD, useCases: [{ useCaseId: 'visit-notes', monthlyLimitMicros: 1_000 * AUD }] }));
  return org;
}

const widget = (d: DashboardResponse, title: string): DashboardWidgetData => {
  const w = d.widgets.find((x) => x.title === title);
  if (!w) throw new Error(`no widget called ${title}`);
  return w;
};
const kpi = (d: DashboardResponse, title: string) => widget(d, title).values![0]!.value;
const kpis = (d: DashboardResponse) => Object.fromEntries(d.widgets.filter((w) => w.type === 'kpi').map((w) => [w.title, w.values![0]!.value]));
const table = (d: DashboardResponse, title: string) => widget(d, title).series!.map((s) => [s.label, ...s.values.map((v) => v.value)]);

const NOTE_RECORDED = 'Usage and cost are as recorded by people in this workspace, month by month. Nothing is read from a provider or reconciled to a bill.';
const NOTE_BENEFITS = 'Benefits count once Finance has validated them; claimed benefits are shown separately.';

describe('the executive views', () => {
  let org: Org;
  const view = async (role: string, query = ''): Promise<DashboardResponse> => ok(await org.as(role).get(`/api/v1/dashboards/${role}${query}`));
  beforeAll(async () => {
    org = await wattlebrook();
  });

  it('every view says what it covers and what its figures are based on', async () => {
    for (const role of DASHBOARD_ROLES) {
      const d = await view(role);
      expect(d).toMatchObject({ dashboardId: role, title: DASHBOARDS[role].title, question: DASHBOARDS[role].question, period: { from: '2026-07', to: '2026-12', preset: 'last_6_months' }, currency: 'AUD', demo: false });
      expect(d.completeness).toEqual({ benefitDataAvailable: true, notes: [NOTE_RECORDED, '1 live use case has no usage or cost recorded in this period, so totals understate them.', NOTE_BENEFITS] });
      expect(d.widgets.map((w) => [w.type, w.title])).toEqual(DASHBOARDS[role].widgets.map((w) => [w.type, w.title]));
      for (const w of d.widgets) expect(w.alternativeText.startsWith(`${w.title}: `) || w.type === 'kpi', w.title).toBe(true);
    }
  });

  it('Chief executive: what we use, who uses it and whether it pays its way', async () => {
    const d = await view('ceo');
    expect(kpis(d)).toEqual({ 'Use cases': 5, Live: 2, 'People using AI': 32, 'AI cost': 2_000 * AUD, 'Validated benefit': 2_600 * AUD });
    expect(widget(d, 'People using AI').values![0]!.note).toBe('reported for 2 use cases; a person using two counts twice');
    expect(widget(d, 'AI cost').values![0]!.note).toBe('as recorded; not reconciled to a provider bill');
    expect(table(d, 'Use cases by business unit')).toEqual([['Whole organisation', 3], ['Operations', 2]]);
    expect(table(d, 'Cost and validated benefit by month')).toEqual([
      ['2026-08', 50 * AUD, null],
      ['2026-10', 300 * AUD, 500 * AUD],
      ['2026-11', 500 * AUD, 2_100 * AUD],
      ['2026-12', 1_150 * AUD, null],
    ]);
    expect(table(d, 'Cost and value by use case')).toEqual([
      ['Roster helper', 1_000 * AUD, 1010, 750 * AUD, null],
      ['Visit notes', 950 * AUD, 350, 0, 2_600 * AUD],
      ['Old tool', 50 * AUD, 5, 0, null],
      ['Idea one', 0, 0, 0, null],
      ['Pending one', 0, 0, 0, null],
      ['Public chatbot', 0, 0, 0, null],
    ]);
    expect(widget(d, 'AI cost').alternativeText).toBe('AI cost: A$2,000.00');
    expect(widget(d, 'Use cases').alternativeText).toBe('Use cases: 5');
    expect(widget(d, 'Use cases by business unit').alternativeText).toBe('Use cases by business unit: Whole organisation — Use cases: 3 | Operations — Use cases: 2');
    expect(widget(d, 'Cost and validated benefit by month').alternativeText).toContain('2026-08 — AI cost: A$50.00; Validated benefit: N/A | 2026-10 — AI cost: A$300.00; Validated benefit: A$500.00');
  });

  it('Finance lead: cost, budget and confirmed benefit', async () => {
    const d = await view('cfo');
    // Budget: 1,150 recorded this month of the organisation's 5,000 = 23%. Net: 2,600 − 2,000.
    expect(kpis(d)).toEqual({ 'AI cost': 2_000 * AUD, 'Budget used this month': 23, 'Over budget this month': 1, 'Validated benefit': 2_600 * AUD, 'Net benefit': 600 * AUD });
    expect(table(d, 'AI cost by month')).toEqual([['2026-08', 50 * AUD], ['2026-10', 300 * AUD], ['2026-11', 500 * AUD], ['2026-12', 1_150 * AUD]]);
    expect(table(d, 'AI cost by provider')).toEqual([['Example Provider', 1_000 * AUD], ['Microsoft', 950 * AUD], ['Old Vendor', 50 * AUD], ['Chat Example', 0]]);
    // roster-helper: 900 of the default 500. visit-notes: 250 of its own 1,000.
    expect(table(d, 'Budget used this month by use case')).toEqual([['Roster helper', 180], ['Visit notes', 25], ['Idea one', 0], ['Pending one', 0], ['Public chatbot', 0]]);
    // visit-notes return: (2,600 − 950) / 950 = 173.68%.
    expect(table(d, 'Benefits by use case')).toEqual([
      ['Roster helper', 750 * AUD, null, null, null],
      ['Idea one', 0, null, null, null],
      ['Pending one', 0, null, null, null],
      ['Public chatbot', 0, null, null, null],
      ['Visit notes', 0, 2_600 * AUD, 100 * AUD, 173.68],
    ]);
    expect(widget(d, 'Budget used this month').alternativeText).toBe('Budget used this month: 23%');
    expect(widget(d, 'Net benefit').alternativeText).toBe('Net benefit: A$600.00');
  });

  it('keeps the cost of a use case that has since been retired in every breakdown, so they add up to the total', async () => {
    const d = await view('cfo');
    const byProvider = table(d, 'AI cost by provider');
    expect(byProvider.find(([label]) => label === 'Old Vendor')).toEqual(['Old Vendor', 50 * AUD]);
    expect(byProvider.reduce((n, [, cost]) => n + ((cost as number | null) ?? 0), 0)).toBe(kpi(d, 'AI cost'));
    // In a count of what is in the register today it does not appear.
    expect(table(await view('cto'), 'Use cases by provider').map(([label]) => label)).not.toContain('Old Vendor');
  });

  it('IT lead: what is in the register and what needs attention', async () => {
    const d = await view('cto');
    expect(kpis(d)).toEqual({ 'Use cases': 5, 'In the pipeline': 2, Paused: 1, 'Due for review': 1, 'Connected coverage': 0 });
    expect(widget(d, 'Connected coverage').values![0]!.note).toBe('of what has been registered here, not of everything in use');
    expect(table(d, 'Use cases by provider')).toEqual([['Example Provider', 2], ['Microsoft', 2], ['Chat Example', 1]]);
    expect(table(d, 'Use cases by kind')).toEqual([['Agent that acts on its own', 1], ['Licensed assistant', 1], ['Built for us', 1], ['AI feature inside an application', 1], ['Public AI tool', 1]]);
    expect(table(d, 'Uses by month')).toEqual([['2026-08', 5], ['2026-10', 100], ['2026-11', 1200], ['2026-12', 60]]);
    // Cost per use: 1,000 / 1010 and 950 / 350, in millionths of a dollar.
    expect(table(d, 'Usage and cost by use case')).toEqual([
      ['Roster helper', 1010, null, 1_000 * AUD, 990_099],
      ['Visit notes', 350, 30, 950 * AUD, 2_714_286],
      ['Old tool', 5, 2, 50 * AUD, 10 * AUD],
      ['Idea one', 0, null, 0, null],
      ['Pending one', 0, null, 0, null],
      ['Public chatbot', 0, null, 0, null],
    ]);
  });

  it('Compliance lead: owned, assessed, approved, and what breaks the rules', async () => {
    const d = await view('compliance');
    // In use without approval: roster-helper (paused) and public-chatbot. Flagged: the same two.
    expect(kpis(d)).toEqual({ 'Live without approval': 2, 'Awaiting approval': 1, 'Flagged by a rule': 2, 'Without a named owner': 1, 'Due for review': 1 });
    expect(table(d, 'Use cases by risk')).toEqual([['Low', 2], ['Critical', 1], ['High', 1], ['Medium', 1]]);
    //                                              registered, high or critical, about people, in use unapproved, flagged
    expect(table(d, 'Oversight by business unit')).toEqual([['Whole organisation', 3, 1, 0, 1, 1], ['Operations', 2, 1, 2, 1, 1]]);
  });

  it('covers the months each period names; budget figures are always for the current month', async () => {
    const expected: Record<string, { from: string; to: string; cost: number; validated: number | null; net: number | null }> = {
      this_month: { from: '2026-12', to: '2026-12', cost: 1_150, validated: null, net: null },
      last_month: { from: '2026-11', to: '2026-11', cost: 500, validated: 2_100, net: 1_600 },
      last_3_months: { from: '2026-10', to: '2026-12', cost: 1_950, validated: 2_600, net: 650 },
      last_6_months: { from: '2026-07', to: '2026-12', cost: 2_000, validated: 2_600, net: 600 },
      last_12_months: { from: '2026-01', to: '2026-12', cost: 2_999, validated: 12_599, net: 9_600 },
      year_to_date: { from: '2026-01', to: '2026-12', cost: 2_999, validated: 12_599, net: 9_600 },
    };
    for (const [preset, e] of Object.entries(expected)) {
      const d = await view('cfo', `?period=${preset}`);
      expect(d.period, preset).toEqual({ from: e.from, to: e.to, preset });
      const money = (n: number | null) => (n === null ? null : n * AUD);
      expect(kpis(d), preset).toEqual({ 'AI cost': money(e.cost), 'Budget used this month': 23, 'Over budget this month': 1, 'Validated benefit': money(e.validated), 'Net benefit': money(e.net) });
      expect(table(d, 'Budget used this month by use case').slice(0, 2), preset).toEqual([['Roster helper', 180], ['Visit notes', 25]]);
    }
    expect(refused(await org.as('cfo').get('/api/v1/dashboards/cfo?period=forever'), 422, 'validation_failed').message).toBe('period must be one of this_month, last_month, last_3_months, last_6_months, last_12_months, year_to_date');
    refused(await org.as('cfo').get('/api/v1/dashboards/cfo?period=2026-11'), 422, 'validation_failed');
  });

  it('says so when a period has no validated benefit, and when live use cases have no figures in it', async () => {
    const d = await view('ceo', '?period=this_month');
    expect(d.completeness.benefitDataAvailable).toBe(false);
    expect(kpi(d, 'Validated benefit')).toBeNull();
    expect(widget(d, 'Validated benefit').values![0]!.note).toBe('no validated monetary benefit');
    expect(widget(d, 'Validated benefit').alternativeText).toBe('Validated benefit: N/A');
    // In August only the retired tool had figures: both live use cases are silent.
    const quiet = await org.w.as('cto', org.workspaceId).get('/api/v1/metrics/ai_cost?period=last_6_months');
    expect(quiet.status).toBe(200);
    expect((await view('cto')).completeness.notes[1]).toBe('1 live use case has no usage or cost recorded in this period, so totals understate them.');
  });

  describe('drill-down', () => {
    const metric = (path: string) => org.as('cfo').get(`/api/v1/metrics/${path}`);

    it('breaks one metric down by its first dimension over the last six months unless told otherwise', async () => {
      const d = ok(await metric('ai_cost'));
      expect(d.metric).toMatchObject({ id: 'ai_cost', label: 'AI cost', unit: 'money', aggregation: 'sum' });
      expect(d).toMatchObject({ groupBy: 'month', period: { from: '2026-07', to: '2026-12', preset: 'last_6_months' }, currency: 'AUD' });
      expect(d.total).toMatchObject({ metric: 'ai_cost', value: 2_000 * AUD, unit: 'money' });
      expect(d.series.map((s: { key: string; values: Array<{ value: number }> }) => [s.key, s.values[0]!.value])).toEqual([['2026-08', 50 * AUD], ['2026-10', 300 * AUD], ['2026-11', 500 * AUD], ['2026-12', 1_150 * AUD]]);
    });

    it('takes a dimension and a period', async () => {
      const d = ok(await metric('ai_cost?groupBy=use_case&period=this_month'));
      expect(d.period).toEqual({ from: '2026-12', to: '2026-12', preset: 'this_month' });
      expect(d.total.value).toBe(1_150 * AUD);
      expect(d.series.slice(0, 2).map((s: { key: string; label: string; values: Array<{ value: number }> }) => [s.key, s.label, s.values[0]!.value])).toEqual([['roster-helper', 'Roster helper', 900 * AUD], ['visit-notes', 'Visit notes', 250 * AUD]]);
      const byUnit = ok(await metric('uses?groupBy=business_unit&period=last_month'));
      expect(byUnit.series.map((s: { label: string; values: Array<{ value: number }> }) => [s.label, s.values[0]!.value])).toEqual([['Whole organisation', 1000], ['Operations', 200]]);
      const risk = ok(await metric('registered_use_cases'));
      expect(risk.groupBy).toBe('business_unit');
      expect(risk.total.value).toBe(5);
      const budget = ok(await metric('budget_utilisation'));
      expect(budget.groupBy).toBe('use_case');
      expect(budget.series[0]).toMatchObject({ key: 'roster-helper', values: [{ value: 180, unit: 'percent' }] });
    });

    it('refuses unknown metrics, dimensions a metric cannot be grouped by, and unknown periods', async () => {
      refused(await metric('happiness'), 404, 'not_found');
      expect(refused(await metric('ai_cost?groupBy=colour'), 422, 'validation_failed').message).toBe('this metric can be grouped by month, use_case, business_unit, provider, type, risk');
      expect(refused(await metric('registered_use_cases?groupBy=month'), 422, 'validation_failed').message).toBe('this metric can be grouped by business_unit, provider, type, risk');
      expect(refused(await metric('validated_benefit?groupBy=provider'), 422, 'validation_failed').message).toBe('this metric can be grouped by month, use_case, business_unit');
      expect(refused(await metric('use_cases_over_budget'), 422, 'validation_failed').message).toBe('this metric cannot be broken down');
      refused(await metric('ai_cost?period=all_time'), 422, 'validation_failed');
      // Nothing but a name from the dictionary is ever looked up.
      refused(await metric('__proto__'), 404, 'not_found');
      refused(await metric('constructor'), 404, 'not_found');
    });
  });

  describe('CSV export', () => {
    it('lists every figure of a view, one per line, with N/A where there is none', async () => {
      const r = await org.as('cfo').get('/api/v1/metrics-export?dashboard=cfo');
      expect(r.status).toBe(200);
      expect(r.body).toBeUndefined();
      expect(r.text.endsWith('\r\n')).toBe(true);
      const lines = r.text.trimEnd().split('\r\n');
      expect(lines[0]).toBe('view,widget,group,metric,value,unit,currency,period_from,period_to');
      expect(lines.slice(1, 6)).toEqual([
        'cfo,AI cost,,ai_cost,2000000000,money,AUD,2026-07,2026-12',
        'cfo,Budget used this month,,budget_utilisation,23,percent,,2026-07,2026-12',
        'cfo,Over budget this month,,use_cases_over_budget,1,count,,2026-07,2026-12',
        'cfo,Validated benefit,,validated_benefit,2600000000,money,AUD,2026-07,2026-12',
        'cfo,Net benefit,,net_benefit,600000000,money,AUD,2026-07,2026-12',
      ]);
      expect(lines).toContain('cfo,AI cost by month,2026-11,ai_cost,500000000,money,AUD,2026-07,2026-12');
      expect(lines).toContain('cfo,Benefits by use case,Roster helper,validated_benefit,N/A,money,AUD,2026-07,2026-12');
      expect(lines).toContain('cfo,Benefits by use case,Visit notes,return_on_cost,173.68,percent,,2026-07,2026-12');
      expect(lines).toContain('cfo,Benefits by use case,Idea one,claimed_benefit,0,money,AUD,2026-07,2026-12');
      // One line per figure: 5 KPIs, 4 months, 4 providers shown, 5 budgets, 5 use cases × 4 benefit figures.
      const d = await view('cfo');
      const figures = d.widgets.reduce((n, w) => n + (w.values?.length ?? 0) + (w.series ?? []).reduce((m, s) => m + s.values.length, 0), 0);
      expect(lines).toHaveLength(1 + figures);
      expect(dashboardCsv(d)).toBe(r.text);
    });

    it('takes the period, and is only for a view the person may see', async () => {
      const r = await org.as('cfo').get('/api/v1/metrics-export?dashboard=cfo&period=last_month');
      expect(r.text.split('\r\n')[1]).toBe('cfo,AI cost,,ai_cost,500000000,money,AUD,2026-11,2026-11');
      refused(await org.as('cfo').get('/api/v1/metrics-export?dashboard=ceo'), 403, 'forbidden');
      expect(refused(await org.as('cfo').get('/api/v1/metrics-export'), 422, 'validation_failed').message).toBe('dashboard must be one of ceo, cfo, cto, compliance');
      refused(await org.as('cfo').get('/api/v1/metrics-export?dashboard=board'), 422, 'validation_failed');
      refused(await org.as('cfo').get('/api/v1/metrics-export?dashboard=cfo&period=forever'), 422, 'validation_failed');
    });
  });
});

describe('an organisation with nothing recorded', () => {
  it('shows N/A, not zero, for what cannot be known, and 0 for what has been counted', async () => {
    const org = await organisation();
    const ceo: DashboardResponse = ok(await org.as('ceo').get('/api/v1/dashboards/ceo'));
    expect(kpis(ceo)).toEqual({ 'Use cases': 0, Live: 0, 'People using AI': null, 'AI cost': 0, 'Validated benefit': null });
    expect(widget(ceo, 'People using AI').values![0]!.note).toBe('no figures recorded');
    expect(widget(ceo, 'People using AI').alternativeText).toBe('People using AI: N/A');
    expect(widget(ceo, 'Use cases by business unit')).toMatchObject({ series: [], alternativeText: 'Use cases by business unit: nothing recorded for this period' });
    expect(ceo.completeness).toEqual({ benefitDataAvailable: false, notes: [NOTE_RECORDED, NOTE_BENEFITS] });
    const cfo: DashboardResponse = ok(await org.as('cfo').get('/api/v1/dashboards/cfo'));
    expect(kpis(cfo)).toEqual({ 'AI cost': 0, 'Budget used this month': null, 'Over budget this month': 0, 'Validated benefit': null, 'Net benefit': null });
    expect(widget(cfo, 'Net benefit').values![0]!.note).toBe('requires validated benefit');
    const cto: DashboardResponse = ok(await org.as('cto').get('/api/v1/dashboards/cto'));
    expect(kpis(cto)).toEqual({ 'Use cases': 0, 'In the pipeline': 0, Paused: 0, 'Due for review': 0, 'Connected coverage': null });
    const csv = (await org.as('cfo').get('/api/v1/metrics-export?dashboard=cfo')).text.split('\r\n');
    expect(csv).toContain('cfo,Budget used this month,,budget_utilisation,N/A,percent,,2026-07,2026-12');
    expect(csv).toContain('cfo,Net benefit,,net_benefit,N/A,money,AUD,2026-07,2026-12');
    expect(csv).toContain('cfo,AI cost,,ai_cost,0,money,AUD,2026-07,2026-12');
  });

  it('a use case with cost but no validated benefit has no return, and one with uses but no cost costs 0 per use', async () => {
    const org = await organisation();
    await register(org, { name: 'Alpha' }, { alreadyInUse: true });
    await register(org, { name: 'Bravo' }, { alreadyInUse: true });
    ok(await org.as('cfo').put(pathOf('alpha', '/activity/2026-11'), { costMicros: 80 * AUD }));
    ok(await org.as('cfo').put(pathOf('bravo', '/activity/2026-11'), { uses: 12 }));
    const cto: DashboardResponse = ok(await org.as('cto').get('/api/v1/dashboards/cto'));
    expect(table(cto, 'Usage and cost by use case')).toEqual([['Bravo', 12, null, 0, 0], ['Alpha', 0, null, 80 * AUD, null]]);
    const cfo: DashboardResponse = ok(await org.as('cfo').get('/api/v1/dashboards/cfo'));
    expect(table(cfo, 'Benefits by use case')).toEqual([['Alpha', 0, null, null, null], ['Bravo', 0, null, null, null]]);
  });
});

describe('labelling and safety', () => {
  it('marks views that include synthetic demonstration figures', async () => {
    const org = await organisation();
    const u = await register(org, {}, { alreadyInUse: true });
    await activity.putMonth(org.ctx, u.useCaseId, '2026-11', { uses: 5, costMicros: 10 * AUD, source: 'synthetic-demo' }, 'demo-seed', { allowSynthetic: true });
    const d: DashboardResponse = ok(await org.as('ceo').get('/api/v1/dashboards/ceo'));
    expect(d.completeness.notes).toEqual([NOTE_RECORDED, 'Includes synthetic demonstration data.', NOTE_BENEFITS]);
    // Outside the period the note goes, and the live use case counts as silent.
    const thisMonth: DashboardResponse = ok(await org.as('ceo').get('/api/v1/dashboards/ceo?period=this_month'));
    expect(thisMonth.completeness.notes).toEqual([NOTE_RECORDED, '1 live use case has no usage or cost recorded in this period, so totals understate them.', NOTE_BENEFITS]);
  });

  it('counts several silent live use cases in the plural', async () => {
    const org = await organisation();
    await register(org, { name: 'Alpha' }, { alreadyInUse: true });
    await register(org, { name: 'Bravo' }, { alreadyInUse: true });
    const d: DashboardResponse = ok(await org.as('ceo').get('/api/v1/dashboards/ceo'));
    expect(d.completeness.notes[1]).toBe('2 live use cases have no usage or cost recorded in this period, so totals understate them.');
  });

  it('a name that looks like a spreadsheet formula is exported as text', async () => {
    const org = await organisation();
    ok(await org.as('admin').put('/api/v1/organisation', { businessUnits: [{ id: 'whole-organisation', name: '@SUM(1+1)' }] }));
    await register(org, { id: 'formula', name: '=HYPERLINK("https://example.org/x","click")', provider: '+1 Provider, Inc.' }, { alreadyInUse: true });
    tick(org);
    ok(await org.as('cfo').put(pathOf('formula', '/activity/2026-11'), { uses: 1, costMicros: AUD }));
    const cfo = (await org.as('cfo').get('/api/v1/metrics-export?dashboard=cfo')).text;
    expect(cfo).toContain(`cfo,AI cost by provider,"'+1 Provider, Inc.",ai_cost,1000000,money,AUD,2026-07,2026-12\r\n`);
    expect(cfo).toContain(`cfo,Benefits by use case,"'=HYPERLINK(""https://example.org/x"",""click"")",claimed_benefit,0,money,AUD,2026-07,2026-12\r\n`);
    const ceo = (await org.as('ceo').get('/api/v1/metrics-export?dashboard=ceo')).text;
    expect(ceo).toContain(`ceo,Use cases by business unit,'@SUM(1+1),registered_use_cases,1,count,,2026-07,2026-12\r\n`);
    for (const line of [...cfo.split('\r\n'), ...ceo.split('\r\n')]) expect(line).not.toMatch(/(^|,)"?[=+@]/);
  });
});

describe('reporting periods', () => {
  it('are whole calendar months counted back from the current one', () => {
    const now = new Date('2026-01-15T03:00:00.000Z');
    expect(presetRange('this_month', now)).toEqual({ from: '2026-01', to: '2026-01' });
    expect(presetRange('last_month', now)).toEqual({ from: '2025-12', to: '2025-12' });
    expect(presetRange('last_3_months', now)).toEqual({ from: '2025-11', to: '2026-01' });
    expect(presetRange('last_6_months', now)).toEqual({ from: '2025-08', to: '2026-01' });
    expect(presetRange('last_12_months', now)).toEqual({ from: '2025-02', to: '2026-01' });
    expect(presetRange('year_to_date', now)).toEqual({ from: '2026-01', to: '2026-01' });
    expect(presetRange('year_to_date', new Date('2026-09-30T23:59:59.999Z'))).toEqual({ from: '2026-01', to: '2026-09' });
    // Months are UTC: the last instant of a month still belongs to it.
    expect(presetRange('this_month', new Date('2026-03-31T23:59:59.999Z'))).toEqual({ from: '2026-03', to: '2026-03' });
    expect(presetRange('last_month', new Date('2026-03-31T23:59:59.999Z'))).toEqual({ from: '2026-02', to: '2026-02' });
  });
});
