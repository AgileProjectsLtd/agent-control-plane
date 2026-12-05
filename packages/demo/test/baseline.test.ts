// SPDX-License-Identifier: Apache-2.0
// The workspace every demo visitor starts from: built through the product's services, in the states the content
// files describe, with every figure labelled as synthetic.
import { beforeAll, describe, expect, it } from 'vitest';
import { DASHBOARD_ROLES, type ApprovalRecord, type BenefitRecord, type DashboardResponse, type UseCaseSummary } from '@acp/contracts';
import {
  InMemoryBlobStore,
  InMemoryTableStore,
  activityService,
  agentService,
  approvalService,
  benefitService,
  budgetService,
  listAudit,
  registryService,
  reportingService,
  settingsService,
  silentLogger,
  workspaceService,
  type AppContext,
} from '@acp/core';
import { DemoDirectory, SYNTHETIC_ACTOR, buildBaseline, cloneBaseline, demoInstallation, profileMonths, simulatedConnection, syntheticMonth, type Baseline } from '../src/index';
import { RELEASE, START, content } from './helpers';

async function world(asOf = START) {
  const baseline = await buildBaseline(content(), RELEASE, new Date(asOf));
  const root: AppContext = { store: new InMemoryTableStore(), blobs: new InMemoryBlobStore(), clock: { now: () => new Date(asOf) }, log: silentLogger, installation: demoInstallation(RELEASE), directory: new DemoDirectory(content().people), agents: simulatedConnection(new InMemoryTableStore(), content().awsAgents) };
  await cloneBaseline(baseline, root);
  const record = (await workspaceService.getWorkspace(root, baseline.workspaceId))!;
  return { baseline, root, record, ctx: workspaceService.workspaceContext(root, record) };
}

describe('the built demo workspace', () => {
  let w: Awaited<ReturnType<typeof world>>;
  let useCases: Map<string, UseCaseSummary>;
  let approvals: ApprovalRecord[];
  let benefits: BenefitRecord[];
  beforeAll(async () => {
    w = await world();
    useCases = new Map((await registryService.summarise(w.ctx, await registryService.listUseCaseItems(w.ctx))).map((u) => [u.useCaseId, u]));
    approvals = await approvalService.listApprovals(w.ctx);
    benefits = await benefitService.listBenefits(w.ctx);
  });
  const uc = (id: string) => useCases.get(id)!;
  const flags = (id: string) => uc(id).flags.map((f) => f.ruleId);

  it('is one workspace named after the made-up organisation, with its people as members', async () => {
    expect(w.record).toMatchObject({ name: 'Wattlebrook Veterinary Group', status: 'active', createdBy: 'demo-administrator' });
    const { organisation } = await settingsService.getOrganisation(w.ctx);
    expect(organisation).toMatchObject({ name: 'Wattlebrook Veterinary Group', currency: 'AUD' });
    expect(organisation.businessUnits).toEqual(content().organisation.businessUnits);
    const members = await workspaceService.listMembers(w.root, w.record.workspaceId);
    expect(members.map((m) => [m.userId, m.email, m.roles]).sort()).toEqual(content().people.map((p) => [p.userId, p.email, p.roles]).sort());
    // The founder started with every role and handed them over: they are now only the administrator.
    expect(members.find((m) => m.userId === 'demo-administrator')!.roles).toEqual(['administrator']);
    expect((await workspaceService.listInvitations(w.root, w.record.workspaceId)).every((i) => i.status === 'accepted')).toBe(true);
    expect(await workspaceService.getSetup(w.ctx, w.root)).toMatchObject({ complete: true });
  });

  it('holds every card, stored as the product stores it', async () => {
    expect([...useCases.keys()].sort()).toEqual(content().cards.map((c) => c.card.id).sort());
    for (const { card, notes } of content().cards) {
      const item = await registryService.requireUseCase(w.ctx, card.id);
      const stored = await registryService.loadCard(w.ctx, card.id, item.cardRevision, item.cardHash);
      expect(stored.card, card.id).toMatchObject({ name: card.name, type: card.type, provider: card.provider, risk: card.risk, purpose: card.purpose, dataCategories: card.dataCategories });
      expect(stored.notes).toBe(notes);
      // Nothing in the demo is connected to a real tool. One entry is linked to an agent in a simulated AWS account.
      const simulated = content().awsAgents?.agents.some((x) => x.useCaseId === card.id) ?? false;
      expect(uc(card.id).coverage, card.id).toBe(simulated ? 'enforced' : 'declared');
      expect(uc(card.id).awsAgent?.simulated, card.id).toBe(simulated ? true : undefined);
    }
  });

  it('puts each use case in the state its story needs', () => {
    const states = Object.fromEntries([...useCases.values()].map((u) => [u.useCaseId, u.state]));
    expect(states).toEqual({
      'microsoft-365-copilot': 'live',
      'consult-notes-scribe': 'live',
      'rostering-suggestions': 'live',
      'client-enquiry-assistant': 'live',
      'invoice-matching': 'live',
      'imaging-worklist-priority': 'live',
      'lab-result-triage': 'live',
      'chatgpt-staff-use': 'live',
      'online-translation': 'live',
      'anaesthetic-risk-alerts': 'paused',
      'critical-care-early-warning': 'assessed',
      'pharmacy-stock-forecasting': 'assessed',
      'discharge-summary-drafts': 'approved',
      'staff-policy-assistant': 'idea',
      'website-chatbot-pilot': 'retired',
    });
    expect(uc('anaesthetic-risk-alerts').pausedReason).toMatch(/^Too many alerts on routine procedures/);
    expect(uc('discharge-summary-drafts')).toMatchObject({ approval: 'approved', approvalCurrent: true });
    expect(uc('staff-policy-assistant').approval).toBe('none');
  });

  it('has one use case waiting for approval, signed by IT and still waiting for Compliance and the Chief executive', () => {
    const pending = approvals.filter((a) => a.state === 'pending' && a.kind === 'use_case');
    expect(pending.map((a) => a.useCaseId)).toEqual(['critical-care-early-warning']);
    expect(pending[0]).toMatchObject({ requestedBy: 'demo-owner', useCaseName: 'Critical-care early-warning alerts' });
    expect(pending[0]!.signoffs.map((s) => [s.role, s.decision ?? 'waiting', s.by ?? null])).toEqual([
      ['cto', 'approve', 'demo-cto'],
      ['compliance', 'waiting', null],
      ['ceo', 'waiting', null],
    ]);
    expect(uc('critical-care-early-warning')).toMatchObject({ approval: 'pending', risk: 'critical' });
  });

  it('never has anyone sign their own request, and gets Compliance to sign what the rules say it must', () => {
    const decided = approvals.filter((a) => a.state === 'approved');
    expect(decided.length).toBeGreaterThanOrEqual(8);
    for (const a of decided) {
      expect(a.signoffs.every((s) => s.decision === 'approve' && s.by !== a.requestedBy), a.useCaseId).toBe(true);
      const card = content().cards.find((c) => c.card.id === a.useCaseId)!.card;
      const sensitive = card.dataCategories.some((d) => ['personal', 'health', 'children'].includes(d)) || card.risk === 'high' || card.risk === 'critical';
      expect(a.signoffs.map((s) => s.role), a.useCaseId).toEqual(sensitive ? ['cto', 'compliance'] : ['cto']);
    }
  });

  it('flags what breaks a rule: a public tool with personal information, use without approval, no owner', () => {
    expect(flags('chatgpt-staff-use')).toEqual(['no_sensitive_data_in_public_tools']);
    expect(uc('chatgpt-staff-use')).toMatchObject({ type: 'public_tool', approval: 'approved' });
    const exception = approvals.filter((a) => a.kind === 'exception');
    expect(exception).toHaveLength(1);
    expect(exception[0]).toMatchObject({ useCaseId: 'chatgpt-staff-use', state: 'pending', ruleId: 'no_sensitive_data_in_public_tools', requestedBy: 'leila-haddad' });
    expect(exception[0]!.signoffs).toEqual([{ role: 'compliance' }]);
    expect(uc('chatgpt-staff-use').flags[0]!.exception).toBe(false);

    // Registered as already in use and never approved.
    expect(flags('lab-result-triage')).toEqual(['approval_before_live']);
    expect(uc('lab-result-triage')).toMatchObject({ state: 'live', approval: 'none' });
    expect(uc('lab-result-triage').ownerEmail).toBe('daniel.okafor@wattlebrook.example');

    // Nobody owns it.
    expect(flags('online-translation').sort()).toEqual(['approval_before_live', 'owner_required']);
    expect(uc('online-translation').ownerEmail).toBeUndefined();

    const flagged = [...useCases.values()].filter((u) => u.flags.length > 0).map((u) => u.useCaseId).sort();
    expect(flagged).toEqual(['chatgpt-staff-use', 'lab-result-triage', 'online-translation']);
  });

  it('shows two entries as due for review and the rest as recently confirmed', () => {
    expect([...useCases.values()].filter((u) => u.reviewDue).map((u) => u.useCaseId).sort()).toEqual(['imaging-worklist-priority', 'online-translation']);
  });

  it('records made-up monthly figures, every one labelled synthetic, ending in the current month', async () => {
    const all = await activityService.listAllActivity(w.ctx);
    expect(all.length).toBe(content().profiles.reduce((n, p) => n + p.months, 0));
    for (const r of all) {
      expect(r, `${r.useCaseId} ${r.month}`).toMatchObject({ source: 'synthetic-demo', recordedBy: SYNTHETIC_ACTOR, version: 1 });
      expect(r.note).toMatch(/^Synthetic demo figure/);
      expect(r.recordedAt <= START.replace('Z', '.000Z')).toBe(true);
    }
    for (const p of content().profiles) {
      const months = profileMonths(p, '2026-12', content().seed.activity?.[p.useCaseId]?.endsMonthsAgo);
      const mine = all.filter((r) => r.useCaseId === p.useCaseId).sort((a, b) => a.month.localeCompare(b.month));
      expect(mine.map((r) => r.month), p.id).toEqual(months);
      mine.forEach((r, i) => expect({ uses: r.uses, activeUsers: r.activeUsers, costMicros: r.costMicros }).toEqual(syntheticMonth(p, i)));
      // The latest month sits inside the ranges the profile gives.
      const last = mine.at(-1)!;
      expect(last.uses).toBeGreaterThanOrEqual(p.usesPerMonth[0]!);
      expect(last.uses).toBeLessThanOrEqual(p.usesPerMonth[1]!);
      expect(last.costMicros).toBeGreaterThanOrEqual(p.monthlyCostMicros[0]!);
      expect(last.costMicros).toBeLessThanOrEqual(p.monthlyCostMicros[1]!);
    }
    // The paused and the retired use case stop having figures; ideas never had any.
    expect(all.filter((r) => r.useCaseId === 'anaesthetic-risk-alerts').map((r) => r.month).sort().at(-1)).toBe('2026-10');
    expect(all.filter((r) => r.useCaseId === 'website-chatbot-pilot').map((r) => r.month).sort().at(-1)).toBe('2026-04');
    expect(all.some((r) => r.useCaseId === 'staff-policy-assistant')).toBe(false);
  });

  it('has exactly one use case over its monthly limit', async () => {
    const view = await budgetService.budgetsView(w.ctx);
    expect(view).toMatchObject({ month: '2026-12', organisationMonthlyLimitMicros: 100_000_000_000, defaultUseCaseMonthlyLimitMicros: 8_000_000_000, alertThresholdPercent: 80 });
    const over = view.useCases.filter((u) => u.limitMicros > 0 && u.spentMicros > u.limitMicros);
    expect(over.map((u) => u.useCaseId)).toEqual(['client-enquiry-assistant']);
    expect(over[0]).toMatchObject({ limitMicros: 9_000_000_000, explicit: true });
    expect(view.organisationSpentMicros).toBeGreaterThan(0);
    expect(view.organisationSpentMicros).toBeLessThan(view.organisationMonthlyLimitMicros);
    expect(view.useCases.some((u) => u.useCaseId === 'website-chatbot-pilot')).toBe(false);
  });

  it('has benefits claimed, validated, realised and sent back, one of them time released in hours', () => {
    const byRef = new Map(benefits.map((b) => [b.attributionRef, b]));
    expect(Object.fromEntries(benefits.map((b) => [b.attributionRef, b.state]))).toEqual(Object.fromEntries(content().seed.benefits.map((b) => [b.attributionRef, b.state])));
    expect(new Set(benefits.map((b) => b.state))).toEqual(new Set(['claimed', 'validated', 'realised', 'correction_requested']));

    const hours = byRef.get('WVG-SCRIBE-HOURS-01')!;
    expect(hours).toMatchObject({ type: 'capacity_released', state: 'validated', quantity: 1150, unit: 'hours', monetary: false, amountMicros: null, periodStart: '2026-08-01', periodEnd: '2026-10-31' });
    expect(hours.validation).toMatchObject({ by: 'demo-cfo', decision: 'approve', convertedAmountMicros: null });

    const realised = byRef.get('WVG-ROSTER-AGENCY-01')!;
    expect(realised).toMatchObject({ state: 'realised', monetary: true, amountMicros: 86 * 620_000_000, createdBy: 'grace-nakamura' });
    expect(realised.realisation).toMatchObject({ by: 'demo-cfo' });

    expect(byRef.get('WVG-ANAESTHETIC-ALERTS-01')!.validation).toMatchObject({ decision: 'request_correction' });
    expect(byRef.get('WVG-COPILOT-SURVEY-01')).toMatchObject({ state: 'claimed', monetary: false });
    // Nobody validated their own claim.
    for (const b of benefits) if (b.validation) expect(b.validation.by, b.attributionRef).not.toBe(b.createdBy);
  });

  it.each(DASHBOARD_ROLES)('gives the %s view real figures to show, marked as demonstration data', async (role) => {
    const d: DashboardResponse = await reportingService.buildDashboard(w.ctx, role, {});
    expect(d).toMatchObject({ dashboardId: role, currency: 'AUD', demo: true, period: { from: '2026-07', to: '2026-12' } });
    expect(d.completeness.notes).toContain('Includes synthetic demonstration data.');
    for (const widget of d.widgets) {
      if (widget.type === 'kpi') expect(widget.values![0]!.value, widget.title).not.toBeNull();
      else expect(widget.series!.length, widget.title).toBeGreaterThan(0);
    }
    const kpi = (metric: string) => d.widgets.find((x) => x.type === 'kpi' && x.metrics[0] === metric)?.values![0]!.value;
    if (role === 'ceo') {
      expect(kpi('registered_use_cases')).toBe(14);
      // The register lists 15: the tile says where the other one is.
      expect(d.widgets.find((x) => x.type === 'kpi' && x.metrics[0] === 'registered_use_cases')?.values![0]!.note).toBe('plus 1 retired; 15 in the register');
      expect(kpi('live_use_cases')).toBe(9);
      expect(kpi('ai_cost')).toBeGreaterThan(300_000_000_000);
      expect(kpi('validated_benefit')).toBe(86 * 620_000_000 + 3 * 9_500_000_000 + 3100 * 4_200_000);
    }
    if (role === 'cfo') {
      expect(kpi('use_cases_over_budget')).toBe(1);
      expect(kpi('budget_utilisation')).toBeGreaterThan(50);
    }
    if (role === 'cto') {
      expect(kpi('pipeline_use_cases')).toBe(4);
      expect(kpi('paused_use_cases')).toBe(1);
      expect(kpi('review_due_use_cases')).toBe(2);
    }
    if (role === 'compliance') {
      expect(kpi('live_without_approval')).toBe(2);
      expect(kpi('awaiting_approval')).toBe(1);
      expect(kpi('flagged_use_cases')).toBe(3);
      expect(kpi('use_cases_missing_owner')).toBe(1);
    }
  });

  it('links one entry to an agent in a simulated AWS account, labelled simulated, and finds one nobody listed', async () => {
    const view = await agentService.agentsView(w.ctx);
    expect(view).toMatchObject({ mode: 'full', simulated: true, regions: ['us-east-1'], counts: { found: 2, unregistered: 1, problems: 0 } });
    expect(view.lastCheck).toMatchObject({ by: 'aws-connection', complete: true, errors: [] });
    expect(view.agents.map((a) => [a.name, a.kind, a.useCase?.useCaseId])).toEqual(expect.arrayContaining([
      ['client_enquiries', 'agentcore-runtime', 'client-enquiry-assistant'],
      ['after-hours-triage-trial', 'bedrock-agent', undefined],
    ]));
    // Only the linked entry is more than declared, and its link says it is a simulation.
    const linked = uc('client-enquiry-assistant');
    expect(linked).toMatchObject({ coverage: 'enforced', awsAgent: { simulated: true, wanted: 'on', reported: 'on', canSwitch: true, linkedBy: 'demo-cto' } });
    expect(linked.awsAgent!.problem).toBeUndefined();
    for (const u of useCases.values()) if (u.useCaseId !== linked.useCaseId) expect([u.coverage, u.awsAgent], u.useCaseId).toEqual(['declared', undefined]);
    // What the simulated account reports sits beside the made-up figures; it replaces none of them.
    const months = (await activityService.listForUseCase(w.ctx, linked.useCaseId)).filter((r) => r.awsUses !== undefined);
    expect(months.map((r) => r.month)).toEqual(['2026-12', '2026-11']);
    for (const r of months) expect(r).toMatchObject({ source: 'synthetic-demo', awsUses: 11240, version: 1 });
    expect((await agentService.notices(w.ctx)).map((n) => n.code)).toEqual(['aws_agents_unregistered']);
  });

  it('leaves an audit trail of who did what, with the made-up figures attributed to the demo and not to a person', async () => {
    const recent = (await listAudit(w.ctx, { from: '2026-10-01', to: '2026-12-02', limit: 500 })).items;
    const actions = new Set(recent.map((e) => e.action));
    for (const a of ['useCase.register', 'useCase.assess', 'approval.request', 'approval.decide', 'useCase.pause', 'activity.record', 'benefit.create', 'benefit.validate', 'benefit.realise']) expect(actions, a).toContain(a);
    for (const e of recent.filter((x) => x.action === 'activity.record')) expect(e.actor).toEqual({ type: 'system', id: SYNTHETIC_ACTOR });
    expect(recent.find((e) => e.action === 'useCase.pause')).toMatchObject({ actor: { type: 'human', id: 'demo-compliance' }, useCaseId: 'anaesthetic-risk-alerts' });
    expect(recent.every((e) => e.at <= '2026-12-02T10:00:00.000Z')).toBe(true);
    const first = (await listAudit(w.ctx, { from: '2025-03-01', to: '2025-03-10', limit: 50 })).items;
    expect(first.map((e) => e.action)).toEqual(expect.arrayContaining(['workspace.create', 'invitation.create', 'invitation.accept', 'member.roles']));
  });
});

describe('building the baseline', () => {
  const dump = (b: Baseline) => JSON.stringify(b.items).length;

  it('gives the same figures every time for the same content and date', async () => {
    const [a, b] = await Promise.all([world(), world()]);
    const figures = async (x: typeof a) => (await activityService.listAllActivity(x.ctx)).map((r) => [r.useCaseId, r.month, r.uses, r.activeUsers, r.costMicros]);
    expect(await figures(a)).toEqual(await figures(b));
    expect(dump(a.baseline)).toBeGreaterThan(10_000);
    // Each build is its own workspace: nothing is shared between two of them.
    expect(a.baseline.workspaceId).not.toBe(b.baseline.workspaceId);
  });

  it.each(['2027-01-01T00:00:05Z', '2028-02-29T23:59:00Z', '2027-03-31T12:00:00Z', '2026-07-15T08:00:00Z'])('builds whatever the date (%s), with figures ending that month', async (asOf) => {
    const x = await world(asOf);
    const month = asOf.slice(0, 7);
    const all = await activityService.listAllActivity(x.ctx);
    expect(all.map((r) => r.month).sort().at(-1)).toBe(month);
    expect(all.every((r) => r.recordedAt <= new Date(asOf).toISOString())).toBe(true);
    const view = await budgetService.budgetsView(x.ctx);
    expect(view.useCases.filter((u) => u.limitMicros > 0 && u.spentMicros > u.limitMicros).map((u) => u.useCaseId)).toEqual(['client-enquiry-assistant']);
    const items = await registryService.summarise(x.ctx, await registryService.listUseCaseItems(x.ctx));
    expect(items.filter((u) => u.reviewDue).map((u) => u.useCaseId).sort()).toEqual(['imaging-worklist-priority', 'online-translation']);
    for (const b of await benefitService.listBenefits(x.ctx)) expect(b.periodEnd < asOf.slice(0, 10), b.attributionRef).toBe(true);
  });

  it('stops with a clear message when the content asks for something the product refuses', async () => {
    const broken = structuredClone(content());
    // Going live without approval is against the rules the demo organisation has switched on.
    broken.seed.useCases.find((u) => u.id === 'pharmacy-stock-forecasting')!.steps.push({ do: 'go-live', daysAgo: 3, by: 'ben-whitlock' });
    await expect(buildBaseline(broken, RELEASE, new Date(START))).rejects.toMatchObject({ code: 'rule_blocked' });
    const unsigned = structuredClone(content());
    unsigned.seed.useCases.find((u) => u.id === 'pharmacy-stock-forecasting')!.steps.push({ do: 'sign', daysAgo: 3, by: 'demo-cto' });
    await expect(buildBaseline(unsigned, RELEASE, new Date(START))).rejects.toThrow('pharmacy-stock-forecasting has no open request waiting for demo-cto');
    // The person who asks cannot be the one who signs.
    const self = structuredClone(content());
    const steps = self.seed.useCases.find((u) => u.id === 'critical-care-early-warning')!.steps;
    steps.find((s) => s.do === 'request-approval')!.by = 'demo-cto';
    await expect(buildBaseline(self, RELEASE, new Date(START))).rejects.toMatchObject({ code: 'self_approval_forbidden' });
  });
});
