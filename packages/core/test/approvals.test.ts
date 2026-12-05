// SPDX-License-Identifier: Apache-2.0
// Approvals through the API: asking, who signs, signing and rejecting, withdrawing, what an approval does to
// the use case, and exceptions to a rule.
import { describe, expect, it } from 'vitest';
import { approved, assessed, beforeNext, card, detail, live, ok, organisation, pathOf, refused, register, requestApproval, setRules, signAll, tick, type Org } from './domain-fixtures';

const decide = (org: Org, who: string, approvalId: string, body: Record<string, unknown> = { decision: 'approve' }) => org.as(who).post(`/api/v1/approvals/${approvalId}/decide`, body);

describe('asking for approval', () => {
  it('records who asked, the card as it stood and the roles that must sign', async () => {
    const org = await organisation();
    const u = await assessed(org, { risk: 'high', dataCategories: ['health'] });
    tick(org);
    const request = await requestApproval(org, u.useCaseId, { comment: '  Ready for the site pilot  ' });
    expect(request).toEqual({
      approvalId: request.approvalId,
      useCaseId: 'rostering-assistant',
      useCaseName: 'Rostering assistant',
      kind: 'use_case',
      state: 'pending',
      requestedBy: 'owner',
      requestedAt: '2026-12-02T10:00:01.000Z',
      comment: 'Ready for the site pilot',
      signoffs: [{ role: 'cto' }, { role: 'compliance' }],
      cardHash: u.cardHash,
      scope: { risk: 'high', sensitiveData: true },
    });
    expect(request.approvalId).toMatch(/^apr_[0-9a-z]{26}$/);
    expect(await detail(org, u.useCaseId)).toMatchObject({ state: 'assessed', approval: 'pending' });
    expect((await org.audit({ useCaseId: u.useCaseId }))[0]).toMatchObject({
      action: 'approval.request',
      actor: { type: 'human', id: 'owner' },
      target: { type: 'approval', id: request.approvalId },
      details: { kind: 'use_case', ruleId: null, signoffs: 'cto,compliance' },
    });
  });

  it('is refused for an idea, a retired use case, one already approved, and a malformed request', async () => {
    const org = await organisation();
    const idea = await register(org, { name: 'Only an idea' });
    expect(refused(await org.as('owner').post(pathOf(idea.useCaseId, '/approvals'), {}), 409, 'conflict').message).toBe('assess this use case before asking for approval');
    const done = await approved(org, { name: 'Done already' });
    expect(refused(await org.as('owner').post(pathOf(done.useCaseId, '/approvals'), {}), 409, 'conflict').message).toBe('this use case is already approved');
    ok(await org.as('cto').post(pathOf(done.useCaseId, '/retire')));
    expect(refused(await org.as('cto').post(pathOf(done.useCaseId, '/approvals'), {}), 409, 'conflict').message).toBe('this use case is retired');
    const a = await assessed(org, { name: 'Assessed' });
    expect(refused(await org.as('owner').post(pathOf(a.useCaseId, '/approvals'), { kind: 'blessing' }), 422, 'validation_failed').message).toBe('kind must be use_case or exception');
    refused(await org.as('owner').post(pathOf(a.useCaseId, '/approvals'), { comment: 'x'.repeat(2001) }), 422, 'validation_failed');
    refused(await org.as('owner').post(pathOf(a.useCaseId, '/approvals'), { comment: 7 }), 422, 'validation_failed');
    refused(await org.as('owner').post(pathOf('no-such-use-case', '/approvals'), {}), 404, 'not_found');
    expect(ok(await org.as('ceo').get('/api/v1/approvals?state=pending'))).toEqual([]);
  });

  it('allows one open request at a time', async () => {
    const org = await organisation();
    const u = await assessed(org);
    const first = await requestApproval(org, u.useCaseId);
    const e = refused(await org.as('cto').post(pathOf(u.useCaseId, '/approvals'), {}), 409, 'conflict');
    expect(e.message).toBe('there is already an open request for this, or the use case has just changed; reload and try again');
    expect(ok(await org.as('ceo').get(pathOf(u.useCaseId, '/approvals')))).toHaveLength(1);
    // Once it is decided, another can be made.
    ok(await decide(org, 'cto', first.approvalId, { decision: 'reject', comment: 'Not yet' }));
    tick(org);
    const second = await requestApproval(org, u.useCaseId);
    expect(second.approvalId).not.toBe(first.approvalId);
    expect(ok(await org.as('ceo').get(pathOf(u.useCaseId, '/approvals'))).map((a: { state: string }) => a.state)).toEqual(['pending', 'rejected']);
  });
});

describe('signing', () => {
  it('each listed role signs; the request stays open until the last one has', async () => {
    const org = await organisation();
    const u = await assessed(org, { risk: 'high' });
    const request = await requestApproval(org, u.useCaseId);
    tick(org);
    const afterFirst = ok(await decide(org, 'cto', request.approvalId, { decision: 'approve', comment: 'Technically sound' }));
    expect(afterFirst.state).toBe('pending');
    expect(afterFirst.decidedAt).toBeUndefined();
    expect(afterFirst.signoffs).toEqual([{ role: 'cto', decision: 'approve', by: 'cto', at: '2026-12-02T10:00:01.000Z', comment: 'Technically sound' }, { role: 'compliance' }]);
    expect(await detail(org, u.useCaseId)).toMatchObject({ state: 'assessed', approval: 'pending' });
    // The register's list says who has signed and who has not, without the names or comments: a card shows it.
    const listed = async () => (ok(await org.as('ceo').get('/api/v1/use-cases')) as Array<{ useCaseId: string; purpose?: string; signoffs?: unknown }>).find((x) => x.useCaseId === u.useCaseId)!;
    expect((await listed()).signoffs).toEqual([{ role: 'cto', decision: 'approve' }, { role: 'compliance' }]);
    tick(org);
    const afterSecond = ok(await decide(org, 'compliance', request.approvalId));
    expect((await listed()).signoffs).toEqual([{ role: 'cto', decision: 'approve' }, { role: 'compliance', decision: 'approve' }]);
    // ...and what the use case is for, so that a card needs no second request.
    expect((await listed()).purpose).toBe((await detail(org, u.useCaseId)).purpose);
    expect((await listed()).purpose).toBeTruthy();
    expect(afterSecond).toMatchObject({ state: 'approved', decidedAt: '2026-12-02T10:00:02.000Z' });
    expect(afterSecond.signoffs.map((s: { role: string; by: string; decision: string }) => [s.role, s.by, s.decision])).toEqual([['cto', 'cto', 'approve'], ['compliance', 'compliance', 'approve']]);
    expect(await detail(org, u.useCaseId)).toMatchObject({ state: 'approved', approval: 'approved', approvalCurrent: true, updatedAt: '2026-12-02T10:00:02.000Z' });
    const events = await org.audit({ useCaseId: u.useCaseId, action: 'approval.decide' });
    expect(events.map((e) => [e.actor.id, e.reason, e.details])).toEqual([
      ['compliance', 'approve', { state: 'approved', roles: 'compliance' }],
      ['cto', 'approve', { state: 'pending', roles: 'cto' }],
    ]);
  });

  it('a person holding several of the roles signs all of their lines at once', async () => {
    const org = await organisation();
    await setRules(org, { finance_signs_off: true });
    const u = await assessed(org, { risk: 'critical', dataCategories: ['health'] });
    const request = await requestApproval(org, u.useCaseId);
    expect(request.signoffs.map((s) => s.role)).toEqual(['cto', 'compliance', 'cfo', 'ceo']);
    const done = ok(await decide(org, 'founder', request.approvalId));
    expect(done.state).toBe('approved');
    expect(done.signoffs.map((s: { by: string }) => s.by)).toEqual(['founder', 'founder', 'founder', 'founder']);
    expect((await detail(org, u.useCaseId)).state).toBe('approved');
    expect((await org.audit({ action: 'approval.decide' }))[0]!.details).toEqual({ state: 'approved', roles: 'cto,compliance,cfo,ceo' });
  });

  it('a person signs only the lines still open for their roles', async () => {
    const org = await organisation();
    org.w.person('dual');
    await org.w.join(org.workspaceId, 'founder', 'dual', ['compliance', 'ceo']);
    const u = await assessed(org, { risk: 'critical' });
    const request = await requestApproval(org, u.useCaseId);
    ok(await decide(org, 'compliance', request.approvalId));
    const after = ok(await decide(org, 'dual', request.approvalId));
    expect(after.state).toBe('pending');
    expect(after.signoffs.map((s: { role: string; by?: string }) => [s.role, s.by])).toEqual([['cto', undefined], ['compliance', 'compliance'], ['ceo', 'dual']]);
  });

  it('refuses a role the request is not waiting for, naming the roles it is waiting for', async () => {
    const org = await organisation();
    const u = await assessed(org, { risk: 'high', dataCategories: ['health'] });
    const request = await requestApproval(org, u.useCaseId);
    const first = refused(await decide(org, 'cfo', request.approvalId), 403, 'forbidden');
    expect(first.message).toBe('this request is waiting for: IT lead, Compliance lead');
    expect(refused(await decide(org, 'ceo', request.approvalId, { decision: 'reject', comment: 'Not mine to reject' }), 403, 'forbidden').message).toBe('this request is waiting for: IT lead, Compliance lead');
    ok(await decide(org, 'cto', request.approvalId));
    expect(refused(await decide(org, 'cfo', request.approvalId), 403, 'forbidden').message).toBe('this request is waiting for: Compliance lead');
    // Someone who has already signed is not asked twice.
    expect(refused(await decide(org, 'cto', request.approvalId), 403, 'forbidden').message).toBe('this request is waiting for: Compliance lead');
    const record = ok(await org.as('ceo').get(pathOf(u.useCaseId, '/approvals')))[0];
    expect(record.signoffs.map((s: { decision?: string }) => s.decision)).toEqual(['approve', undefined]);
    expect(await org.audit({ action: 'approval.decide' })).toHaveLength(1);
  });

  it('validates the decision, and answers 404 or 409 for a request that is not open', async () => {
    const org = await organisation();
    const u = await assessed(org);
    const request = await requestApproval(org, u.useCaseId);
    expect(refused(await decide(org, 'cto', request.approvalId, {}), 422, 'validation_failed').message).toBe('decision must be approve or reject');
    refused(await decide(org, 'cto', request.approvalId, { decision: 'maybe' }), 422, 'validation_failed');
    refused(await decide(org, 'cto', request.approvalId, { decision: 'approve', comment: 'x'.repeat(2001) }), 422, 'validation_failed');
    refused(await decide(org, 'cto', 'apr_does_not_exist'), 404, 'not_found');
    ok(await decide(org, 'cto', request.approvalId));
    expect(refused(await decide(org, 'founder', request.approvalId), 409, 'conflict').message).toBe('this request has already been approved');
    expect(refused(await org.as('owner').post(`/api/v1/approvals/${request.approvalId}/withdraw`), 409, 'conflict').message).toBe('this request has already been approved');
  });
});

describe('rejecting', () => {
  it('needs a reason', async () => {
    const org = await organisation();
    const u = await assessed(org);
    const request = await requestApproval(org, u.useCaseId);
    for (const comment of [undefined, '', '   ']) {
      const e = refused(await decide(org, 'cto', request.approvalId, { decision: 'reject', comment }), 422, 'validation_failed');
      expect(e.message).toBe('say why the request is rejected');
    }
    expect((await detail(org, u.useCaseId)).approval).toBe('pending');
  });

  it('one rejection rejects the request, whoever else has signed or has yet to', async () => {
    const org = await organisation();
    const u = await assessed(org, { risk: 'critical' });
    const request = await requestApproval(org, u.useCaseId);
    ok(await decide(org, 'cto', request.approvalId));
    tick(org);
    const rejected = ok(await decide(org, 'compliance', request.approvalId, { decision: 'reject', comment: 'No privacy assessment on file' }));
    expect(rejected).toMatchObject({ state: 'rejected', decidedAt: '2026-12-02T10:00:01.000Z' });
    expect(rejected.signoffs).toMatchObject([{ role: 'cto', decision: 'approve' }, { role: 'compliance', decision: 'reject', by: 'compliance', comment: 'No privacy assessment on file' }, { role: 'ceo' }]);
    expect(rejected.signoffs[2]).toEqual({ role: 'ceo' });
    expect(await detail(org, u.useCaseId)).toMatchObject({ state: 'assessed', approval: 'rejected' });
    expect((await org.audit({ action: 'approval.decide' }))[0]).toMatchObject({ reason: 'reject', details: { state: 'rejected', roles: 'compliance' } });
    // The Chief executive can no longer sign it, and the use case cannot go live.
    refused(await decide(org, 'ceo', request.approvalId), 409, 'conflict');
    refused(await org.as('cto').post(pathOf(u.useCaseId, '/go-live')), 409, 'rule_blocked');
    // The card can be changed again, and approval asked for again.
    const changed = ok(await org.as('owner').put(pathOf(u.useCaseId), { card: card({ risk: 'high' }), expectedRevision: u.revision }));
    tick(org);
    const again = await requestApproval(org, u.useCaseId);
    expect(again.signoffs.map((s) => s.role)).toEqual(['cto', 'compliance']);
    expect(again.cardHash).toBe(changed.cardHash);
    expect((await detail(org, u.useCaseId)).approval).toBe('pending');
  });
});

describe('what an approval does to the use case', () => {
  it('the last signature and the move to approved happen together or not at all', async () => {
    const org = await organisation();
    const u = await assessed(org);
    const request = await requestApproval(org, u.useCaseId);
    // Someone confirms the entry between the approver reading it and their signature being stored.
    beforeNext(org.w.root.store, 'transact', async () => {
      ok(await org.as('owner').post(pathOf(u.useCaseId, '/review')));
    });
    const e = refused(await decide(org, 'cto', request.approvalId), 409, 'conflict');
    expect(e.message).toBe('this request or its use case was changed at the same time; reload and try again');
    const record = ok(await org.as('ceo').get(pathOf(u.useCaseId, '/approvals')))[0];
    expect(record).toMatchObject({ state: 'pending', signoffs: [{ role: 'cto' }] });
    expect(record.signoffs[0].decision).toBeUndefined();
    expect(await detail(org, u.useCaseId)).toMatchObject({ state: 'assessed', approval: 'pending' });
    expect(await org.audit({ action: 'approval.decide' })).toEqual([]);
    // Trying again succeeds and does both.
    expect(ok(await decide(org, 'cto', request.approvalId)).state).toBe('approved');
    expect(await detail(org, u.useCaseId)).toMatchObject({ state: 'approved', approval: 'approved' });
    // The request is no longer open: the card can be edited again.
    expect((await org.as('owner').put(pathOf(u.useCaseId), { card: card(), expectedRevision: (await detail(org, u.useCaseId)).revision })).status).toBe(200);
  });

  it('approving something already in use leaves it live and clears its flag', async () => {
    const org = await organisation();
    const u = await register(org, {}, { alreadyInUse: true });
    expect(u).toMatchObject({ state: 'live', approval: 'none', flags: [{ ruleId: 'approval_before_live' }] });
    const request = await requestApproval(org, u.useCaseId);
    expect(await detail(org, u.useCaseId)).toMatchObject({ state: 'live', approval: 'pending', flags: [{ ruleId: 'approval_before_live' }] });
    expect((await signAll(org, request)).state).toBe('approved');
    const after = await detail(org, u.useCaseId);
    expect(after).toMatchObject({ state: 'live', approval: 'approved', approvalCurrent: true, flags: [] });
    expect(after.revision).toBe(u.revision); // nothing about the entry itself changed
  });

  it('approving a paused use case leaves it paused', async () => {
    const org = await organisation();
    const u = await register(org, {}, { alreadyInUse: true });
    ok(await org.as('cto').post(pathOf(u.useCaseId, '/pause'), { reason: 'Until it is approved' }));
    expect((await signAll(org, await requestApproval(org, u.useCaseId))).state).toBe('approved');
    expect(await detail(org, u.useCaseId)).toMatchObject({ state: 'paused', approval: 'approved', flags: [] });
  });

  it('an approval still counts after a change that does not make the use case riskier', async () => {
    const org = await organisation();
    const u = await approved(org, { risk: 'medium' });
    expect(u).toMatchObject({ state: 'approved', approval: 'approved', approvalCurrent: true });
    // A reworded purpose and a lower risk: the card differs from the one that was signed, and that is shown.
    const changed = ok(await org.as('owner').put(pathOf(u.useCaseId), { card: card({ risk: 'low', purpose: 'Drafts the weekly roster.' }), expectedRevision: u.revision }));
    expect(changed).toMatchObject({ state: 'approved', approval: 'approved', approvalCurrent: false, flags: [] });
    expect((await org.audit({ useCaseId: u.useCaseId })).find((e) => e.action === 'useCase.card.update')!.details ?? {}).not.toHaveProperty('approvalLapsed');
    ok(await org.as('cto').post(pathOf(u.useCaseId, '/go-live')));
    expect(await detail(org, u.useCaseId)).toMatchObject({ state: 'live', approval: 'approved', flags: [] });
  });

  it('an approval lapses when an approved use case is changed to a higher risk: it cannot go live until approved again', async () => {
    const org = await organisation();
    const u = await approved(org);
    const changed = ok(await org.as('owner').put(pathOf(u.useCaseId), { card: card({ risk: 'critical' }), expectedRevision: u.revision }));
    expect(changed).toMatchObject({ state: 'assessed', approval: 'lapsed', approvalCurrent: false });
    expect((await org.audit({ useCaseId: u.useCaseId })).find((e) => e.action === 'useCase.card.update')).toMatchObject({ details: { approvalLapsed: true, state: 'assessed' } });
    expect(refused(await org.as('cto').post(pathOf(u.useCaseId, '/go-live')), 409, 'rule_blocked').details).toMatchObject({ ruleId: 'approval_before_live' });
    tick(org);
    const again = await requestApproval(org, u.useCaseId);
    expect(again.signoffs.map((s) => s.role)).toEqual(['cto', 'compliance', 'ceo']);
    expect(again.scope).toEqual({ risk: 'critical', sensitiveData: false });
    await signAll(org, again);
    expect(await detail(org, u.useCaseId)).toMatchObject({ state: 'approved', approval: 'approved', approvalCurrent: true });
    ok(await org.as('cto').post(pathOf(u.useCaseId, '/go-live')));
  });

  it('an approval lapses when a live use case starts handling information about people: it stays live and is flagged', async () => {
    const org = await organisation();
    const u = await live(org);
    expect(u).toMatchObject({ approval: 'approved', approvalCurrent: true });
    const changed = ok(await org.as('owner').put(pathOf(u.useCaseId), { card: card({ dataCategories: ['internal', 'health'] }), expectedRevision: u.revision }));
    expect(changed).toMatchObject({ state: 'live', approval: 'lapsed', approvalCurrent: false });
    expect(changed.flags).toEqual([{ ruleId: 'approval_before_live', message: 'Changed to something riskier since it was approved; it needs approving again.', exception: false }]);
    tick(org);
    const again = await requestApproval(org, u.useCaseId);
    expect(again.signoffs.map((s) => s.role)).toEqual(['cto', 'compliance']);
    expect(again.cardHash).toBe(changed.cardHash);
    // While the new request is open the use case shows as pending, and as in use without approval.
    expect(await detail(org, u.useCaseId)).toMatchObject({ state: 'live', approval: 'pending', flags: [{ ruleId: 'approval_before_live' }] });
    await signAll(org, again);
    expect(await detail(org, u.useCaseId)).toMatchObject({ state: 'live', approval: 'approved', approvalCurrent: true, flags: [] });
    // Going back to something less risky than was approved changes nothing.
    const back = await detail(org, u.useCaseId);
    expect(ok(await org.as('owner').put(pathOf(u.useCaseId), { card: card(), expectedRevision: back.revision }))).toMatchObject({ approval: 'approved', approvalCurrent: false, flags: [] });
  });
});

describe('withdrawing', () => {
  it('only the person who asked can withdraw; the use case is then as if nothing had been asked', async () => {
    const org = await organisation();
    const u = await assessed(org);
    const request = await requestApproval(org, u.useCaseId);
    for (const who of ['cto', 'founder', 'other-owner', 'admin']) {
      const e = refused(await org.as(who).post(`/api/v1/approvals/${request.approvalId}/withdraw`), 403, 'forbidden');
      expect(e.message).toBe('only the person who asked can withdraw a request');
    }
    tick(org);
    const withdrawn = ok(await org.as('owner').post(`/api/v1/approvals/${request.approvalId}/withdraw`));
    expect(withdrawn).toMatchObject({ state: 'withdrawn', decidedAt: '2026-12-02T10:00:01.000Z', signoffs: [{ role: 'cto' }] });
    expect(await detail(org, u.useCaseId)).toMatchObject({ state: 'assessed', approval: 'none' });
    expect((await org.audit({ useCaseId: u.useCaseId }))[0]).toMatchObject({ action: 'approval.withdraw', actor: { id: 'owner' }, target: { type: 'approval', id: request.approvalId } });
    expect(refused(await decide(org, 'cto', request.approvalId), 409, 'conflict').message).toBe('this request has already been withdrawn');
    refused(await org.as('owner').post('/api/v1/approvals/apr_does_not_exist/withdraw'), 404, 'not_found');
    // It no longer holds the place of the open request.
    tick(org);
    expect((await requestApproval(org, u.useCaseId, {}, 'cto')).state).toBe('pending');
  });

  it('a withdrawn request does not hide an earlier decision', async () => {
    const org = await organisation();
    const u = await live(org);
    ok(await org.as('owner').put(pathOf(u.useCaseId), { card: card({ purpose: 'Changed.' }), expectedRevision: u.revision }));
    tick(org);
    const again = await requestApproval(org, u.useCaseId);
    ok(await org.as('owner').post(`/api/v1/approvals/${again.approvalId}/withdraw`));
    expect(await detail(org, u.useCaseId)).toMatchObject({ approval: 'approved', approvalCurrent: false });
  });
});

describe('listing', () => {
  it('lists requests newest first, by state and by use case', async () => {
    const org = await organisation();
    const a = await assessed(org, { name: 'Alpha' });
    const b = await assessed(org, { name: 'Bravo' });
    const first = await requestApproval(org, a.useCaseId);
    tick(org);
    const second = await requestApproval(org, b.useCaseId);
    tick(org);
    ok(await decide(org, 'cto', first.approvalId));
    const all = await org.as('ceo').get('/api/v1/approvals');
    expect(all.body.data.map((r: { approvalId: string }) => r.approvalId)).toEqual([second.approvalId, first.approvalId]);
    expect(all.body.meta).toEqual({ count: 2 });
    expect(ok(await org.as('ceo').get('/api/v1/approvals?state=pending')).map((r: { useCaseId: string }) => r.useCaseId)).toEqual(['bravo']);
    expect(ok(await org.as('ceo').get('/api/v1/approvals?state=approved')).map((r: { useCaseId: string }) => r.useCaseId)).toEqual(['alpha']);
    expect(ok(await org.as('owner').get(pathOf('alpha', '/approvals'))).map((r: { approvalId: string }) => r.approvalId)).toEqual([first.approvalId]);
    refused(await org.as('owner').get(pathOf('zulu', '/approvals')), 404, 'not_found');
    // Storage details stay inside.
    for (const key of ['pk', 'sk', 'gsi1pk', 'gsi1sk', 'revision']) expect(all.body.data[0]).not.toHaveProperty(key);
  });
});

describe('exceptions to a rule', () => {
  const publicTool = { name: 'Public chatbot', type: 'public_tool', provider: 'Chat Example', dataCategories: ['personal'] };
  const exception = { kind: 'exception', ruleId: 'no_sensitive_data_in_public_tools' };

  it('can be asked for only where a rule allows one and the use case breaks it', async () => {
    const org = await organisation();
    const flagged = await register(org, publicTool);
    const clean = await register(org, { name: 'Clean' });
    const noRule = refused(await org.as('owner').post(pathOf(flagged.useCaseId, '/approvals'), { kind: 'exception' }), 422, 'validation_failed');
    expect(noRule.message).toBe('an exception can be requested for: no_sensitive_data_in_public_tools');
    refused(await org.as('owner').post(pathOf(flagged.useCaseId, '/approvals'), { kind: 'exception', ruleId: 'approval_before_live' }), 422, 'validation_failed');
    refused(await org.as('owner').post(pathOf(flagged.useCaseId, '/approvals'), { kind: 'exception', ruleId: 'owner_required' }), 422, 'validation_failed');
    const notBroken = refused(await org.as('owner').post(pathOf(clean.useCaseId, '/approvals'), exception), 409, 'conflict');
    expect(notBroken.message).toBe('this use case does not break the rule "No information about people in public AI tools"');
    // With the rule off there is nothing to be excused from.
    await setRules(org, { no_sensitive_data_in_public_tools: false });
    refused(await org.as('owner').post(pathOf(flagged.useCaseId, '/approvals'), exception), 409, 'conflict');
    ok(await org.as('cto').post(pathOf(flagged.useCaseId, '/retire')));
    await setRules(org, { no_sensitive_data_in_public_tools: true });
    expect(refused(await org.as('cto').post(pathOf(flagged.useCaseId, '/approvals'), exception), 409, 'conflict').message).toBe('this use case is retired');
    expect(ok(await org.as('ceo').get('/api/v1/approvals'))).toEqual([]);
  });

  it('is signed by the Compliance lead alone, whatever the risk, and does not change the lifecycle state', async () => {
    const org = await organisation();
    await setRules(org, { finance_signs_off: true });
    const u = await register(org, { ...publicTool, risk: 'critical' });
    const request = await requestApproval(org, u.useCaseId, exception);
    expect(request).toMatchObject({ kind: 'exception', ruleId: 'no_sensitive_data_in_public_tools', signoffs: [{ role: 'compliance' }] });
    expect((await org.audit({ useCaseId: u.useCaseId, action: 'approval.request' }))[0]).toMatchObject({ details: { kind: 'exception', ruleId: 'no_sensitive_data_in_public_tools', signoffs: 'compliance' } });
    expect(refused(await decide(org, 'cto', request.approvalId), 403, 'forbidden').message).toBe('this request is waiting for: Compliance lead');
    // An open exception request is not an approval of the use case: it still shows no approval, and its card can change.
    expect(await detail(org, u.useCaseId)).toMatchObject({ state: 'idea', approval: 'none' });
    expect(ok(await decide(org, 'compliance', request.approvalId)).state).toBe('approved');
    expect(await detail(org, u.useCaseId)).toMatchObject({ state: 'idea', approval: 'none', flags: [{ ruleId: 'no_sensitive_data_in_public_tools', exception: true }] });
  });

  it('runs alongside an approval request, one of each', async () => {
    const org = await organisation();
    const u = await assessed(org, publicTool);
    const approval = await requestApproval(org, u.useCaseId);
    const excuse = await requestApproval(org, u.useCaseId, exception);
    refused(await org.as('owner').post(pathOf(u.useCaseId, '/approvals'), exception), 409, 'conflict');
    refused(await org.as('owner').post(pathOf(u.useCaseId, '/approvals'), {}), 409, 'conflict');
    expect(ok(await org.as('ceo').get('/api/v1/approvals?state=pending'))).toHaveLength(2);
    // Deciding one leaves the other open.
    ok(await decide(org, 'compliance', excuse.approvalId));
    expect(await detail(org, u.useCaseId)).toMatchObject({ approval: 'pending', flags: [{ exception: true }] });
    await signAll(org, approval);
    expect(await detail(org, u.useCaseId)).toMatchObject({ state: 'approved', approval: 'approved', flags: [{ exception: true }] });
  });

  it('rejected: the flag stays; approved later: excused, and cannot be asked for twice', async () => {
    const org = await organisation();
    const u = await register(org, publicTool, { alreadyInUse: true });
    const first = await requestApproval(org, u.useCaseId, exception);
    refused(await decide(org, 'compliance', first.approvalId, { decision: 'reject' }), 422, 'validation_failed');
    expect(ok(await decide(org, 'compliance', first.approvalId, { decision: 'reject', comment: 'Use the licensed assistant instead' })).state).toBe('rejected');
    const flags = async () => Object.fromEntries((await detail(org, u.useCaseId)).flags.map((f) => [f.ruleId, f.exception]));
    expect(await flags()).toEqual({ approval_before_live: false, no_sensitive_data_in_public_tools: false });
    tick(org);
    const second = await requestApproval(org, u.useCaseId, exception);
    ok(await decide(org, 'compliance', second.approvalId));
    // The exception excuses that rule only: the use case is still in use without approval.
    expect(await flags()).toEqual({ approval_before_live: false, no_sensitive_data_in_public_tools: true });
    expect(ok(await org.as('ceo').get('/api/v1/use-cases?flagged=true')).map((x: { useCaseId: string }) => x.useCaseId)).toEqual([u.useCaseId]);
    expect(refused(await org.as('owner').post(pathOf(u.useCaseId, '/approvals'), exception), 409, 'conflict').message).toBe('this use case already has an approved exception to that rule');
  });

  it('the person who asked cannot grant their own exception', async () => {
    const org = await organisation();
    org.w.person('pat');
    await org.w.join(org.workspaceId, 'founder', 'pat', ['owner', 'compliance']);
    const u = await register(org, { ...publicTool, ownerEmail: 'pat@example.org' });
    const request = await requestApproval(org, u.useCaseId, exception, 'pat');
    expect(refused(await decide(org, 'pat', request.approvalId), 403, 'self_approval_forbidden').details).toEqual({ ruleId: 'independent_approval' });
    expect(ok(await decide(org, 'compliance', request.approvalId)).state).toBe('approved');
  });

  it('withdrawing an exception request leaves the flag as it was', async () => {
    const org = await organisation();
    const u = await register(org, publicTool);
    const request = await requestApproval(org, u.useCaseId, exception);
    expect(ok(await org.as('owner').post(`/api/v1/approvals/${request.approvalId}/withdraw`)).state).toBe('withdrawn');
    expect((await detail(org, u.useCaseId)).flags).toEqual([{ ruleId: 'no_sensitive_data_in_public_tools', message: 'A public AI tool recorded as handling information about people.', exception: false }]);
    expect((await requestApproval(org, u.useCaseId, exception)).state).toBe('pending');
  });
});
