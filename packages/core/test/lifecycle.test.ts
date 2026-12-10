// SPDX-License-Identifier: Apache-2.0
// Lifecycle steps through the API: idea → assessed → approved → live ⇄ paused → retired, pausing many at once,
// and confirming an entry is still accurate.
import { describe, expect, it } from 'vitest';
import type { UseCaseState } from '@acp/contracts';
import { PAUSE_NOTICE } from '../src/services/lifecycle';
import { approved, assessed, card, days, detail, live, ok, organisation, pathOf, refused, register, setRules, tick, type Org } from './domain-fixtures';

const STATES: UseCaseState[] = ['idea', 'assessed', 'approved', 'live', 'paused', 'retired'];

/** A use case brought to `state` the way a person would. */
async function inState(org: Org, state: UseCaseState): Promise<string> {
  const name = `In state ${state}`;
  if (state === 'idea') return (await register(org, { name })).useCaseId;
  if (state === 'assessed') return (await assessed(org, { name })).useCaseId;
  if (state === 'approved') return (await approved(org, { name })).useCaseId;
  const id = (await live(org, { name })).useCaseId;
  if (state === 'paused') ok(await org.as('cto').post(pathOf(id, '/pause'), { reason: 'Set up for a test' }));
  if (state === 'retired') ok(await org.as('cto').post(pathOf(id, '/retire')));
  return id;
}

type Outcome = { to: UseCaseState; audited: string | null } | { status: 409; code: 'conflict' | 'rule_blocked'; message: string; ruleId?: string };
const moves = (to: UseCaseState, audited: string | null): Outcome => ({ to, audited });
const conflict = (message: string): Outcome => ({ status: 409, code: 'conflict', message });
const blocked = (ruleId: string, message: string): Outcome => ({ status: 409, code: 'rule_blocked', message, ruleId });

/** Every step from every state, with the rules as a new workspace has them. */
const TRANSITIONS: Record<string, Record<UseCaseState, Outcome>> = {
  assess: {
    idea: moves('assessed', 'useCase.assess'),
    assessed: conflict('only an idea can be assessed; this use case is assessed'),
    approved: conflict('only an idea can be assessed; this use case is approved'),
    live: conflict('only an idea can be assessed; this use case is live'),
    paused: conflict('only an idea can be assessed; this use case is paused'),
    retired: conflict('only an idea can be assessed; this use case is retired'),
  },
  'go-live': {
    idea: blocked('approval_before_live', 'this use case needs to be approved before it goes live'),
    assessed: blocked('approval_before_live', 'this use case needs to be approved before it goes live'),
    approved: moves('live', 'useCase.goLive'),
    live: moves('live', null),
    paused: conflict('this use case is paused; resume it instead'),
    retired: conflict('this use case is retired'),
  },
  pause: {
    idea: conflict('only a live use case, or one linked to an AWS agent, can be paused; this one is idea'),
    assessed: conflict('only a live use case, or one linked to an AWS agent, can be paused; this one is assessed'),
    approved: conflict('only a live use case, or one linked to an AWS agent, can be paused; this one is approved'),
    live: moves('paused', 'useCase.pause'),
    paused: moves('paused', null),
    retired: conflict('this use case is retired'),
  },
  resume: {
    idea: conflict('this use case is not paused'),
    assessed: conflict('this use case is not paused'),
    approved: conflict('this use case is not paused'),
    live: conflict('this use case is not paused'),
    paused: moves('live', 'useCase.resume'),
    retired: conflict('this use case is not paused'),
  },
  retire: {
    idea: moves('retired', 'useCase.retire'),
    assessed: moves('retired', 'useCase.retire'),
    approved: moves('retired', 'useCase.retire'),
    live: moves('retired', 'useCase.retire'),
    paused: moves('retired', 'useCase.retire'),
    retired: moves('retired', null),
  },
  review: {
    idea: moves('idea', 'useCase.review'),
    assessed: moves('assessed', 'useCase.review'),
    approved: moves('approved', 'useCase.review'),
    live: moves('live', 'useCase.review'),
    paused: moves('paused', 'useCase.review'),
    retired: conflict('this use case is retired'),
  },
};

describe('lifecycle steps', () => {
  for (const [step, byState] of Object.entries(TRANSITIONS)) {
    for (const state of STATES) {
      const outcome = byState[state];
      const title = 'to' in outcome ? (outcome.audited ? `→ ${outcome.to}` : 'changes nothing') : `refused (${outcome.code})`;
      it(`${step} from ${state}: ${title}`, async () => {
        const org = await organisation();
        const id = await inState(org, state);
        const before = await detail(org, id);
        const eventsBefore = (await org.audit({ useCaseId: id })).length;
        tick(org);
        const r = await org.as('cto').post(pathOf(id, `/${step}`), step === 'pause' ? { reason: 'Vendor outage' } : undefined);
        const after = await detail(org, id);
        const events = await org.audit({ useCaseId: id });
        if ('to' in outcome) {
          const data = ok(r);
          expect(step === 'pause' ? data.useCase.state : data.state).toBe(outcome.to);
          expect(after.state).toBe(outcome.to);
          if (outcome.audited) {
            expect(events).toHaveLength(eventsBefore + 1);
            expect(events[0]).toMatchObject({ action: outcome.audited, actor: { type: 'human', id: 'cto' }, target: { type: 'use_case', id }, outcome: 'success', at: '2026-12-02T10:00:01.000Z' });
            expect(after.revision).toBe(before.revision + 1);
          } else {
            expect(events).toHaveLength(eventsBefore);
            expect(after.revision).toBe(before.revision);
          }
        } else {
          const e = refused(r, outcome.status, outcome.code);
          expect(e.message).toBe(outcome.message);
          if (outcome.ruleId) expect(e.details).toEqual({ ruleId: outcome.ruleId });
          expect(after).toEqual(before);
          expect(events).toHaveLength(eventsBefore);
        }
      });
    }
  }

  it('answers 404 for a use case that is not there', async () => {
    const org = await organisation();
    for (const step of Object.keys(TRANSITIONS)) refused(await org.as('cto').post(pathOf('no-such-use-case', `/${step}`), { reason: 'Vendor outage' }), 404, 'not_found');
  });

  it('walks the whole path, leaving one audit event per step', async () => {
    const org = await organisation();
    const u = await register(org, {}, { by: 'owner' });
    const id = u.useCaseId;
    const step = async (who: string, path: string, body?: unknown) => {
      tick(org);
      return ok(await org.as(who).post(path, body), path.endsWith('/approvals') ? 201 : 200);
    };
    await step('cto', pathOf(id, '/assess'));
    const request = await step('owner', pathOf(id, '/approvals'), { comment: 'Ready for sign-off' });
    await step('cto', `/api/v1/approvals/${request.approvalId}/decide`, { decision: 'approve' });
    expect((await detail(org, id)).state).toBe('approved');
    await step('owner', pathOf(id, '/go-live'));
    await step('compliance', pathOf(id, '/pause'), { reason: 'Privacy question raised' });
    await step('cto', pathOf(id, '/resume'));
    await step('owner', pathOf(id, '/review'));
    await step('cto', pathOf(id, '/retire'));
    expect(await org.actions(id)).toEqual(['useCase.register', 'useCase.assess', 'approval.request', 'approval.decide', 'useCase.goLive', 'useCase.pause', 'useCase.resume', 'useCase.review', 'useCase.retire']);
    expect((await org.audit({ useCaseId: id })).map((e) => e.actor.id).reverse()).toEqual(['owner', 'cto', 'owner', 'cto', 'owner', 'compliance', 'cto', 'owner', 'cto']);
    // Retiring keeps the card and the history.
    const retired = await detail(org, id);
    expect(retired).toMatchObject({ state: 'retired', flags: [], reviewDue: false, card: u.card });
    expect(ok(await org.as('ceo').get(pathOf(id, '/approvals')))).toHaveLength(1);
  });
});

describe('pausing', () => {
  it('needs a reason, keeps it with the entry and says plainly that nothing was switched off', async () => {
    const org = await organisation();
    const u = await live(org);
    for (const reason of [undefined, '', '  ', 'no', 42, 'x'.repeat(501)]) {
      const e = refused(await org.as('cto').post(pathOf(u.useCaseId, '/pause'), reason === undefined ? {} : { reason }), 422, 'validation_failed');
      expect(e.message).toBe('give a reason for pausing (3-500 characters)');
    }
    expect((await detail(org, u.useCaseId)).state).toBe('live');
    days(org, 1);
    const r = ok(await org.as('compliance').post(pathOf(u.useCaseId, '/pause'), { reason: '  Privacy complaint under review  ' }));
    expect(r.notice).toBe('Recorded as paused. Agent Control Plane is not connected to the tool, so it has not been switched off: do that with its provider or owner.');
    expect(r.notice).toBe(PAUSE_NOTICE);
    expect(r.useCase).toMatchObject({ state: 'paused', pausedReason: 'Privacy complaint under review', coverage: 'declared' });
    expect((await org.audit({ useCaseId: u.useCaseId }))[0]).toMatchObject({ action: 'useCase.pause', reason: 'Privacy complaint under review', actor: { id: 'compliance' } });
    // A paused use case that was approved is still approved, and still counts as in use for the rules.
    expect(await detail(org, u.useCaseId)).toMatchObject({ state: 'paused', approval: 'approved', flags: [] });
    const resumed = ok(await org.as('cto').post(pathOf(u.useCaseId, '/resume')));
    expect(resumed.state).toBe('live');
    expect(resumed.pausedReason).toBeUndefined();
  });

  it('pausing again does not replace the reason', async () => {
    const org = await organisation();
    const u = await live(org);
    ok(await org.as('cto').post(pathOf(u.useCaseId, '/pause'), { reason: 'First reason' }));
    const again = ok(await org.as('compliance').post(pathOf(u.useCaseId, '/pause'), { reason: 'Second reason' }));
    expect(again.useCase).toMatchObject({ state: 'paused', pausedReason: 'First reason' });
    expect((await org.audit({ useCaseId: u.useCaseId, action: 'useCase.pause' })).map((e) => e.reason)).toEqual(['First reason']);
  });

  it('a use case recorded as already in use can be paused and resumed without ever being approved', async () => {
    const org = await organisation();
    const u = await register(org, {}, { alreadyInUse: true });
    expect(ok(await org.as('cto').post(pathOf(u.useCaseId, '/pause'), { reason: 'Not yet assessed' })).useCase.state).toBe('paused');
    expect(await detail(org, u.useCaseId)).toMatchObject({ state: 'paused', approval: 'none', flags: [{ ruleId: 'approval_before_live', exception: false }] });
    expect(ok(await org.as('cto').post(pathOf(u.useCaseId, '/resume'))).state).toBe('live');
  });
});

describe('pausing many at once', () => {
  async function mixed(): Promise<Org> {
    const org = await organisation();
    ok(await org.as('admin').put('/api/v1/organisation', { businessUnits: [{ id: 'whole-organisation', name: 'Whole organisation' }, { id: 'operations', name: 'Operations' }] }));
    const inUse = { alreadyInUse: true };
    await register(org, { name: 'Visit notes', businessUnitId: 'operations', provider: 'Microsoft' }, inUse);
    await register(org, { name: 'Roster helper', businessUnitId: 'operations', provider: 'Example Provider', ownerEmail: 'other-owner@example.org' }, inUse);
    await register(org, { name: 'Finance copilot', provider: 'microsoft', ownerEmail: 'other-owner@example.org' }, inUse);
    await register(org, { name: 'Operations idea', businessUnitId: 'operations', provider: 'Microsoft' });
    const paused = await register(org, { name: 'Already paused', businessUnitId: 'operations', provider: 'MICROSOFT' }, inUse);
    ok(await org.as('cto').post(pathOf(paused.useCaseId, '/pause'), { reason: 'Earlier pause' }));
    const retired = await register(org, { name: 'Retired tool', businessUnitId: 'operations', provider: 'Microsoft' }, inUse);
    ok(await org.as('cto').post(pathOf(retired.useCaseId, '/retire')));
    return org;
  }
  const states = async (org: Org) => Object.fromEntries(ok(await org.as('cto').get('/api/v1/use-cases')).map((u: { useCaseId: string; state: string }) => [u.useCaseId, u.state]));

  it('pauses every live use case of a business unit', async () => {
    const org = await mixed();
    const r = ok(await org.as('cto').post('/api/v1/pauses', { businessUnitId: 'operations', reason: 'Site system outage' }));
    expect(r.paused.sort()).toEqual(['roster-helper', 'visit-notes']);
    expect(r.skipped).toEqual([]);
    expect(r.notice).toBe(PAUSE_NOTICE);
    expect(await states(org)).toEqual({ 'visit-notes': 'paused', 'roster-helper': 'paused', 'finance-copilot': 'live', 'operations-idea': 'idea', 'already-paused': 'paused', 'retired-tool': 'retired' });
    const events = await org.audit({ action: 'useCase.pause' });
    expect(events.filter((e) => e.reason === 'Site system outage').map((e) => e.useCaseId).sort()).toEqual(['roster-helper', 'visit-notes']);
    expect((await detail(org, 'already-paused')).pausedReason).toBe('Earlier pause');
  });

  it('pauses every live use case of a provider, whatever the capitals', async () => {
    const org = await mixed();
    const r = ok(await org.as('compliance').post('/api/v1/pauses', { provider: 'MicroSoft', reason: 'Provider incident' }));
    expect(r.paused.sort()).toEqual(['finance-copilot', 'visit-notes']);
    expect(r.skipped).toEqual([]);
    expect(await states(org)).toMatchObject({ 'visit-notes': 'paused', 'finance-copilot': 'paused', 'roster-helper': 'live', 'operations-idea': 'idea' });
    // A provider is matched whole, not as part of a name.
    expect(ok(await org.as('cto').post('/api/v1/pauses', { provider: 'Example', reason: 'Provider incident' })).paused).toEqual([]);
  });

  it('skips what the caller may not pause and says which', async () => {
    const org = await mixed();
    const r = ok(await org.as('owner').post('/api/v1/pauses', { businessUnitId: 'operations', reason: 'Night shift only' }));
    expect(r).toEqual({ paused: ['visit-notes'], skipped: ['roster-helper'], notAppliedAtAws: [], notice: PAUSE_NOTICE });
    expect(await states(org)).toMatchObject({ 'visit-notes': 'paused', 'roster-helper': 'live' });
    const provider = ok(await org.as('other-owner').post('/api/v1/pauses', { provider: 'microsoft', reason: 'Night shift only' }));
    expect(provider).toMatchObject({ paused: ['finance-copilot'], skipped: [] }); // visit-notes is already paused
  });

  it('is refused for people who cannot pause anything, and for a request that does not say what to pause', async () => {
    const org = await mixed();
    for (const who of ['ceo', 'cfo']) refused(await org.as(who).post('/api/v1/pauses', { businessUnitId: 'operations', reason: 'Not allowed' }), 403, 'forbidden');
    const bad: Array<[Record<string, unknown>, string]> = [
      [{ reason: 'No selector' }, 'choose either a business unit or a provider'],
      [{ businessUnitId: 'operations', provider: 'Microsoft', reason: 'Both' }, 'choose either a business unit or a provider'],
      [{ businessUnitId: 7, reason: 'Not text' }, 'businessUnitId or provider must be text'],
      [{ provider: ['Microsoft'], reason: 'Not text' }, 'businessUnitId or provider must be text'],
      [{ businessUnitId: 'operations' }, 'give a reason for pausing (3-500 characters)'],
      [{ provider: 'Microsoft', reason: 'x' }, 'give a reason for pausing (3-500 characters)'],
    ];
    for (const [body, message] of bad) expect(refused(await org.as('cto').post('/api/v1/pauses', body), 422, 'validation_failed').message).toBe(message);
    expect(await states(org)).toMatchObject({ 'visit-notes': 'live', 'roster-helper': 'live', 'finance-copilot': 'live' });
    expect(ok(await org.as('cto').post('/api/v1/pauses', { businessUnitId: 'warehouse', reason: 'Nothing there' }))).toMatchObject({ paused: [], skipped: [] });
  });
});

describe('confirming an entry', () => {
  it('is due six months after it was last changed or confirmed, and confirming it starts the six months again', async () => {
    const org = await organisation();
    const u = await register(org, {}, { alreadyInUse: true });
    days(org, 181); // 2027-06-01
    expect(await detail(org, u.useCaseId)).toMatchObject({ reviewDue: false, lastReviewedAt: '2026-12-02T10:00:00.000Z' });
    days(org, 1); // 2027-06-02, six months to the minute
    expect((await detail(org, u.useCaseId)).reviewDue).toBe(true);
    expect(ok(await org.as('ceo').get('/api/v1/use-cases?reviewDue=true')).map((x: { useCaseId: string }) => x.useCaseId)).toEqual([u.useCaseId]);

    const reviewed = ok(await org.as('owner').post(pathOf(u.useCaseId, '/review')));
    expect(reviewed).toMatchObject({ reviewDue: false, lastReviewedAt: '2027-06-02T10:00:00.000Z', state: 'live' });
    expect((await org.audit({ useCaseId: u.useCaseId }))[0]).toMatchObject({ action: 'useCase.review', actor: { id: 'owner' } });
    expect(ok(await org.as('ceo').get('/api/v1/use-cases?reviewDue=true'))).toEqual([]);
    days(org, 182);
    expect((await detail(org, u.useCaseId)).reviewDue).toBe(false); // 2027-12-01
    days(org, 1);
    expect((await detail(org, u.useCaseId)).reviewDue).toBe(true);
  });

  it('changing the card counts as confirming it; a lifecycle step does not', async () => {
    const org = await organisation();
    const u = await register(org);
    days(org, 100);
    ok(await org.as('cto').post(pathOf(u.useCaseId, '/assess')));
    expect((await detail(org, u.useCaseId)).lastReviewedAt).toBe('2026-12-02T10:00:00.000Z');
    days(org, 100);
    expect((await detail(org, u.useCaseId)).reviewDue).toBe(true);
    const saved = ok(await org.as('owner').put(pathOf(u.useCaseId), { card: card({ purpose: 'Still drafting rosters.' }), expectedRevision: 2 }));
    expect(saved).toMatchObject({ reviewDue: false, lastReviewedAt: '2027-06-20T10:00:00.000Z' });
  });

  it('is never due with the rule switched off, nor for a retired use case', async () => {
    const org = await organisation();
    const kept = await register(org, { name: 'Kept' });
    const gone = await register(org, { name: 'Gone' });
    ok(await org.as('cto').post(pathOf(gone.useCaseId, '/retire')));
    days(org, 400);
    expect((await detail(org, kept.useCaseId)).reviewDue).toBe(true);
    expect((await detail(org, gone.useCaseId)).reviewDue).toBe(false);
    await setRules(org, { review_every_six_months: false });
    expect((await detail(org, kept.useCaseId)).reviewDue).toBe(false);
    expect(ok(await org.as('ceo').get('/api/v1/use-cases?reviewDue=true'))).toEqual([]);
    await setRules(org, { review_every_six_months: true });
    expect((await detail(org, kept.useCaseId)).reviewDue).toBe(true);
  });

  it('can be done by the owner, the register keeper or the administrator, and by nobody else', async () => {
    const org = await organisation();
    const u = await register(org);
    for (const who of ['ceo', 'cfo', 'compliance', 'other-owner']) refused(await org.as(who).post(pathOf(u.useCaseId, '/review')), 403, 'forbidden');
    expect((await org.as('owner').post(pathOf(u.useCaseId, '/review'))).status).toBe(200);
    expect((await org.as('cto').post(pathOf(u.useCaseId, '/review'))).status).toBe(200);
  });
});
