// SPDX-License-Identifier: Apache-2.0
// One organisation's first weeks, end to end through the HTTP API with the hosted tenancy: a founder signs up,
// sets the workspace up, invites colleagues, a use case goes from idea to live, figures and a benefit are
// recorded, the views add up, everything is exported, and the workspace is deleted.
// In-memory storage and simulated sign-in: this does NOT certify AWS behaviour.
import { beforeAll, describe, expect, it } from 'vitest';
import { parseMarkdownDocument } from '@acp/config';
import { FOUNDER_ROLES, type DashboardResponse } from '@acp/contracts';
import { createHarness, type Api, type ApiResult, type Harness } from '../../scripts/local/harness';

const NZD = 1_000_000;
const NAME = 'Harbour Dental Group';
const ID = 'appointment-reminders';

const data = <T = any>(r: ApiResult, status = 200): T => {
  expect(r.status, r.text).toBe(status);
  return r.body.data as T;
};
const refused = (r: ApiResult, status: number, code: string): { message: string; details?: any } => {
  expect(r.status, r.text).toBe(status);
  expect(r.body.error.code).toBe(code);
  return r.body.error;
};
const kpis = (d: DashboardResponse) => Object.fromEntries(d.widgets.filter((w) => w.type === 'kpi').map((w) => [w.title, w.values![0]!.value]));
const rows = (d: DashboardResponse, title: string) => d.widgets.find((w) => w.title === title)!.series!.map((s) => [s.label, ...s.values.map((v) => v.value)]);

describe('a founder’s first weeks', () => {
  let now = new Date('2026-12-02T09:00:00.000Z').getTime();
  /** Each step happens a minute after the last, so the audit trail has an order. */
  const later = () => void (now += 60_000);
  let h: Harness;
  let workspaceId: string;
  let alex: Api;
  let sam: Api;
  let jordan: Api;
  let approvalId: string;
  let benefitId: string;

  beforeAll(() => {
    h = createHarness({ clock: { now: () => new Date(now) } });
  });

  it('signs up: no workspace yet, then one of their own with every role but owner', async () => {
    expect(data(await h.as('alex').get('/api/v1/me'))).toMatchObject({ userId: 'alex', email: 'alex@example.org', workspaces: [], invitations: [] });
    // Someone who has not confirmed their address cannot start.
    expect(refused(await h.as('casey').post('/api/v1/workspaces', { name: NAME, currency: 'NZD' }), 403, 'forbidden').message).toBe('verify your email address before creating a workspace');
    const created = data(await h.as('alex').post('/api/v1/workspaces', { name: NAME, currency: 'NZD' }), 201);
    expect(created).toMatchObject({ name: NAME, roles: [...FOUNDER_ROLES] });
    workspaceId = created.workspaceId;
    alex = h.as('alex', workspaceId);
    sam = h.as('sam', workspaceId);
    jordan = h.as('jordan', workspaceId);
    const me = data(await h.as('alex').get('/api/v1/me'));
    expect(me.workspaces).toEqual([{ workspaceId, name: NAME, roles: [...FOUNDER_ROLES] }]);
    expect(me.workspace).toMatchObject({ workspaceId, currency: 'NZD', setupComplete: false });
    const view = data(await alex.get('/api/v1/workspace'));
    expect(view.organisation).toMatchObject({ name: NAME, currency: 'NZD', businessUnits: [{ id: 'whole-organisation', name: 'Whole organisation' }] });
    expect(view.counts).toEqual({ useCases: 0, members: 1, pendingInvitations: 0 });
    expect(view.setup.steps.map((s: { id: string; completed: boolean }) => [s.id, s.completed])).toEqual([['organisation', false], ['first-use-case', false], ['rules', false], ['budget', false], ['invite', false]]);
    // Nobody else can see it.
    refused(await sam.get('/api/v1/workspace'), 404, 'not_found');
  });

  it('sets up: business units, the rules as they stand, and monthly limits', async () => {
    later();
    const org = data(await alex.put('/api/v1/organisation', { businessUnits: [{ id: 'whole-organisation', name: 'Whole organisation' }, { id: 'clinics', name: 'Clinics' }], expectedRevision: 1 }));
    expect(org.organisation.businessUnits.map((b: { id: string }) => b.id)).toEqual(['whole-organisation', 'clinics']);
    const rules = data(await alex.get('/api/v1/rules'));
    expect(rules.rules.filter((r: { enabled: boolean }) => !r.enabled).map((r: { id: string }) => r.id)).toEqual(['finance_signs_off']);
    data(await alex.post('/api/v1/setup/steps/rules'));
    const budgets = data(await alex.put('/api/v1/budgets', { organisationMonthlyLimitMicros: 2_000 * NZD, defaultUseCaseMonthlyLimitMicros: 300 * NZD }));
    expect(budgets).toMatchObject({ organisationMonthlyLimitMicros: 2_000 * NZD, defaultUseCaseMonthlyLimitMicros: 300 * NZD });
    const setup = data(await alex.get('/api/v1/workspace')).setup;
    expect(setup.steps.map((s: { id: string; completed: boolean }) => [s.id, s.completed])).toEqual([['organisation', true], ['first-use-case', false], ['rules', true], ['budget', true], ['invite', false]]);
  });

  it('invites two colleagues, who see the invitation when they sign in and accept it', async () => {
    later();
    const forSam = data(await alex.post('/api/v1/invitations', { email: 'Sam@Example.org', roles: ['owner'] }), 201);
    const forJordan = data(await alex.post('/api/v1/invitations', { email: 'jordan@example.org', roles: ['cfo'] }), 201);
    expect(forSam).toMatchObject({ email: 'sam@example.org', roles: ['owner'], status: 'pending', invitedBy: 'alex@example.org' });
    const waiting = data(await h.as('sam').get('/api/v1/me')).invitations;
    expect(waiting).toMatchObject([{ invitationId: forSam.invitationId, workspaceId, workspaceName: NAME, roles: ['owner'] }]);
    // An invitation is for the address it was sent to: to anyone else it is not there.
    refused(await h.as('jordan').post(`/api/v1/invitations/${forSam.invitationId}/accept`), 404, 'not_found');
    later();
    expect(data(await h.as('sam').post(`/api/v1/invitations/${forSam.invitationId}/accept`))).toEqual({ workspaceId, name: NAME, roles: ['owner'] });
    data(await h.as('jordan').post(`/api/v1/invitations/${forJordan.invitationId}/accept`));
    expect(data(await sam.get('/api/v1/members')).map((m: { userId: string; roles: string[] }) => [m.userId, m.roles.join(',')])).toEqual([['alex', FOUNDER_ROLES.join(',')], ['jordan', 'cfo'], ['sam', 'owner']]);
    expect(data(await h.as('sam').get('/api/v1/me')).workspace.permissions).toEqual(['activity.write', 'benefits.write', 'usecases.golive', 'usecases.pause', 'usecases.read', 'usecases.write']);
    // A use-case owner manages neither people nor settings.
    refused(await sam.post('/api/v1/invitations', { email: 'casey@example.org', roles: ['administrator'] }), 403, 'forbidden');
    refused(await sam.put('/api/v1/rules', { rules: [{ id: 'approval_before_live', enabled: false }] }), 403, 'forbidden');
  });

  it('a colleague proposes a use case; it starts as an idea, owned by them', async () => {
    later();
    const card = { name: 'Appointment reminders', type: 'assistant', provider: 'Example vendor', product: 'Example Reminders', businessUnitId: 'clinics', ownerName: 'Sam Rivera', ownerEmail: 'sam@example.org', risk: 'low', purpose: 'Drafts reminder messages for the front desk to send.', usedBy: 'Front-desk staff', dataCategories: ['internal'] };
    // Proposing on someone else's behalf is for the IT lead.
    refused(await sam.post('/api/v1/use-cases', { card: { ...card, ownerEmail: 'jordan@example.org', ownerName: 'Jordan Lee' } }), 403, 'forbidden');
    const idea = data(await sam.post('/api/v1/use-cases', { card, notes: 'Trial agreed with the practice managers.' }), 201);
    expect(idea).toMatchObject({ useCaseId: ID, state: 'idea', approval: 'none', coverage: 'declared', businessUnitId: 'clinics', ownerEmail: 'sam@example.org', flags: [], notes: 'Trial agreed with the practice managers.' });
    expect(data(await alex.get('/api/v1/workspace')).counts).toEqual({ useCases: 1, members: 3, pendingInvitations: 0 });
  });

  it('is assessed and approved by someone else, and only then goes live', async () => {
    later();
    // Not yet: the rules ask for assessment, then approval.
    expect(refused(await sam.post(`/api/v1/use-cases/${ID}/go-live`), 409, 'rule_blocked').details).toEqual({ ruleId: 'approval_before_live' });
    refused(await sam.post(`/api/v1/use-cases/${ID}/assess`), 403, 'forbidden');
    expect(data(await alex.post(`/api/v1/use-cases/${ID}/assess`))).toMatchObject({ state: 'assessed' });
    later();
    const request = data(await sam.post(`/api/v1/use-cases/${ID}/approvals`, { comment: 'Ready for the January rota.' }), 201);
    approvalId = request.approvalId;
    expect(request).toMatchObject({ kind: 'use_case', state: 'pending', requestedBy: 'sam', signoffs: [{ role: 'cto' }] });
    expect(data(await alex.get(`/api/v1/use-cases/${ID}`))).toMatchObject({ state: 'assessed', approval: 'pending' });
    refused(await sam.post(`/api/v1/approvals/${approvalId}/decide`, { decision: 'approve' }), 403, 'forbidden');
    refused(await jordan.post(`/api/v1/approvals/${approvalId}/decide`, { decision: 'approve' }), 403, 'forbidden');
    later();
    expect(data(await alex.post(`/api/v1/approvals/${approvalId}/decide`, { decision: 'approve', comment: 'Low risk, no patient details.' }))).toMatchObject({ state: 'approved', signoffs: [{ role: 'cto', decision: 'approve', by: 'alex' }] });
    expect(data(await alex.get(`/api/v1/use-cases/${ID}`))).toMatchObject({ state: 'approved', approval: 'approved' });
    later();
    expect(data(await sam.post(`/api/v1/use-cases/${ID}/go-live`))).toMatchObject({ state: 'live', approval: 'approved', flags: [] });
  });

  it('usage and cost are recorded month by month, against the limits', async () => {
    later();
    data(await jordan.put(`/api/v1/use-cases/${ID}/activity/2026-11`, { uses: 400, activeUsers: 12, costMicros: 250 * NZD }));
    // The owner can record their own figures too.
    later();
    data(await sam.put(`/api/v1/use-cases/${ID}/activity/2026-12`, { uses: 100, activeUsers: 14, costMicros: 360 * NZD }));
    expect(data(await sam.get(`/api/v1/use-cases/${ID}/activity`)).map((a: { month: string; uses: number; costMicros: number; source: string }) => [a.month, a.uses, a.costMicros, a.source])).toEqual([['2026-12', 100, 360 * NZD, 'manual'], ['2026-11', 400, 250 * NZD, 'manual']]);
    // December: 360 against the 300 every use case gets, and against the organisation's 2,000.
    expect(data(await alex.get(`/api/v1/use-cases/${ID}`)).budget).toMatchObject({ month: '2026-12', limitMicros: 300 * NZD, spentMicros: 360 * NZD });
    refused(await sam.put('/api/v1/budgets', { defaultUseCaseMonthlyLimitMicros: 1_000 * NZD }), 403, 'forbidden');
  });

  it('a benefit is entered by the owner and counts once Finance has validated it', async () => {
    later();
    const claim = { type: 'avoided_cost', periodStart: '2026-11-01', periodEnd: '2026-11-30', quantity: 500, unit: 'reminders', unitValueMicros: 2 * NZD, evidence: 'Reminder log for November, checked against the phone bill.', assumptions: 'Each reminder replaces a two-dollar phone call.', attributionRef: 'reminders-2026-11' };
    refused(await jordan.post(`/api/v1/use-cases/${ID}/benefits`, claim), 403, 'forbidden');
    const benefit = data(await sam.post(`/api/v1/use-cases/${ID}/benefits`, claim), 201);
    benefitId = benefit.benefitId;
    expect(benefit).toMatchObject({ state: 'claimed', amountMicros: 1_000 * NZD, monetary: true, createdBy: 'sam', businessUnitId: 'clinics' });
    expect(kpis(data(await jordan.get('/api/v1/dashboards/cfo')))['Validated benefit']).toBeNull();
    refused(await sam.post(`/api/v1/benefits/${benefitId}/validate`, { decision: 'approve' }), 403, 'forbidden');
    later();
    expect(data(await jordan.post(`/api/v1/benefits/${benefitId}/validate`, { decision: 'approve', comment: 'Agrees with the phone bill.' }))).toMatchObject({ state: 'validated', validation: { by: 'jordan', decision: 'approve' } });
  });

  it('each view adds up from what was recorded', async () => {
    const ceo: DashboardResponse = data(await alex.get('/api/v1/dashboards/ceo'));
    expect(ceo).toMatchObject({ currency: 'NZD', demo: false, period: { from: '2026-07', to: '2026-12', preset: 'last_6_months' } });
    expect(kpis(ceo)).toEqual({ 'Use cases': 1, Live: 1, 'People using AI': 14, 'AI cost': 610 * NZD, 'Validated benefit': 1_000 * NZD });
    expect(rows(ceo, 'Use cases by business unit')).toEqual([['Clinics', 1]]);
    expect(rows(ceo, 'Cost and validated benefit by month')).toEqual([['2026-11', 250 * NZD, 1_000 * NZD], ['2026-12', 360 * NZD, null]]);
    expect(rows(ceo, 'Cost and value by use case')).toEqual([['Appointment reminders', 610 * NZD, 500, 0, 1_000 * NZD]]);
    expect(ceo.completeness.notes[0]).toMatch(/as recorded by people in this workspace/);

    const cfo: DashboardResponse = data(await jordan.get('/api/v1/dashboards/cfo'));
    // 360 of 2,000 = 18%; 360 of 300 is over; 1,000 − 610 = 390; 390 / 610 = 63.93%.
    expect(kpis(cfo)).toEqual({ 'AI cost': 610 * NZD, 'Budget used this month': 18, 'Over budget this month': 1, 'Validated benefit': 1_000 * NZD, 'Net benefit': 390 * NZD });
    expect(rows(cfo, 'Budget used this month by use case')).toEqual([['Appointment reminders', 120]]);
    expect(rows(cfo, 'Benefits by use case')).toEqual([['Appointment reminders', 0, 1_000 * NZD, null, 63.93]]);

    const compliance: DashboardResponse = data(await alex.get('/api/v1/dashboards/compliance'));
    expect(kpis(compliance)).toEqual({ 'Live without approval': 0, 'Awaiting approval': 0, 'Flagged by a rule': 0, 'Without a named owner': 0, 'Due for review': 0 });
    // A view is for the role it is named after.
    refused(await jordan.get('/api/v1/dashboards/ceo'), 403, 'forbidden');
    refused(await sam.get('/api/v1/dashboards/cfo'), 403, 'forbidden');
    refused(await sam.get('/api/v1/metrics/ai_cost'), 403, 'forbidden');
  });

  it('everything can be taken out: the view as CSV, the card as Markdown, the audit trail and the whole workspace', async () => {
    const csv = await jordan.get('/api/v1/metrics-export?dashboard=cfo');
    expect(csv.status).toBe(200);
    const lines = csv.text.trimEnd().split('\r\n');
    expect(lines[0]).toBe('view,widget,group,metric,value,unit,currency,period_from,period_to');
    expect(lines[1]).toBe('cfo,AI cost,,ai_cost,610000000,money,NZD,2026-07,2026-12');
    expect(lines).toContain('cfo,Benefits by use case,Appointment reminders,return_on_cost,63.93,percent,,2026-07,2026-12');

    const card = await sam.get(`/api/v1/use-cases/${ID}/card`);
    expect(card.status).toBe(200);
    const parsed = parseMarkdownDocument(card.text);
    expect(parsed.frontMatter).toMatchObject({ kind: 'UseCaseCard', id: ID, name: 'Appointment reminders', businessUnitId: 'clinics', ownerEmail: 'sam@example.org' });
    expect(parsed.body.trim()).toBe('Trial agreed with the practice managers.');

    refused(await sam.get('/api/v1/audit'), 403, 'forbidden');
    const trail = data(await alex.get(`/api/v1/audit?useCaseId=${ID}&limit=200`)) as Array<{ action: string; actor: { id: string } }>;
    expect(trail.reverse().map((e) => `${e.action} by ${e.actor.id}`)).toEqual([
      'useCase.register by sam',
      'useCase.assess by alex',
      'approval.request by sam',
      'approval.decide by alex',
      'useCase.goLive by sam',
      'activity.record by jordan',
      'activity.record by sam',
      'benefit.create by sam',
      'benefit.validate by jordan',
    ]);
    const everything = data(await alex.get('/api/v1/audit?limit=200')) as Array<{ action: string }>;
    expect(everything.map((e) => e.action)).toEqual(expect.arrayContaining(['workspace.create', 'settings.organisation.change', 'settings.budgets.change', 'invitation.create', 'invitation.accept']));

    refused(await sam.get('/api/v1/workspace/export'), 403, 'forbidden');
    const all = data(await alex.get('/api/v1/workspace/export'));
    expect(all.workspace).toMatchObject({ workspaceId, name: NAME });
    expect(all.documents.map((d: { docId: string; revision: number }) => [d.docId, d.revision])).toEqual([['budgets', 2], ['organisation', 2], ['rules', 1]]);
    expect(all.useCases).toHaveLength(1);
    expect(all.useCases[0].summary).toMatchObject({ useCaseId: ID, state: 'live' });
    expect(all.useCases[0].markdown).toBe(card.text);
    expect(all.activity.map((a: { month: string }) => a.month).sort()).toEqual(['2026-11', '2026-12']);
    expect(all.benefits).toMatchObject([{ benefitId, state: 'validated' }]);
    expect(all.approvals).toMatchObject([{ approvalId, state: 'approved' }]);
    expect(all.members.map((m: { userId: string }) => m.userId).sort()).toEqual(['alex', 'jordan', 'sam']);
  });

  it('is deleted by an administrator who types its name, and is then gone for everyone', async () => {
    later();
    refused(await sam.del('/api/v1/workspace', { confirmName: NAME }), 403, 'forbidden');
    refused(await jordan.del('/api/v1/workspace', { confirmName: NAME }), 403, 'forbidden');
    expect(refused(await alex.del('/api/v1/workspace', { confirmName: 'harbour dental' }), 422, 'validation_failed').message).toBe('type the workspace name exactly to confirm');
    refused(await alex.del('/api/v1/workspace'), 422, 'validation_failed');
    expect(data(await alex.get('/api/v1/workspace')).counts.useCases).toBe(1);
    expect(data(await alex.del('/api/v1/workspace', { confirmName: NAME }))).toEqual({ workspaceId, status: 'deleting' });
    for (const who of [alex, sam, jordan]) {
      for (const path of ['/api/v1/workspace', '/api/v1/use-cases', `/api/v1/use-cases/${ID}`, `/api/v1/use-cases/${ID}/card`, '/api/v1/dashboards/ceo', '/api/v1/audit', '/api/v1/workspace/export']) {
        expect(refused(await who.get(path), 404, 'not_found').message, path).toBe('workspace not found');
      }
    }
    refused(await sam.put(`/api/v1/use-cases/${ID}/activity/2026-12`, { uses: 1 }), 404, 'not_found');
    for (const person of ['alex', 'sam', 'jordan']) expect(data(await h.as(person).get('/api/v1/me')).workspaces, person).toEqual([]);
    // Starting again gives an empty workspace, not the old one back.
    later();
    const again = data(await h.as('alex').post('/api/v1/workspaces', { name: NAME, currency: 'NZD' }), 201);
    expect(again.workspaceId).not.toBe(workspaceId);
    const fresh = h.as('alex', again.workspaceId);
    expect(data(await fresh.get('/api/v1/workspace')).counts).toEqual({ useCases: 0, members: 1, pendingInvitations: 0 });
    expect(data(await fresh.get('/api/v1/use-cases'))).toEqual([]);
    expect(kpis(data(await fresh.get('/api/v1/dashboards/ceo')))).toEqual({ 'Use cases': 0, Live: 0, 'People using AI': null, 'AI cost': 0, 'Validated benefit': null });
    refused(await fresh.get(`/api/v1/use-cases/${ID}`), 404, 'not_found');
  });
});
