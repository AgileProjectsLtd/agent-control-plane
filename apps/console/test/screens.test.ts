// SPDX-License-Identifier: Apache-2.0
// The decisions screens make before they draw anything: what the next step is, whose turn it is, and what a
// typed figure becomes when it is sent.
import { describe, expect, it } from 'vitest';
import type { ApprovalRecord, BenefitRecord } from '@acp/contracts';
import { ApiError } from '../src/api';
import { budgetTone, figuresOf, monthBody, readFromAws, sourceText } from '../src/components/ActivityPanel';
import { waitingForMe, requestTitle } from '../src/components/ApprovalCard';
import { benefitBody, benefitFormFrom, benefitWorth, emptyBenefit, newReference } from '../src/components/BenefitPanel';
import { problemText } from '../src/errors';
import { groupApprovals } from '../src/pages/Approvals';
import { connectionSummary, lastCheckSummary } from '../src/pages/AwsAgents';
import { reasonText } from '../src/pages/Audit';
import { limitFrom } from '../src/pages/CostValue';
import { wideWidgets } from '../src/pages/Overview';
import { organisationBody, unitReference } from '../src/pages/Settings';
import { nextAction, pauseEffect, stepIndex } from '../src/pages/UseCaseDetail';
import { prefillFromAgent } from '../src/pages/UseCaseForm';
import { coverageHelp, coverageLabel } from '../src/words';
import { attention, sortForCards } from '../src/pages/UseCases';
import { figuresFor, previousMonth } from '../src/components/cardFigures';
import { UseCaseCard, approvalLine, cardMoney, costLine, overBudget } from '../src/components/UseCaseCard';
import { REGISTER_VIEW_KEY, readRegisterView, writeRegisterView } from '../src/registerView';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import type { UseCaseSummary } from '@acp/contracts';

describe('the next sensible step for a use case', () => {
  const at = (state: string, approval = 'none', extra: object = {}) => nextAction({ state, approval, reviewDue: false, ...extra } as never);

  it('walks idea → assessed → approved → live', () => {
    expect(at('idea')).toBe('assess');
    expect(at('assessed')).toBe('ask-approval');
    expect(at('assessed', 'rejected')).toBe('ask-approval');
    expect(at('assessed', 'pending')).toBeNull();
    expect(at('approved', 'approved')).toBe('go-live');
    expect(at('live', 'approved')).toBeNull();
  });

  it('asks for approval of something already in use, or changed to something riskier since it was approved', () => {
    expect(at('live', 'none')).toBe('ask-approval');
    expect(at('live', 'lapsed', { approvalCurrent: false })).toBe('ask-approval');
    expect(at('assessed', 'lapsed', { approvalCurrent: false })).toBe('ask-approval');
    // A change that did not make it riskier leaves the approval standing.
    expect(at('live', 'approved', { approvalCurrent: false })).toBeNull();
    expect(at('approved', 'approved', { approvalCurrent: false })).toBe('go-live');
    expect(at('live', 'pending')).toBeNull();
  });

  it('resumes a paused use case and leaves a retired one alone', () => {
    expect(at('paused', 'approved')).toBe('resume');
    expect(at('retired', 'approved', { reviewDue: true })).toBeNull();
  });

  it('puts confirming an entry first when it is due for review', () => {
    expect(at('live', 'approved', { reviewDue: true })).toBe('review');
    expect(at('idea', 'none', { reviewDue: true })).toBe('review');
  });

  it('places paused and retired after live on the path', () => {
    expect(['idea', 'assessed', 'approved', 'live', 'paused', 'retired'].map((s) => stepIndex(s as never))).toEqual([0, 1, 2, 3, 3, 3]);
  });

  it('keeps a use case paused before it went live at the stage it had reached', () => {
    expect((['idea', 'assessed', 'approved'] as const).map((from) => stepIndex('paused', from))).toEqual([0, 1, 2]);
  });

  it('lists what needs attention in the register', () => {
    const flag = (exception: boolean) => ({ ruleId: 'owner_required' as const, message: 'x', exception });
    expect(attention({ flags: [flag(false), flag(false)], reviewDue: true, approval: 'pending', state: 'live' })).toEqual(['Flagged by 2 rules', 'Awaiting approval', 'Due for review']);
    expect(attention({ flags: [flag(true)], reviewDue: false, approval: 'lapsed', approvalCurrent: false, state: 'live' })).toEqual(['Needs approving again']);
    expect(attention({ flags: [], reviewDue: false, approval: 'approved', approvalCurrent: false, state: 'live' })).toEqual([]);
    expect(attention({ flags: [], reviewDue: false, approval: 'approved', approvalCurrent: true, state: 'live' })).toEqual([]);
  });
});

describe('a use case linked to an agent in the AWS account', () => {
  const link = (over: object = {}) => ({ agentKey: 'agentcore-runtime:us-east-1:enquiries-Ab12Cd34Ef', kind: 'agentcore-runtime', region: 'us-east-1', resourceId: 'enquiries-Ab12Cd34Ef', arn: 'arn:aws:bedrock-agentcore:us-east-1:111111111111:runtime/enquiries-Ab12Cd34Ef', name: 'enquiries', linkedAt: '', linkedBy: 'cto', canSwitch: true, wanted: 'on', reported: 'on', simulated: false, ...over }) as never;

  it('says before a pause what will be switched off, and what switching off does not stop', () => {
    const e = pauseEffect({ coverage: 'enforced', awsAgent: link() });
    expect(e.before).toMatch(/switches the linked AWS agent “enquiries” off/);
    expect(e.before).toMatch(/AWS refuses new requests/);
    expect(e.before).toMatch(/Work already under way may finish/);
    expect(e.before).toMatch(/code that calls a model directly.*is not stopped/);
    expect(e.before).not.toMatch(/Simulated/);
  });

  it('says it is switched off only when AWS reported so, and never when AWS does not match', () => {
    expect(pauseEffect({ coverage: 'enforced', awsAgent: link({ wanted: 'off', reported: 'off' }) }).after).toMatch(/AWS reports it is refusing requests/);
    for (const reported of ['on', 'partly_off', 'unknown']) expect(pauseEffect({ coverage: 'enforced', awsAgent: link({ wanted: 'off', reported }) }).after).not.toMatch(/is switched off/);
    const failed = pauseEffect({ coverage: 'enforced', awsAgent: link({ wanted: 'off', reported: 'off', problem: { code: 'not_applied', message: 'x', at: '' } }) }).after;
    expect(failed).toMatch(/^Paused here, but AWS does not match/);
  });

  it('says a pause is only a record when this installation may not switch the agent, or there is no link', () => {
    const readOnly = pauseEffect({ coverage: 'connected', awsAgent: link({ canSwitch: false }) });
    expect(readOnly.before).toMatch(/may not switch the linked AWS agent “enquiries” off: do that at AWS/);
    expect(readOnly.after).toMatch(/has to be done at AWS/);
    const none = pauseEffect({ coverage: 'declared' });
    expect(none.before).toMatch(/It does not switch the tool off/);
    expect(none.after).toMatch(/has not been switched off/);
  });

  it('never words a link to the simulated account as a real connection', () => {
    const sim = { coverage: 'enforced' as const, awsAgent: link({ simulated: true, wanted: 'off', reported: 'off' }) };
    expect(coverageLabel(sim)).toBe('Enforced (simulated)');
    expect(coverageHelp(sim)).toMatch(/a simulated AWS account.*Nothing real is read or switched\.$/);
    expect(pauseEffect(sim).before).toMatch(/Simulated: no real AWS agent is switched/);
    expect(pauseEffect(sim).after).toMatch(/Simulated: no real AWS agent is switched/);
    expect(coverageLabel({ coverage: 'enforced', awsAgent: link() })).toBe('Enforced');
    expect(coverageLabel({ coverage: 'declared' })).toBe('Declared');
    expect(coverageHelp({ coverage: 'declared' })).toMatch(/not connected to the tool/);
  });

  it('puts what does not match AWS first among the things an entry needs', () => {
    const base = { flags: [], reviewDue: true, approval: 'approved', state: 'paused', approvalCurrent: true };
    expect(attention({ ...base, awsAgent: link({ problem: { code: 'not_applied', message: 'x', at: '' } }) } as never)).toEqual(['Does not match AWS', 'Due for review']);
    expect(attention({ ...base, awsAgent: link({ problem: { code: 'agent_missing', message: 'x', at: '' } }) } as never)).toEqual(['Its AWS agent is gone', 'Due for review']);
    expect(attention({ ...base, awsAgent: link() } as never)).toEqual(['Due for review']);
  });

  it('fills in what AWS knows about a found agent and leaves the rest to a person', () => {
    expect(prefillFromAgent({ name: 'after-hours-triage', kind: 'bedrock-agent', region: 'eu-west-2' })).toEqual({ stage: 'in_use', name: 'after-hours-triage', type: 'agent', provider: 'Amazon Web Services', product: 'Amazon Bedrock agent (eu-west-2)' });
    const filled = prefillFromAgent({ name: 'x', kind: 'agentcore-runtime', region: 'us-east-1' });
    for (const k of ['ownerName', 'ownerEmail', 'purpose', 'risk', 'businessUnitId', 'dataCategories']) expect(filled).not.toHaveProperty(k);
  });

  it('describes what the connection may do, in words that match the install option', () => {
    expect(connectionSummary({ mode: 'off', regions: [] })).toBe('This installation has no connection to AWS agents.');
    expect(connectionSummary({ mode: 'read-only', regions: ['eu-west-2'] })).toMatch(/^Looks in eu-west-2\..*no permission to switch one off\.$/);
    expect(connectionSummary({ mode: 'full', regions: ['eu-west-2', 'us-east-1'] })).toMatch(/^Looks in eu-west-2, us-east-1\..*switches them off and on/);
    expect(connectionSummary({ mode: 'full', regions: ['eu-west-2'], switchTag: { key: 'acp', value: 'managed' } })).toMatch(/switches those tagged acp=managed off and on/);
  });

  it('says when AWS was last looked at and by whom', () => {
    const name = (id: string | undefined) => (id === 'cto' ? 'Priya Raman' : 'someone');
    expect(lastCheckSummary(undefined, name)).toBe('AWS has not been looked at yet.');
    expect(lastCheckSummary({ at: '2026-12-01T03:00:00.000Z', by: 'aws-connection', complete: true, errors: [] }, name)).toMatch(/^Last looked at .* by the daily check\.$/);
    expect(lastCheckSummary({ at: '2026-12-01T09:30:00.000Z', by: 'cto', complete: true, errors: [] }, name)).toMatch(/by Priya Raman\.$/);
  });
});

describe('whose turn an approval request is', () => {
  const request = (over: Partial<ApprovalRecord>): ApprovalRecord => ({ approvalId: 'apr_1', useCaseId: 'u', useCaseName: 'Triage notes', kind: 'use_case', state: 'pending', requestedBy: 'u-owner', requestedAt: '2026-11-02T10:00:00Z', signoffs: [{ role: 'cto' }, { role: 'compliance' }], cardHash: 'h', ...over });

  it('is mine only while a role I hold has not signed', () => {
    expect(waitingForMe(request({}), ['compliance'], true)).toBe(true);
    expect(waitingForMe(request({ signoffs: [{ role: 'cto' }, { role: 'compliance', decision: 'approve' }] }), ['compliance'], true)).toBe(false);
    expect(waitingForMe(request({}), ['cfo'], true)).toBe(false);
    expect(waitingForMe(request({ state: 'approved' }), ['cto'], true)).toBe(false);
    // A role that does not sign off anything is never asked.
    expect(waitingForMe(request({}), ['cto'], false)).toBe(false);
  });

  it('shows what is waiting for me first, then the rest, then what was decided, newest first', () => {
    const all = [
      request({ approvalId: 'old-mine', requestedAt: '2026-10-01T00:00:00Z' }),
      request({ approvalId: 'theirs', signoffs: [{ role: 'cfo' }] }),
      request({ approvalId: 'done', state: 'rejected' }),
      request({ approvalId: 'new-mine', requestedAt: '2026-11-20T00:00:00Z' }),
      request({ approvalId: 'gone', state: 'withdrawn', requestedAt: '2026-11-25T00:00:00Z' }),
    ];
    const g = groupApprovals(all, { userId: 'u-it', roles: ['cto'], canDecide: true });
    expect(g.mine.map((a) => a.approvalId)).toEqual(['new-mine', 'old-mine']);
    expect(g.others.map((a) => a.approvalId)).toEqual(['theirs']);
    expect(g.decided.map((a) => a.approvalId)).toEqual(['gone', 'done']);
  });

  it('names an exception by the rule it asks to be excused from', () => {
    expect(requestTitle({ kind: 'use_case' })).toBe('Approval to use');
    expect(requestTitle({ kind: 'exception', ruleId: 'no_sensitive_data_in_public_tools' })).toBe('Exception to the rule “No information about people in public AI tools”');
  });
});

describe('a month’s usage and cost', () => {
  it('becomes whole numbers and millionths of the currency', () => {
    expect(monthBody({ uses: '1,200', activeUsers: '40', cost: '1050.50', note: ' Microsoft invoice 1042 ' })).toEqual({ body: { uses: 1200, activeUsers: 40, costMicros: 1_050_500_000, note: 'Microsoft invoice 1042', source: 'manual' } });
  });

  it('treats empty boxes as nothing recorded: no cost, people unknown, and times used left to whatever AWS reported', () => {
    // An empty “Times used” is sent as blank, not zero: for an entry linked to an AWS agent the reading is kept.
    expect(monthBody({ uses: '', activeUsers: '', cost: '', note: '' })).toEqual({ body: { uses: null, activeUsers: null, costMicros: 0, source: 'manual' } });
    expect(monthBody({ uses: '0', activeUsers: '', cost: '', note: '' })).toEqual({ body: { uses: 0, activeUsers: null, costMicros: 0, source: 'manual' } });
  });

  it('leaves the box empty for a figure read from AWS, so saving the cost does not turn the reading into a typed figure', () => {
    const read = { useCaseId: 'u', month: '2026-11', uses: 480, awsUses: 480, activeUsers: null, costMicros: 0, source: 'aws' as const, note: 'Uses read from Amazon CloudWatch. Cost is not read: enter it.', recordedBy: 'aws-connection', recordedAt: '', version: 1 };
    expect(readFromAws(read)).toBe(true);
    expect(figuresOf(read)).toMatchObject({ uses: '', cost: '' });
    expect(readFromAws({ source: 'manual' })).toBe(false);
    expect(readFromAws(undefined)).toBe(false);
  });

  it('says where each month’s figures came from, and shows what AWS reported beside a figure a person typed', () => {
    const r = (over: object) => ({ source: 'manual' as const, uses: 500, ...over });
    expect(sourceText(r({ source: 'aws', uses: 480, awsUses: 480, note: 'Uses read from Amazon CloudWatch. Cost is not read: enter it.' }))).toBe('Times used read from AWS');
    expect(sourceText(r({ source: 'aws', uses: 480, awsUses: 480, note: 'Invoice 1042' }))).toBe('Times used read from AWS; Invoice 1042');
    expect(sourceText(r({ awsUses: 480, note: 'Counted from the helpdesk log' }))).toBe('Counted from the helpdesk log · AWS reports 480');
    expect(sourceText(r({ awsUses: 500 }))).toBe('Typed in');
    expect(sourceText(r({ source: 'import' }))).toBe('Imported');
    // The demo and the local server: a reading from the simulated account is never worded as one from AWS.
    expect(sourceText(r({ source: 'simulated-aws', uses: 11240, awsUses: 11240, note: 'Simulated reading: nothing was read from AWS' }))).toBe('Times used from the simulated AWS account (made up)');
    expect(sourceText(r({ source: 'synthetic-demo', uses: 9000, awsUses: 11240 }), true)).toBe('Made-up example figure · Simulated AWS reports 11,240');
    expect(sourceText(r({ source: 'synthetic-demo' }))).toBe('Made-up example figure');
  });

  it('refuses figures that are not numbers, in plain words', () => {
    expect(monthBody({ uses: 'lots', activeUsers: '', cost: '', note: '' })).toEqual({ problem: expect.stringMatching(/^Times used/) });
    expect(monthBody({ uses: '10', activeUsers: '4.5', cost: '', note: '' })).toEqual({ problem: expect.stringMatching(/^People using it/) });
    expect(monthBody({ uses: '10', activeUsers: '4', cost: '-20', note: '' })).toEqual({ problem: expect.stringMatching(/^Cost/) });
  });

  it('shows a recorded month back in the boxes', () => {
    expect(figuresOf({ useCaseId: 'u', month: '2026-11', uses: 1200, activeUsers: null, costMicros: 1_050_500_000, source: 'manual', note: 'Invoice 1042', recordedBy: 'x', recordedAt: '', version: 1 })).toEqual({ uses: '1200', activeUsers: '', cost: '1050.5', note: 'Invoice 1042' });
    expect(figuresOf(undefined)).toEqual({ uses: '', activeUsers: '', cost: '', note: '' });
  });

  it('warns near a limit, says over only when over, and never without a limit', () => {
    expect(budgetTone(50, 100)).toBe('neutral');
    expect(budgetTone(80, 100)).toBe('warn');
    expect(budgetTone(100, 100)).toBe('warn');
    expect(budgetTone(101, 100)).toBe('danger');
    expect(budgetTone(60, 100, 50)).toBe('warn');
    expect(budgetTone(1_000_000, 0)).toBe('neutral');
  });

  it('reads an empty limit as no limit', () => {
    expect(limitFrom('')).toBe(0);
    expect(limitFrom('5,000')).toBe(5_000_000_000);
    expect(limitFrom('about five')).toBeNull();
  });
});

describe('a benefit entry', () => {
  const base = { ...emptyBenefit('realised_cost_saving', new Date('2026-12-04T00:00:00Z')), evidence: 'Supplier invoices before and after.', assumptions: 'None.' };
  const opts = { reference: 'ref-1' };

  it('covers last month unless told otherwise', () => {
    expect(base.periodStart).toBe('2026-11-01');
    expect(base.periodEnd).toBe('2026-11-30');
  });

  it('sends money saved as one amount', () => {
    expect(benefitBody({ ...base, amount: '12,500' }, opts)).toEqual({ body: { type: 'realised_cost_saving', periodStart: '2026-11-01', periodEnd: '2026-11-30', quantity: 1, unit: 'total', unitValueMicros: 12_500_000_000, evidence: 'Supplier invoices before and after.', assumptions: 'None.', attributionRef: 'ref-1' } });
  });

  it('asks for the margin on extra income, because only the profit counts', () => {
    expect(benefitBody({ ...base, type: 'revenue_uplift', amount: '10000', margin: '' }, opts)).toEqual({ problem: expect.stringMatching(/margin/) });
    expect(benefitBody({ ...base, type: 'revenue_uplift', amount: '10000', margin: '35' }, opts)).toMatchObject({ body: { unitValueMicros: 10_000_000_000, marginPercent: 35 } });
  });

  it('sends time freed up in its own unit, with no money value put on it', () => {
    expect(benefitBody({ ...base, type: 'capacity_released', quantity: '120', unit: 'hours' }, opts)).toMatchObject({ body: { quantity: 120, unit: 'hours', unitValueMicros: null } });
    expect(benefitBody({ ...base, type: 'capacity_released', quantity: '', unit: 'hours' }, opts)).toEqual({ problem: expect.stringMatching(/how much/) });
  });

  it('needs evidence, assumptions, an amount and dates in order', () => {
    expect(benefitBody({ ...base, amount: '5', evidence: '' }, opts)).toEqual({ problem: expect.stringMatching(/how you know/) });
    expect(benefitBody({ ...base, amount: '5', assumptions: ' ' }, opts)).toEqual({ problem: expect.stringMatching(/assumed/) });
    expect(benefitBody({ ...base, amount: '' }, opts)).toEqual({ problem: expect.stringMatching(/amount/) });
    expect(benefitBody({ ...base, amount: '5', periodEnd: '2026-10-01' }, opts)).toEqual({ problem: expect.stringMatching(/before the start/) });
  });

  it('replaces the entry Finance sent back, keeping its reference', () => {
    const sentBack = { benefitId: 'ben_9', attributionRef: 'original-ref' };
    expect(benefitBody({ ...base, amount: '900' }, { reference: 'ref-2', correcting: sentBack })).toMatchObject({ body: { supersedes: 'ben_9', attributionRef: 'original-ref' } });
  });

  it('makes a reference the register accepts, so nobody has to invent one', () => {
    const ref = newReference('copilot-finance', new Date('2026-12-04T09:00:00Z'), () => 0.5);
    expect(ref).toMatch(/^[A-Za-z0-9._:-]{3,100}$/);
    expect(ref.startsWith('copilot-finance.2026-12-04.')).toBe(true);
    expect(newReference('x'.repeat(63), new Date('2026-12-04T09:00:00Z'))).toMatch(/^[A-Za-z0-9._:-]{3,100}$/);
  });

  it('shows what an entry is worth, in money or in its own unit', () => {
    const b = { type: 'capacity_released', quantity: 120, unit: 'hours', amountMicros: null } as BenefitRecord;
    expect(benefitWorth(b, 'AUD')).toBe('120 hours');
    expect(benefitWorth({ ...b, validation: { by: 'f', at: '', decision: 'approve', convertedAmountMicros: 6_000_000_000 } }, 'AUD')).toBe('120 hours (valued at A$6,000.00)');
    expect(benefitWorth({ ...b, type: 'avoided_cost', amountMicros: 2_500_000_000 }, 'AUD')).toBe('A$2,500.00');
    const income = { type: 'revenue_uplift', quantity: 1, unit: 'total', amountMicros: 3_500_000_000, grossAmountMicros: 10_000_000_000, marginPercent: 35, periodStart: '2026-11-01', periodEnd: '2026-11-30', evidence: 'e', assumptions: 'a' } as BenefitRecord;
    expect(benefitFormFrom(income)).toMatchObject({ amount: '10000', margin: '35', quantity: '' });
  });
});

describe('what went wrong, in words for the person in front of the screen', () => {
  it('names the rule that blocked a step, so the page can link to it', () => {
    const p = problemText(new ApiError(403, 'self_approval_forbidden', 'you asked for this approval, so someone else has to sign it off (rule: nobody approves their own request)', 'req-1', { ruleId: 'independent_approval' }));
    expect(p.message).toBe('You asked for this approval, so someone else has to sign it off.');
    expect(p.rule).toEqual({ id: 'independent_approval', label: 'Nobody approves their own request' });
    const blocked = problemText(new ApiError(409, 'rule_blocked', 'this use case needs to be approved before it goes live', 'req-2', { ruleId: 'approval_before_live' }));
    expect(blocked.message).toBe('This use case needs to be approved before it goes live.');
    expect(blocked.rule?.label).toBe('Approval before going live');
  });

  it('never shows codes, request ids or permission names', () => {
    const texts = [
      problemText(new ApiError(403, 'forbidden', 'missing permission usecases.retire', 'req-3')),
      problemText(new ApiError(500, 'internal_error', 'TypeError: x is undefined', 'req-4')),
      problemText(new ApiError(429, 'rate_limited', 'slow down', 'req-5')),
      problemText(new ApiError(404, 'not_found', 'use case not found', 'req-6')),
      problemText(new TypeError('Failed to fetch')),
    ].map((p) => p.message);
    for (const t of texts) expect(t).not.toMatch(/req-|usecases\.|TypeError|forbidden|internal_error|Failed to fetch/);
    expect(texts[0]).toMatch(/Your role does not allow this/);
    expect(texts[3]).toBe('Use case not found. It may have been removed.');
    expect(texts[4]).toMatch(/Could not reach Agent Control Plane/);
  });

  it('lists each thing to put right when the server found several', () => {
    const p = problemText(new ApiError(422, 'validation_failed', 'the card is not valid', 'req-7', { issues: [{ path: '/ownerEmail', message: 'must be an email address', severity: 'error' }, { path: '/tags', message: 'unused', severity: 'warning' }] }));
    expect(p.message).toBe('The card is not valid.');
    expect(p.points).toEqual(['Must be an email address.']);
  });

  it('writes a sign-off’s audit reason in words', () => {
    expect(reasonText({ action: 'approval.decide', reason: 'approve' })).toBe('Signed off');
    expect(reasonText({ action: 'approval.decide', reason: 'reject' })).toBe('Rejected');
    expect(reasonText({ action: 'useCase.pause', reason: 'provider outage' })).toBe('Provider outage.');
    expect(reasonText({ action: 'useCase.assess' })).toBe('—');
  });
});

describe('organisation details', () => {
  it('keeps existing business units’ references and makes new ones from the name', () => {
    const r = organisationBody(' Riverside Vets ', 'AUD', [{ id: 'depots', name: 'Depots' }, { id: '', name: 'Finance & Payroll' }, { id: '', name: '  ' }, { id: '', name: 'Depots 2' }], 4);
    expect(r).toEqual({ body: { name: 'Riverside Vets', currency: 'AUD', expectedRevision: 4, businessUnits: [{ id: 'depots', name: 'Depots' }, { id: 'finance-payroll', name: 'Finance & Payroll' }, { id: 'depots-2', name: 'Depots 2' }] } });
  });

  it('never gives two units the same reference, and always starts one with a letter', () => {
    expect(unitReference('Depots', new Set(['depots', 'depots-2']))).toBe('depots-3');
    expect(unitReference('3rd floor', new Set())).toBe('unit-3rd-floor');
    expect(unitReference('！！', new Set())).toBe('unit');
    for (const name of ['Depots', '3rd floor', 'Ünïcode Site', 'x'.repeat(200)]) expect(unitReference(name, new Set())).toMatch(/^[a-z][a-z0-9-]{0,62}$/);
  });

  it('asks for a name, at least one business unit and no duplicates', () => {
    expect(organisationBody('', 'AUD', [{ id: 'a', name: 'A' }], 1)).toEqual({ problem: expect.stringMatching(/name of your organisation/) });
    expect(organisationBody('Riverside', 'AUD', [{ id: '', name: '' }], 1)).toEqual({ problem: expect.stringMatching(/at least one business unit/) });
    expect(organisationBody('Riverside', 'AUD', [{ id: 'a', name: 'Depots' }, { id: '', name: 'depots' }], 1)).toEqual({ problem: expect.stringMatching(/same name/) });
  });
});

describe('overview layout', () => {
  it('gives wide tables the full row and never leaves a hole in the grid', () => {
    const w = (type: string, title: string, metrics: number, series = 3) => ({ type, title, metrics: Array.from({ length: metrics }, (_, i) => `m${i}`), series: Array.from({ length: series }, (_, i) => ({ key: String(i), label: String(i), values: [] })) }) as never;
    expect([...wideWidgets([w('bar', 'A', 1), w('line', 'Trend', 1, 12), w('table', 'Big', 4)])]).toEqual(['Big']);
    expect([...wideWidgets([w('bar', 'A', 1), w('line', 'Trend', 1, 12), w('bar', 'B', 1)])]).toEqual(['Trend']);
    expect([...wideWidgets([w('bar', 'A', 1), w('bar', 'B', 1), w('bar', 'C', 1)])]).toEqual(['C']);
  });
});

describe('the use-case card', () => {
  const base: UseCaseSummary = {
    useCaseId: 'consult-notes-scribe',
    name: 'Consult notes scribe',
    type: 'embedded_feature',
    provider: 'Quillvet Systems',
    product: 'Quillvet practice record',
    businessUnitId: 'animal-hospitals',
    ownerName: 'Sarah Lindqvist',
    ownerEmail: 'sarah.lindqvist@wattlebrook.example',
    purpose: 'Draft a consult note for the vet to check, correct and sign.',
    risk: 'high',
    dataCategories: ['personal', 'confidential'],
    state: 'live',
    coverage: 'declared',
    approval: 'approved',
    approvalCurrent: true,
    signoffs: [
      { role: 'cto', decision: 'approve' },
      { role: 'compliance', decision: 'approve' },
    ],
    flags: [],
    reviewDue: false,
    lastReviewedAt: '2026-11-05T00:00:00.000Z',
    revision: 3,
    cardRevision: 2,
    cardHash: 'x',
    createdAt: '2026-06-01T00:00:00.000Z',
    updatedAt: '2026-11-05T00:00:00.000Z',
  };
  const record = { uses: 5870, activeUsers: 66, costMicros: 19_400_000_000, source: 'manual' as const };
  const draw = (useCase: UseCaseSummary, props: object = {}) =>
    renderToStaticMarkup(createElement(MemoryRouter, null, createElement(UseCaseCard, { useCase, unit: 'Animal hospitals', currency: 'AUD', ...props })));
  const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/\s+/g, ' ');

  it('shows who answers for it, what it is for, what it touches, who approved it and last month’s figures', () => {
    const html = draw(base, { figures: { month: '2026-11', record, limitMicros: 22_000_000_000 } });
    const t = text(html);
    for (const part of ['Use-case card', 'Consult notes scribe', 'Animal hospitals · AI feature inside an application', 'Sarah Lindqvist', 'Owner', 'Quillvet Systems', 'Supplier · Quillvet practice record', 'Draft a consult note', 'High', 'IT lead, Compliance lead', 'Declared', 'November 2026, as recorded', '5,870', '66', 'A$19,400 of A$22,000 monthly limit']) expect(t, part).toContain(part);
    // The small card opens the use case; nothing on it claims a connection that is not there.
    expect(html).toContain('href="/use-cases/consult-notes-scribe"');
    expect(html).toContain('data-testid="use-case-consult-notes-scribe"');
    expect(t).not.toMatch(/Connected|Enforced/);
  });

  it('shows a gap as a gap, never as nothing', () => {
    const bare: UseCaseSummary = { ...base, ownerName: undefined, ownerEmail: undefined, purpose: undefined, dataCategories: [], approval: 'none', approvalCurrent: undefined, signoffs: undefined };
    const t = text(draw(bare, { figures: { month: '2026-11', limitMicros: 0 } }));
    for (const part of ['No owner yet', 'Not written down yet.', 'None recorded', 'Not yet approved', 'No figures recorded.']) expect(t, part).toContain(part);
    // While the figures are loading, or cannot be read, the section is left out rather than shown empty.
    expect(text(draw(bare))).not.toContain('as recorded');
  });

  it('says where approval stands in a few words', () => {
    expect(approvalLine(base)).toEqual({ text: 'IT lead, Compliance lead', tone: 'ok' });
    expect(approvalLine({ ...base, approvalCurrent: false }).text).toBe('IT lead, Compliance lead · details changed since');
    expect(approvalLine({ ...base, approval: 'pending', signoffs: [{ role: 'cto', decision: 'approve' }, { role: 'compliance' }] })).toEqual({ text: 'Waiting for Compliance lead', tone: 'warn' });
    expect(approvalLine({ ...base, approval: 'rejected' }).tone).toBe('danger');
    expect(approvalLine({ ...base, approval: 'lapsed' })).toEqual({ text: 'Needs approving again', tone: 'warn' });
    // In use with no approval is worth a second look; an idea is simply not there yet.
    expect(approvalLine({ ...base, approval: 'none', signoffs: undefined }).tone).toBe('warn');
    expect(approvalLine({ ...base, state: 'idea', approval: 'none', signoffs: undefined })).toEqual({ text: 'Not yet approved', tone: 'neutral' });
  });

  it('carries every flag the list shows, and says when a month’s cost is over its limit', () => {
    const over = { month: '2026-11', record: { ...record, costMicros: 9_306_710_000 }, limitMicros: 9_000_000_000 };
    expect(overBudget(over)).toBe(true);
    expect(overBudget({ ...over, limitMicros: 0 })).toBe(false);
    expect(overBudget({ month: '2026-11', limitMicros: 9_000_000_000 })).toBe(false);
    expect(costLine(over, 'AUD')).toEqual({ text: 'A$9,307 of A$9,000 monthly limit · over the limit', percent: 103 });
    expect(costLine({ ...over, limitMicros: 0 }, 'AUD')).toEqual({ text: 'A$9,307 · no limit set', percent: null });
    expect(cardMoney(569_830_000, 'AUD')).toBe('A$569.83');
    const flagged: UseCaseSummary = { ...base, reviewDue: true, flags: [{ ruleId: 'owner_required', message: 'x', exception: false }] };
    const t = text(draw(flagged, { figures: over, attention: attention(flagged) }));
    for (const part of ['Flagged by a rule', 'Due for review', 'Over the monthly limit']) expect(t, part).toContain(part);
  });

  it('never words the demo’s simulated AWS link as a real connection, and says where a simulated reading came from', () => {
    const linked: UseCaseSummary = { ...base, coverage: 'enforced', awsAgent: { simulated: true } as never };
    const t = text(draw(linked, { figures: { month: '2026-11', record: { ...record, source: 'simulated-aws' }, limitMicros: 0 } }));
    expect(t).toContain('Enforced (simulated)');
    expect(t).toContain('Times used (simulated AWS)');
  });

  it('heads the use case’s own page as the full card, with the whole purpose and no link to itself', () => {
    const html = draw(base, { variant: 'full' });
    expect(html).toContain('data-testid="use-case-card-full"');
    expect(html).toContain('<h1 class="uc-card__name" data-testid="use-case-name">Consult notes scribe</h1>');
    expect(html).toContain('data-testid="use-case-state"');
    expect(html).toContain('data-testid="use-case-coverage"');
    expect(html).not.toContain('href="/use-cases/consult-notes-scribe"');
  });

  it('takes last month’s figures and the limit that applies, falling back to the default limit', () => {
    expect(previousMonth('2026-12')).toBe('2026-11');
    expect(previousMonth('2027-01')).toBe('2026-12');
    const budgets = { useCases: [{ useCaseId: 'a', name: 'A', limitMicros: 5, spentMicros: 0, explicit: true }], defaultUseCaseMonthlyLimitMicros: 9 };
    const records = [{ useCaseId: 'a', month: '2026-11', uses: 1 }, { useCaseId: 'a', month: '2026-10', uses: 2 }] as never[];
    expect(figuresFor('a', '2026-11', records, budgets)).toMatchObject({ month: '2026-11', record: { uses: 1 }, limitMicros: 5 });
    expect(figuresFor('b', '2026-11', records, budgets)).toEqual({ month: '2026-11', record: undefined, limitMicros: 9 });
    expect(figuresFor('b', '2026-11', records, undefined).limitMicros).toBe(0);
  });
});

describe('cards or list', () => {
  const store = (initial: Record<string, string> = {}) => {
    const kept = new Map(Object.entries(initial));
    return { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), kept };
  };

  it('starts with cards, and with cards again when what was remembered makes no sense', () => {
    expect(readRegisterView(store())).toBe('cards');
    expect(readRegisterView(store({ [REGISTER_VIEW_KEY]: 'table' }))).toBe('cards');
    expect(readRegisterView(undefined)).toBe('cards');
  });

  it('remembers the list once someone chooses it, and cards if they change back', () => {
    const s = store();
    writeRegisterView('list', s);
    expect(s.kept.get(REGISTER_VIEW_KEY)).toBe('list');
    expect(readRegisterView(s)).toBe('list');
    writeRegisterView('cards', s);
    expect(readRegisterView(s)).toBe('cards');
  });

  it('still works where the browser refuses storage: the choice lasts for the page only', () => {
    const refusing = { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('denied'); } };
    expect(readRegisterView(refusing)).toBe('cards');
    expect(() => writeRegisterView('list', refusing)).not.toThrow();
  });

  it('orders the cards by the chosen field, then by name', () => {
    const row = (name: string, risk: string, state: string, unit: string) => ({ name, risk, state, businessUnitId: unit, useCaseId: name }) as never as UseCaseSummary;
    const rows = [row('Beta', 'low', 'live', 'u2'), row('Alpha', 'critical', 'idea', 'u1'), row('Gamma', 'low', 'paused', 'u1')];
    const unit = (id: string | undefined) => (id === 'u1' ? 'Clinics' : 'Animal hospitals');
    const names = (sort: Parameters<typeof sortForCards>[1]) => sortForCards(rows, sort, unit).map((u) => u.name);
    expect(names('name')).toEqual(['Alpha', 'Beta', 'Gamma']);
    expect(names('risk')).toEqual(['Beta', 'Gamma', 'Alpha']);
    expect(names('risk-desc')).toEqual(['Alpha', 'Beta', 'Gamma']);
    expect(names('state')).toEqual(['Alpha', 'Beta', 'Gamma']);
    expect(names('unit')).toEqual(['Beta', 'Alpha', 'Gamma']);
  });
});
