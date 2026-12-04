// SPDX-License-Identifier: Apache-2.0
// The rules a workspace can switch on: their defaults, switching them, and what each one does when it is on
// and when it is off.
import { describe, expect, it } from 'vitest';
import { RULE_DEFINITIONS, RULE_IDS, type RuleId } from '@acp/contracts';
import { enabledRules, flagsFor, requiredSignoffs, reviewDue, ruleSettings, type RuleSubject } from '../src/services/rules';
import { assessed, benefitBody, card, detail, ok, organisation, pathOf, refused, register, requestApproval, setRules, tick } from './domain-fixtures';

const ON_BY_DEFAULT: RuleId[] = [
  'owner_required',
  'approval_before_live',
  'independent_approval',
  'compliance_signs_high_risk',
  'compliance_signs_sensitive_data',
  'chief_executive_signs_critical',
  'independent_benefit_validation',
  'review_every_six_months',
  'no_sensitive_data_in_public_tools',
];

describe('the rules of a workspace', () => {
  it('start at their defaults: everything on except Finance signing every use case', async () => {
    const org = await organisation();
    const view = ok(await org.as('owner').get('/api/v1/rules'));
    expect(view.revision).toBe(1);
    expect(view.rules.map((r: { id: string }) => r.id)).toEqual([...RULE_IDS]);
    expect(view.rules.filter((r: { enabled: boolean }) => r.enabled).map((r: { id: string }) => r.id)).toEqual(ON_BY_DEFAULT);
    expect(view.rules.filter((r: { enabled: boolean }) => !r.enabled).map((r: { id: string }) => r.id)).toEqual(['finance_signs_off']);
    for (const r of view.rules) {
      const def = RULE_DEFINITIONS.find((d) => d.id === r.id)!;
      expect(r).toEqual({ id: def.id, label: def.label, description: def.description, appliedBy: def.appliedBy, enabled: def.defaultEnabled });
    }
    // The one rule this register cannot apply itself says so.
    expect(view.rules.filter((r: { appliedBy: string }) => r.appliedBy !== 'register').map((r: { id: string }) => r.id)).toEqual(['no_sensitive_data_in_public_tools']);
  });

  it('are switched by the Compliance lead; the change is kept, numbered and audited', async () => {
    const org = await organisation();
    tick(org);
    const saved = ok(await org.as('compliance').put('/api/v1/rules', { rules: [{ id: 'finance_signs_off', enabled: true }, { id: 'owner_required', enabled: false }], expectedRevision: 1 }));
    expect(saved.revision).toBe(2);
    const enabled = (view: { rules: Array<{ id: string; enabled: boolean }> }) => Object.fromEntries(view.rules.map((r) => [r.id, r.enabled]));
    expect(enabled(saved)).toMatchObject({ finance_signs_off: true, owner_required: false, approval_before_live: true });
    // Read again, by someone else: the change is stored, and rules that were not mentioned are as they were.
    const read = ok(await org.as('ceo').get('/api/v1/rules'));
    expect(read).toEqual(saved);
    expect(read.rules.filter((r: { enabled: boolean }) => r.enabled)).toHaveLength(RULE_IDS.length - 1);
    const [event] = await org.audit({ action: 'settings.rules.change' });
    expect(event).toMatchObject({ actor: { type: 'human', id: 'compliance' }, target: { type: 'settings', id: 'rules' }, outcome: 'success', details: { revision: 2 }, at: '2026-12-02T10:00:01.000Z' });
    expect(event!.beforeHash).toMatch(/^[0-9a-f]{64}$/);
    expect(event!.afterHash).not.toBe(event!.beforeHash);
    // The rules are part of the workspace export as a document.
    const exported = ok(await org.as('admin').get('/api/v1/workspace/export')).documents.find((d: { docId: string }) => d.docId === 'rules');
    expect(exported.revision).toBe(2);
    expect(exported.markdown).toContain('- id: finance_signs_off\n    enabled: true');
    expect(exported.markdown).toContain('- id: owner_required\n    enabled: false');
  });

  it('refuse unknown rules, values that are not on or off, and a stale edit', async () => {
    const org = await organisation();
    const put = (body: unknown) => org.as('compliance').put('/api/v1/rules', body);
    expect(refused(await put({ rules: [{ id: 'no_fun_allowed', enabled: true }] }), 422, 'validation_failed').message).toBe('unknown rule "no_fun_allowed"');
    expect(refused(await put({ rules: [{ id: 'owner_required', enabled: 'no' }] }), 422, 'validation_failed').message).toBe('rule owner_required: enabled must be true or false');
    expect(refused(await put({ rules: 'all' }), 422, 'validation_failed').message).toBe('rules must be a list of { id, enabled }');
    refused(await put({ rules: [null] }), 422, 'validation_failed');
    refused(await put({ rules: [], expectedRevision: -1 }), 422, 'validation_failed');
    // One bad entry refuses the whole change.
    refused(await put({ rules: [{ id: 'owner_required', enabled: false }, { id: 'nope', enabled: false }] }), 422, 'validation_failed');
    expect(ok(await org.as('ceo').get('/api/v1/rules')).revision).toBe(1);

    ok(await put({ rules: [{ id: 'owner_required', enabled: false }], expectedRevision: 1 }));
    const stale = refused(await put({ rules: [{ id: 'owner_required', enabled: true }], expectedRevision: 1 }), 409, 'conflict');
    expect(stale.message).toBe('this was changed by someone else; reload and try again');
    expect(stale.details).toEqual({ currentRevision: 2 });
    expect(ok(await org.as('ceo').get('/api/v1/rules')).rules.find((r: { id: string }) => r.id === 'owner_required').enabled).toBe(false);
    expect(await org.audit({ action: 'settings.rules.change' })).toHaveLength(2); // first set-up and the one change
  });

  it('nobody but the Compliance lead switches them', async () => {
    const org = await organisation();
    for (const who of ['admin', 'ceo', 'cfo', 'cto', 'owner']) refused(await org.as(who).put('/api/v1/rules', { rules: [{ id: 'approval_before_live', enabled: false }] }), 403, 'forbidden');
    expect(ok(await org.as('ceo').get('/api/v1/rules')).revision).toBe(1);
  });
});

describe('owner_required', () => {
  const unowned = { ownerEmail: undefined, ownerName: undefined };

  it('on: an idea without an owner’s email cannot be assessed, and is flagged', async () => {
    const org = await organisation();
    const u = await register(org, unowned);
    expect(u.flags).toEqual([{ ruleId: 'owner_required', message: 'No named owner with an email address.', exception: false }]);
    const e = refused(await org.as('cto').post(pathOf(u.useCaseId, '/assess')), 409, 'rule_blocked');
    expect(e.details).toEqual({ ruleId: 'owner_required' });
    expect(e.message).toBe('name an owner with an email address before this use case is assessed');
    expect((await detail(org, u.useCaseId)).state).toBe('idea');
    // A name alone is not an owner anyone can reach.
    const named = await register(org, { name: 'Named only', ownerEmail: undefined });
    refused(await org.as('cto').post(pathOf(named.useCaseId, '/assess')), 409, 'rule_blocked');
    // Naming an owner clears the flag and lets it through.
    const fixed = ok(await org.as('cto').put(pathOf(u.useCaseId), { card: card(), expectedRevision: 1 }));
    expect(fixed.flags).toEqual([]);
    expect(ok(await org.as('cto').post(pathOf(u.useCaseId, '/assess'))).state).toBe('assessed');
  });

  it('off: it can be assessed and carries no flag', async () => {
    const org = await organisation();
    await setRules(org, { owner_required: false });
    const u = await register(org, unowned);
    expect(u.flags).toEqual([]);
    expect(ok(await org.as('cto').post(pathOf(u.useCaseId, '/assess'))).state).toBe('assessed');
  });
});

describe('approval_before_live', () => {
  it('on: only an approved use case goes live, and anything in use without approval is flagged', async () => {
    const org = await organisation();
    const u = await assessed(org);
    const e = refused(await org.as('cto').post(pathOf(u.useCaseId, '/go-live')), 409, 'rule_blocked');
    expect(e.details).toEqual({ ruleId: 'approval_before_live' });
    expect(e.retryable).toBe(false);
    const inUse = await register(org, { name: 'Shadow tool' }, { alreadyInUse: true });
    expect(inUse.flags).toEqual([{ ruleId: 'approval_before_live', message: 'In use without an approval recorded here.', exception: false }]);
    expect(ok(await org.as('compliance').get('/api/v1/use-cases?flagged=true')).map((x: { useCaseId: string }) => x.useCaseId)).toEqual(['shadow-tool']);
    // Asking for approval does not lift the flag; the approval does.
    const pending = ok(await org.as('cto').post(pathOf(inUse.useCaseId, '/approvals'), {}), 201);
    expect((await detail(org, inUse.useCaseId)).flags).toHaveLength(1);
    ok(await org.as('founder').post(`/api/v1/approvals/${pending.approvalId}/decide`, { decision: 'approve' }));
    expect((await detail(org, inUse.useCaseId)).flags).toEqual([]);
  });

  it('off: an idea or an assessed use case goes straight to live with no flag', async () => {
    const org = await organisation();
    await setRules(org, { approval_before_live: false });
    const idea = await register(org, { name: 'Straight from idea' });
    expect(ok(await org.as('cto').post(pathOf(idea.useCaseId, '/go-live')))).toMatchObject({ state: 'live', approval: 'none', flags: [] });
    const a = await assessed(org, { name: 'Straight from assessed' });
    expect(ok(await org.as('owner').post(pathOf(a.useCaseId, '/go-live')))).toMatchObject({ state: 'live', flags: [] });
    // Switching the rule back on flags them where they stand; nothing is undone.
    await setRules(org, { approval_before_live: true });
    expect(await detail(org, idea.useCaseId)).toMatchObject({ state: 'live', flags: [{ ruleId: 'approval_before_live' }] });
  });
});

describe('independent_approval', () => {
  it('on: the person who asked cannot sign, whatever roles they hold', async () => {
    const org = await organisation();
    const u = await assessed(org);
    const request = await requestApproval(org, u.useCaseId, {}, 'cto');
    const e = refused(await org.as('cto').post(`/api/v1/approvals/${request.approvalId}/decide`, { decision: 'approve' }), 403, 'self_approval_forbidden');
    expect(e.details).toEqual({ ruleId: 'independent_approval' });
    // Rejecting your own request is signing it too.
    refused(await org.as('cto').post(`/api/v1/approvals/${request.approvalId}/decide`, { decision: 'reject', comment: 'Changed my mind' }), 403, 'self_approval_forbidden');
    expect(await detail(org, u.useCaseId)).toMatchObject({ state: 'assessed', approval: 'pending' });
    // Another holder of the role signs.
    expect(ok(await org.as('founder').post(`/api/v1/approvals/${request.approvalId}/decide`, { decision: 'approve' })).state).toBe('approved');
  });

  it('off: the person who asked can sign', async () => {
    const org = await organisation();
    await setRules(org, { independent_approval: false });
    const u = await assessed(org);
    const request = await requestApproval(org, u.useCaseId, {}, 'cto');
    const done = ok(await org.as('cto').post(`/api/v1/approvals/${request.approvalId}/decide`, { decision: 'approve' }));
    expect(done).toMatchObject({ state: 'approved', requestedBy: 'cto', signoffs: [{ role: 'cto', decision: 'approve', by: 'cto' }] });
    expect((await detail(org, u.useCaseId)).state).toBe('approved');
  });
});

describe('who signs an approval', () => {
  const signoffsFor = async (rules: Record<string, boolean>, extra: Record<string, unknown>) => {
    const org = await organisation();
    if (Object.keys(rules).length) await setRules(org, rules);
    const u = await assessed(org, extra);
    return (await requestApproval(org, u.useCaseId)).signoffs.map((s) => s.role);
  };

  it('the IT lead alone signs a low-risk use case that handles nothing about people', async () => {
    expect(await signoffsFor({}, { risk: 'low', dataCategories: ['internal', 'financial', 'confidential', 'public'] })).toEqual(['cto']);
    expect(await signoffsFor({}, { risk: 'medium', dataCategories: [] })).toEqual(['cto']);
  });

  it('compliance_signs_high_risk: on adds the Compliance lead for high and critical risk; off does not', async () => {
    expect(await signoffsFor({}, { risk: 'high' })).toEqual(['cto', 'compliance']);
    expect(await signoffsFor({ chief_executive_signs_critical: false }, { risk: 'critical' })).toEqual(['cto', 'compliance']);
    expect(await signoffsFor({ compliance_signs_high_risk: false }, { risk: 'high' })).toEqual(['cto']);
    // The other route to Compliance still applies with this one off.
    expect(await signoffsFor({ compliance_signs_high_risk: false }, { risk: 'high', dataCategories: ['health'] })).toEqual(['cto', 'compliance']);
  });

  it('compliance_signs_sensitive_data: on adds the Compliance lead for personal, health or children’s information; off does not', async () => {
    for (const category of ['personal', 'health', 'children']) expect(await signoffsFor({}, { dataCategories: ['internal', category] }), category).toEqual(['cto', 'compliance']);
    expect(await signoffsFor({ compliance_signs_sensitive_data: false }, { dataCategories: ['health'] })).toEqual(['cto']);
    expect(await signoffsFor({ compliance_signs_sensitive_data: false }, { risk: 'high', dataCategories: ['health'] })).toEqual(['cto', 'compliance']);
    // Both reasons at once still mean one Compliance line.
    expect(await signoffsFor({}, { risk: 'high', dataCategories: ['children'] })).toEqual(['cto', 'compliance']);
  });

  it('chief_executive_signs_critical: on adds the Chief executive for critical risk only; off does not', async () => {
    expect(await signoffsFor({}, { risk: 'critical' })).toEqual(['cto', 'compliance', 'ceo']);
    expect(await signoffsFor({}, { risk: 'high' })).not.toContain('ceo');
    expect(await signoffsFor({ chief_executive_signs_critical: false }, { risk: 'critical' })).not.toContain('ceo');
    expect(await signoffsFor({ compliance_signs_high_risk: false }, { risk: 'critical' })).toEqual(['cto', 'ceo']);
  });

  it('finance_signs_off: off by default; on adds the Finance lead to every request', async () => {
    expect(await signoffsFor({}, { risk: 'critical', dataCategories: ['health'] })).not.toContain('cfo');
    expect(await signoffsFor({ finance_signs_off: true }, { risk: 'low' })).toEqual(['cto', 'cfo']);
    expect(await signoffsFor({ finance_signs_off: true }, { risk: 'critical', dataCategories: ['health'] })).toEqual(['cto', 'compliance', 'cfo', 'ceo']);
  });

  it('a request keeps the sign-offs it was made with when a rule changes afterwards', async () => {
    const org = await organisation();
    const u = await assessed(org, { risk: 'high' });
    const request = await requestApproval(org, u.useCaseId);
    await setRules(org, { compliance_signs_high_risk: false, finance_signs_off: true });
    const read = ok(await org.as('ceo').get(pathOf(u.useCaseId, '/approvals')))[0];
    expect(read.signoffs.map((s: { role: string }) => s.role)).toEqual(['cto', 'compliance']);
    expect(ok(await org.as('cto').post(`/api/v1/approvals/${request.approvalId}/decide`, { decision: 'approve' })).state).toBe('pending');
  });
});

describe('independent_benefit_validation', () => {
  /** A person who both owns the use case and holds the Finance role. */
  async function ownerInFinance() {
    const org = await organisation();
    org.w.person('pat');
    await org.w.join(org.workspaceId, 'founder', 'pat', ['owner', 'cfo']);
    const u = await register(org, { ownerEmail: 'pat@example.org', ownerName: 'Pat Both' }, { alreadyInUse: true });
    const benefit = ok(await org.as('pat').post(pathOf(u.useCaseId, '/benefits'), benefitBody('ref-001')), 201);
    return { org, benefitId: benefit.benefitId as string };
  }

  it('on: the person who entered a benefit can neither validate nor confirm it', async () => {
    const { org, benefitId } = await ownerInFinance();
    const e = refused(await org.as('pat').post(`/api/v1/benefits/${benefitId}/validate`, { decision: 'approve' }), 403, 'self_approval_forbidden');
    expect(e.details).toEqual({ ruleId: 'independent_benefit_validation' });
    expect(ok(await org.as('cfo').post(`/api/v1/benefits/${benefitId}/validate`, { decision: 'approve' })).state).toBe('validated');
    refused(await org.as('pat').post(`/api/v1/benefits/${benefitId}/realise`, {}), 403, 'self_approval_forbidden');
    expect(ok(await org.as('cfo').post(`/api/v1/benefits/${benefitId}/realise`, {})).state).toBe('realised');
  });

  it('off: they can', async () => {
    const { org, benefitId } = await ownerInFinance();
    await setRules(org, { independent_benefit_validation: false });
    expect(ok(await org.as('pat').post(`/api/v1/benefits/${benefitId}/validate`, { decision: 'approve' }))).toMatchObject({ state: 'validated', createdBy: 'pat', validation: { by: 'pat' } });
    expect(ok(await org.as('pat').post(`/api/v1/benefits/${benefitId}/realise`, {})).state).toBe('realised');
  });
});

describe('no_sensitive_data_in_public_tools', () => {
  const publicTool = { name: 'Public chatbot', type: 'public_tool', provider: 'Chat Example', dataCategories: ['internal', 'personal'] };
  const flag = { ruleId: 'no_sensitive_data_in_public_tools', message: 'A public AI tool recorded as handling information about people.' };

  it('on: a public tool recorded as handling information about people is flagged, in any state but retired', async () => {
    const org = await organisation();
    const u = await register(org, publicTool);
    expect(u.flags).toEqual([{ ...flag, exception: false }]);
    expect(ok(await org.as('cto').post(pathOf(u.useCaseId, '/assess'))).flags).toEqual([{ ...flag, exception: false }]);
    // The register flags it; it does not stop it.
    expect((await register(org, { ...publicTool, name: 'In use already' }, { alreadyInUse: true })).flags.map((f) => f.ruleId)).toEqual(['approval_before_live', 'no_sensitive_data_in_public_tools']);
    expect(ok(await org.as('cto').post(pathOf(u.useCaseId, '/retire'))).flags).toEqual([]);
    // Not flagged: the same data in a tool that is not public, or a public tool with nothing about people.
    expect((await register(org, { ...publicTool, name: 'Licensed assistant', type: 'assistant' })).flags).toEqual([]);
    expect((await register(org, { ...publicTool, name: 'Public, harmless', dataCategories: ['public', 'internal', 'financial', 'confidential'] })).flags).toEqual([]);
    for (const category of ['health', 'children']) expect((await register(org, { ...publicTool, name: `Public ${category}`, dataCategories: [category] })).flags).toHaveLength(1);
  });

  it('off: no flag', async () => {
    const org = await organisation();
    await setRules(org, { no_sensitive_data_in_public_tools: false });
    expect((await register(org, publicTool)).flags).toEqual([]);
  });

  it('an approved exception keeps the flag on show, marked as excused, and takes it out of the flagged count', async () => {
    const org = await organisation();
    const u = await register(org, publicTool);
    const request = await requestApproval(org, u.useCaseId, { kind: 'exception', ruleId: 'no_sensitive_data_in_public_tools', comment: 'Names only, with consent' });
    expect(request).toMatchObject({ kind: 'exception', ruleId: 'no_sensitive_data_in_public_tools', state: 'pending' });
    expect(request.signoffs.map((s) => s.role)).toEqual(['compliance']);
    expect((await detail(org, u.useCaseId)).flags).toEqual([{ ...flag, exception: false }]);
    expect(ok(await org.as('compliance').post(`/api/v1/approvals/${request.approvalId}/decide`, { decision: 'approve' })).state).toBe('approved');
    expect((await detail(org, u.useCaseId)).flags).toEqual([{ ...flag, exception: true }]);
    expect(ok(await org.as('compliance').get('/api/v1/use-cases?flagged=true'))).toEqual([]);
    expect(ok(await org.as('compliance').get('/api/v1/dashboards/compliance')).widgets.find((w: { title: string }) => w.title === 'Flagged by a rule').values[0].value).toBe(0);
  });
});

describe('rule checks in code', () => {
  const subject = (extra: Partial<RuleSubject> = {}): RuleSubject => ({ type: 'assistant', risk: 'low', dataCategories: ['internal'], ownerEmail: 'owner@example.org', state: 'live', lastReviewedAt: '2026-06-02T10:00:00.000Z', ...extra });
  const all = new Set(RULE_IDS);
  const none = new Set<RuleId>();

  it('a workspace that has chosen nothing gets every default; a choice overrides only its own rule', () => {
    expect([...enabledRules(undefined)]).toEqual(ON_BY_DEFAULT);
    expect([...enabledRules({ kind: 'Rules', schemaVersion: 1, rules: [] })]).toEqual(ON_BY_DEFAULT);
    const chosen = enabledRules({ kind: 'Rules', schemaVersion: 1, rules: [{ id: 'finance_signs_off', enabled: true }, { id: 'owner_required', enabled: false }] });
    expect(chosen.has('finance_signs_off')).toBe(true);
    expect(chosen.has('owner_required')).toBe(false);
    expect(chosen.size).toBe(ON_BY_DEFAULT.length);
    expect(ruleSettings(undefined).map((r) => [r.id, r.enabled])).toEqual(RULE_DEFINITIONS.map((d) => [d.id, d.defaultEnabled]));
  });

  it('flags nothing with every rule off, and nothing on a retired entry', () => {
    const worst = subject({ type: 'public_tool', dataCategories: ['children'], ownerEmail: undefined });
    expect(flagsFor(worst, 'none', none)).toEqual([]);
    expect(flagsFor(worst, 'none', all).map((f) => f.ruleId)).toEqual(['owner_required', 'approval_before_live', 'no_sensitive_data_in_public_tools']);
    expect(flagsFor({ ...worst, state: 'retired' }, 'none', all)).toEqual([]);
  });

  it('counts pending, rejected and missing approvals alike for something in use, and ignores what is not in use', () => {
    for (const approval of ['none', 'pending', 'rejected'] as const) expect(flagsFor(subject(), approval, all).map((f) => f.ruleId), approval).toEqual(['approval_before_live']);
    expect(flagsFor(subject({ state: 'paused' }), 'none', all).map((f) => f.ruleId)).toEqual(['approval_before_live']);
    expect(flagsFor(subject(), 'approved', all)).toEqual([]);
    for (const state of ['idea', 'assessed', 'approved'] as const) expect(flagsFor(subject({ state }), 'none', all), state).toEqual([]);
  });

  it('an exception excuses only the rules that allow one', () => {
    const worst = subject({ type: 'public_tool', dataCategories: ['personal'], ownerEmail: undefined });
    const excused = flagsFor(worst, 'none', all, new Set<RuleId>(['no_sensitive_data_in_public_tools', 'owner_required', 'approval_before_live']));
    expect(excused.map((f) => [f.ruleId, f.exception])).toEqual([['owner_required', false], ['approval_before_live', false], ['no_sensitive_data_in_public_tools', true]]);
  });

  it('works out sign-offs and review dates from the rules alone', () => {
    expect(requiredSignoffs('use_case', { risk: 'critical', dataCategories: ['health'] }, none)).toEqual(['cto']);
    expect(requiredSignoffs('use_case', { risk: 'critical', dataCategories: ['health'] }, all)).toEqual(['cto', 'compliance', 'cfo', 'ceo']);
    expect(requiredSignoffs('exception', { risk: 'critical', dataCategories: ['health'] }, all)).toEqual(['compliance']);
    expect(requiredSignoffs('exception', { risk: 'low', dataCategories: [] }, none)).toEqual(['compliance']);
    const s = subject({ lastReviewedAt: '2026-08-31T00:00:00.000Z' });
    expect(reviewDue(s, all, new Date('2027-02-28T23:59:59.999Z'))).toBe(false);
    expect(reviewDue(s, all, new Date('2027-03-03T00:00:00.000Z'))).toBe(true);
    expect(reviewDue(s, none, new Date('2030-01-01T00:00:00.000Z'))).toBe(false);
    expect(reviewDue({ ...s, state: 'retired' }, all, new Date('2030-01-01T00:00:00.000Z'))).toBe(false);
  });
});
