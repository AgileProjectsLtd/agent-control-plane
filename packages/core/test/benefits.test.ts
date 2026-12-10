// SPDX-License-Identifier: Apache-2.0
// Benefit evidence and its validation by Finance: what a claim must contain, how amounts are worked out, how a
// claim is corrected, and who may confirm it.
import { describe, expect, it } from 'vitest';
import * as benefits from '../src/services/benefits';
import { benefitBody, errorOf, failNext, ok, organisation, pathOf, refused, register, setRules, tick, type Org } from './domain-fixtures';

const ID = 'rostering-assistant';
const base = benefitBody('ref-001', { type: 'realised_cost_saving', quantity: 10, unit: 'hours', unitValueMicros: 1000 });

async function ready(): Promise<{ org: Org; cfo: Awaited<ReturnType<Org['principal']>>; owner: Awaited<ReturnType<Org['principal']>> }> {
  const org = await organisation();
  await register(org, {}, { alreadyInUse: true });
  return { org, cfo: await org.principal('cfo'), owner: await org.principal('owner') };
}

describe('entering a benefit', () => {
  it('needs a use case that exists', async () => {
    const { org } = await ready();
    expect(await errorOf(benefits.createBenefit(org.ctx, 'ghost', base, 'owner'))).toMatchObject({ code: 'not_found', status: 404 });
  });

  const cases: Array<[string, Record<string, unknown>, RegExp]> = [
    ['unknown type', { type: 'synergy' }, /^type must be one of realised_cost_saving/],
    ['bad periodStart', { periodStart: '2026/11/01' }, /^periodStart must be YYYY-MM-DD$/],
    ['missing periodEnd', { periodEnd: undefined }, /^periodEnd must be YYYY-MM-DD$/],
    ['end before start', { periodStart: '2026-11-30', periodEnd: '2026-11-01' }, /^periodEnd precedes periodStart$/],
    ['negative quantity', { quantity: -1 }, /^quantity must be a non-negative number$/],
    ['infinite quantity', { quantity: Infinity }, /^quantity must be a non-negative number$/],
    ['string quantity', { quantity: '5' }, /^quantity must be a non-negative number$/],
    ['empty unit', { unit: '' }, /^unit required$/],
    ['long unit', { unit: 'u'.repeat(31) }, /^unit required$/],
    ['fractional unit value', { unitValueMicros: 1.5 }, /^unitValueMicros must be a non-negative integer or null$/],
    ['negative unit value', { unitValueMicros: -1 }, /^unitValueMicros must be a non-negative integer or null$/],
    ['short evidence', { evidence: 'ab' }, /^evidence must be 3-4000 characters$/],
    ['long assumptions', { assumptions: 'a'.repeat(4001) }, /^assumptions must be 3-4000 characters$/],
    ['bad attributionRef', { attributionRef: 'has space' }, /^attributionRef must be a unique reference/],
    ['short attributionRef', { attributionRef: 'ab' }, /^attributionRef must be a unique reference/],
    ['margin on non-revenue', { marginPercent: 20 }, /^marginPercent applies only to revenue_uplift$/],
    ['margin over 100', { type: 'revenue_uplift', marginPercent: 101 }, /^marginPercent must be an integer 0-100$/],
    ['fractional margin', { type: 'revenue_uplift', marginPercent: 12.5 }, /^marginPercent must be an integer 0-100$/],
    ['gross revenue without margin', { type: 'revenue_uplift' }, /^revenue_uplift requires marginPercent/],
  ];
  for (const [name, patch, message] of cases) {
    it(`refuses ${name}`, async () => {
      const { org } = await ready();
      const e = await errorOf(benefits.createBenefit(org.ctx, ID, { ...base, ...patch }, 'owner'));
      expect(e).toMatchObject({ code: 'validation_failed', status: 422 });
      expect(e.message).toMatch(message);
      expect(await benefits.listBenefits(org.ctx)).toEqual([]);
      expect(await org.audit({ action: 'benefit.create' })).toEqual([]);
    });
  }

  it('works out cash amounts, keeps non-cash and unvalued benefits out of the money, and adjusts revenue for margin', async () => {
    const { org } = await ready();
    const cash = await benefits.createBenefit(org.ctx, ID, base, 'owner');
    expect(cash).toMatchObject({ useCaseId: ID, businessUnitId: 'whole-organisation', version: 1, state: 'claimed', amountMicros: 10_000, monetary: true, createdBy: 'owner', createdAt: '2026-12-02T10:00:00.000Z', supersedes: undefined });
    expect(cash.benefitId).toMatch(/^ben_/);
    expect(cash).not.toHaveProperty('marginPercent');

    const capacity = await benefits.createBenefit(org.ctx, ID, { ...base, type: 'capacity_released', attributionRef: 'ref-cap' }, 'owner');
    expect(capacity).toMatchObject({ amountMicros: null, monetary: false, unitValueMicros: 1000 });
    for (const type of ['quality', 'risk', 'working_capital']) {
      const r = await benefits.createBenefit(org.ctx, ID, { ...base, type, attributionRef: `ref-${type}` }, 'owner');
      expect(r, type).toMatchObject({ amountMicros: null, monetary: false });
    }
    const unvalued = await benefits.createBenefit(org.ctx, ID, { ...base, type: 'avoided_cost', unitValueMicros: null, attributionRef: 'ref-unvalued' }, 'owner');
    expect(unvalued).toMatchObject({ amountMicros: null, monetary: false, unitValueMicros: null });
    const missingValue = await benefits.createBenefit(org.ctx, ID, { ...base, unitValueMicros: undefined, attributionRef: 'ref-missing' }, 'owner');
    expect(missingValue.unitValueMicros).toBeNull();

    const revenue = await benefits.createBenefit(org.ctx, ID, { ...base, type: 'revenue_uplift', quantity: 3, unitValueMicros: 1001, marginPercent: 25, attributionRef: 'ref-rev' }, 'owner');
    expect(revenue).toMatchObject({ grossAmountMicros: 3003, marginPercent: 25, amountMicros: 751, monetary: true });
    const zeroMargin = await benefits.createBenefit(org.ctx, ID, { ...base, type: 'revenue_uplift', marginPercent: 0, attributionRef: 'ref-rev0' }, 'owner');
    expect(zeroMargin).toMatchObject({ amountMicros: 0, grossAmountMicros: 10_000, monetary: true });
    const unpricedRevenue = await benefits.createBenefit(org.ctx, ID, { ...base, type: 'revenue_uplift', unitValueMicros: null, attributionRef: 'ref-rev-null' }, 'owner');
    expect(unpricedRevenue).toMatchObject({ amountMicros: null, monetary: false });
    const rounded = await benefits.createBenefit(org.ctx, ID, { ...base, quantity: 0.5, unitValueMicros: 3, attributionRef: 'ref-round' }, 'owner');
    expect(rounded.amountMicros).toBe(2);
  });

  it('records who entered it and what it was worth', async () => {
    const { org } = await ready();
    const b = await benefits.createBenefit(org.ctx, ID, base, 'owner');
    const [event] = await org.audit({ action: 'benefit.create' });
    expect(event).toMatchObject({ actor: { type: 'human', id: 'owner' }, target: { type: 'benefit', id: b.benefitId }, outcome: 'success', useCaseId: ID, details: { type: 'realised_cost_saving', version: 1, amountMicros: 10_000 } });
    // The evidence itself stays on the benefit; the audit trail does not repeat it.
    expect(JSON.stringify(event)).not.toContain(base.evidence);
  });

  it('refuses a second benefit under the same reference', async () => {
    const { org } = await ready();
    await benefits.createBenefit(org.ctx, ID, base, 'owner');
    const e = await errorOf(benefits.createBenefit(org.ctx, ID, { ...base, type: 'avoided_cost' }, 'cto'));
    expect(e).toMatchObject({ code: 'conflict', status: 409, message: 'attributionRef already used: duplicate benefit attribution is not permitted' });
    expect(await benefits.listBenefits(org.ctx)).toHaveLength(1);
    // Not on another use case either: the reference is the organisation's, not the use case's.
    await register(org, { name: 'Second' }, { alreadyInUse: true });
    expect(await errorOf(benefits.createBenefit(org.ctx, 'second', base, 'owner'))).toMatchObject({ code: 'conflict' });
  });
});

describe('correcting a benefit', () => {
  it('replaces only one that was sent back or rejected, and keeps its reference', async () => {
    const { org, cfo } = await ready();
    expect(await errorOf(benefits.createBenefit(org.ctx, ID, { ...base, supersedes: 'ben_missing' }, 'owner'))).toMatchObject({ code: 'not_found', message: 'benefit to supersede not found' });
    const v1 = await benefits.createBenefit(org.ctx, ID, base, 'owner');
    expect(await errorOf(benefits.createBenefit(org.ctx, ID, { ...base, supersedes: v1.benefitId }, 'owner'))).toMatchObject({
      code: 'conflict',
      message: 'only benefits returned for correction or rejected can be superseded',
    });
    await benefits.validateBenefit(org.ctx, cfo, v1.benefitId, { decision: 'request_correction', comment: 'add evidence' });
    expect(await errorOf(benefits.createBenefit(org.ctx, ID, { ...base, attributionRef: 'ref-other', supersedes: v1.benefitId }, 'owner'))).toMatchObject({
      code: 'validation_failed',
      message: 'a correction must keep the same attributionRef',
    });

    tick(org);
    const v2 = await benefits.createBenefit(org.ctx, ID, { ...base, quantity: 12, supersedes: v1.benefitId }, 'owner');
    expect(v2).toMatchObject({ benefitId: v1.benefitId, version: 2, supersedes: `${v1.benefitId}#v1`, amountMicros: 12_000, state: 'claimed' });
    const history = await benefits.listBenefits(org.ctx, { useCaseId: ID });
    expect(history.map((b) => [b.version, b.state])).toEqual([
      [1, 'superseded'],
      [2, 'claimed'],
    ]);
    expect(history[0]).not.toHaveProperty('revision');
    expect(history[0]).not.toHaveProperty('pk');
    expect(history[0]!.validation).toMatchObject({ decision: 'request_correction', by: 'cfo', comment: 'add evidence' });
    // Only the open version is listed across the organisation.
    expect((await benefits.listBenefits(org.ctx)).map((b) => b.version)).toEqual([2]);

    await benefits.validateBenefit(org.ctx, cfo, v1.benefitId, { decision: 'reject' });
    tick(org);
    const v3 = await benefits.createBenefit(org.ctx, ID, { ...base, supersedes: v1.benefitId }, 'owner');
    expect(v3).toMatchObject({ version: 3, supersedes: `${v1.benefitId}#v2` });
    expect((await org.audit({ action: 'benefit.create' })).map((e) => e.details!.version).sort()).toEqual([1, 2, 3]);
  });

  it('cannot replace a benefit that belongs to another use case', async () => {
    const { org, cfo } = await ready();
    await register(org, { name: 'Second' }, { alreadyInUse: true });
    const v1 = await benefits.createBenefit(org.ctx, ID, base, 'owner');
    await benefits.validateBenefit(org.ctx, cfo, v1.benefitId, { decision: 'reject' });
    expect(await errorOf(benefits.createBenefit(org.ctx, 'second', { ...base, supersedes: v1.benefitId }, 'owner'))).toMatchObject({ code: 'not_found' });
  });
});

describe('validating and confirming a benefit', () => {
  it('needs a decision, a benefit that exists and one still waiting', async () => {
    const { org, cfo } = await ready();
    const b = await benefits.createBenefit(org.ctx, ID, base, 'owner');
    expect(await errorOf(benefits.validateBenefit(org.ctx, cfo, b.benefitId, { decision: 'maybe' as never }))).toMatchObject({ code: 'validation_failed', message: 'decision must be approve, reject or request_correction' });
    expect(await errorOf(benefits.validateBenefit(org.ctx, cfo, b.benefitId, undefined as never))).toMatchObject({ code: 'validation_failed' });
    expect(await errorOf(benefits.validateBenefit(org.ctx, cfo, 'ben_unknown', { decision: 'approve' }))).toMatchObject({ code: 'not_found', message: 'benefit not found' });
    expect(await errorOf(benefits.realiseBenefit(org.ctx, cfo, 'ben_unknown', {}))).toMatchObject({ code: 'not_found', message: 'benefit not found' });
    expect((await benefits.listBenefits(org.ctx))[0]!.state).toBe('claimed');
  });

  it('with the rule on, the person who entered a benefit can neither validate nor confirm it', async () => {
    const { org, owner, cfo } = await ready();
    const b = await benefits.createBenefit(org.ctx, ID, base, 'owner');
    const e = await errorOf(benefits.validateBenefit(org.ctx, owner, b.benefitId, { decision: 'approve' }));
    expect(e).toMatchObject({ code: 'self_approval_forbidden', status: 403, details: { ruleId: 'independent_benefit_validation' } });
    expect(e.message).toBe('you entered this benefit, so someone else has to validate it (rule: benefits are validated by someone else)');
    // Not to reject it or send it back either.
    expect(await errorOf(benefits.validateBenefit(org.ctx, owner, b.benefitId, { decision: 'reject' }))).toMatchObject({ code: 'self_approval_forbidden' });
    expect((await benefits.listBenefits(org.ctx))[0]).toMatchObject({ state: 'claimed' });
    expect(await org.audit({ action: 'benefit.validate' })).toEqual([]);
    await benefits.validateBenefit(org.ctx, cfo, b.benefitId, { decision: 'approve' });
    expect(await errorOf(benefits.realiseBenefit(org.ctx, owner, b.benefitId, {}))).toMatchObject({ code: 'self_approval_forbidden', details: { ruleId: 'independent_benefit_validation' } });
    expect((await benefits.listBenefits(org.ctx))[0]).toMatchObject({ state: 'validated' });
  });

  it('with the rule off, they can do both', async () => {
    const { org, owner } = await ready();
    await setRules(org, { independent_benefit_validation: false });
    const b = await benefits.createBenefit(org.ctx, ID, base, 'owner');
    expect(await benefits.validateBenefit(org.ctx, owner, b.benefitId, { decision: 'approve' })).toMatchObject({ state: 'validated', validation: { by: 'owner' } });
    expect(await benefits.realiseBenefit(org.ctx, owner, b.benefitId, {})).toMatchObject({ state: 'realised', realisation: { by: 'owner' } });
    // Switched back on, the rule applies to what is entered next and to what is still waiting.
    await setRules(org, { independent_benefit_validation: true });
    const next = await benefits.createBenefit(org.ctx, ID, { ...base, attributionRef: 'ref-002' }, 'owner');
    expect(await errorOf(benefits.validateBenefit(org.ctx, owner, next.benefitId, { decision: 'approve' }))).toMatchObject({ code: 'self_approval_forbidden' });
  });

  it('turns non-cash benefit into money only when Finance says how much', async () => {
    const { org, cfo } = await ready();
    const capacity = await benefits.createBenefit(org.ctx, ID, { ...base, type: 'capacity_released' }, 'owner');
    for (const bad of [-1, 1.5]) {
      expect(await errorOf(benefits.validateBenefit(org.ctx, cfo, capacity.benefitId, { decision: 'approve', convertedAmountMicros: bad }))).toMatchObject({
        code: 'validation_failed',
        message: 'convertedAmountMicros must be a non-negative integer',
      });
    }
    expect(await errorOf(benefits.validateBenefit(org.ctx, cfo, capacity.benefitId, { decision: 'reject', convertedAmountMicros: 5 }))).toMatchObject({
      message: 'conversion only applies to approval',
    });
    const v = await benefits.validateBenefit(org.ctx, cfo, capacity.benefitId, { decision: 'approve', convertedAmountMicros: 4_000, comment: 'c'.repeat(2500) });
    expect(v).toMatchObject({ state: 'validated', monetary: true, amountMicros: null, validation: { by: 'cfo', at: '2026-12-02T10:00:00.000Z', decision: 'approve', convertedAmountMicros: 4_000 } });
    expect(v.validation!.comment).toHaveLength(2000);
    expect(await errorOf(benefits.validateBenefit(org.ctx, cfo, capacity.benefitId, { decision: 'approve' }))).toMatchObject({ code: 'conflict', status: 409, message: 'benefit is validated' });

    const plain = await benefits.createBenefit(org.ctx, ID, { ...base, type: 'quality', attributionRef: 'ref-q' }, 'owner');
    const noConversion = await benefits.validateBenefit(org.ctx, cfo, plain.benefitId, { decision: 'approve', convertedAmountMicros: null });
    expect(noConversion).toMatchObject({ monetary: false, validation: { convertedAmountMicros: null } });
    expect((await org.audit({ action: 'benefit.validate' })).map((e) => [e.actor.id, e.reason, e.useCaseId])).toEqual([['cfo', 'approve', ID], ['cfo', 'approve', ID]]);
  });

  it('confirms only a validated benefit, once', async () => {
    const { org, cfo } = await ready();
    const b = await benefits.createBenefit(org.ctx, ID, base, 'owner');
    expect(await errorOf(benefits.realiseBenefit(org.ctx, cfo, b.benefitId, {}))).toMatchObject({ code: 'conflict', message: 'benefit is claimed; only validated benefits can be marked realised' });
    await benefits.validateBenefit(org.ctx, cfo, b.benefitId, { decision: 'approve' });
    org.w.clock.advance(60_000);
    const r = await benefits.realiseBenefit(org.ctx, cfo, b.benefitId, { comment: 'booked in ledger' });
    expect(r).toMatchObject({ state: 'realised', realisation: { by: 'cfo', at: '2026-12-02T10:01:00.000Z', comment: 'booked in ledger' }, validation: { decision: 'approve' } });
    expect(await errorOf(benefits.realiseBenefit(org.ctx, cfo, b.benefitId, null as never))).toMatchObject({ code: 'conflict', message: 'benefit is realised; only validated benefits can be marked realised' });
    expect(await org.audit({ action: 'benefit.realise' })).toMatchObject([{ actor: { id: 'cfo' }, target: { type: 'benefit', id: b.benefitId }, useCaseId: ID }]);
    // A rejected benefit cannot be confirmed either.
    const rejected = await benefits.createBenefit(org.ctx, ID, { ...base, attributionRef: 'ref-002' }, 'owner');
    await benefits.validateBenefit(org.ctx, cfo, rejected.benefitId, { decision: 'reject' });
    expect(await errorOf(benefits.realiseBenefit(org.ctx, cfo, rejected.benefitId, {}))).toMatchObject({ code: 'conflict', message: 'benefit is rejected; only validated benefits can be marked realised' });
  });

  it('drops a comment that is not text', async () => {
    const { org, cfo } = await ready();
    const b = await benefits.createBenefit(org.ctx, ID, base, 'owner');
    await benefits.validateBenefit(org.ctx, cfo, b.benefitId, { decision: 'approve' });
    const r = await benefits.realiseBenefit(org.ctx, cfo, b.benefitId, { comment: 42 as never });
    expect(r.realisation).toMatchObject({ by: 'cfo', comment: undefined });
  });

  it('reports a change made at the same moment as a conflict and leaves the benefit as it was', async () => {
    const { org, cfo } = await ready();
    const b = await benefits.createBenefit(org.ctx, ID, base, 'owner');
    failNext(org.ctx.store, 'put', 1, ([table]) => table === 'registry');
    expect(await errorOf(benefits.validateBenefit(org.ctx, cfo, b.benefitId, { decision: 'approve' }))).toMatchObject({ code: 'conflict', status: 409, message: 'benefit changed concurrently' });
    expect((await benefits.listBenefits(org.ctx))[0]!.state).toBe('claimed');
    expect(await org.audit({ action: 'benefit.validate' })).toEqual([]);
  });
});

describe('benefits through the API', () => {
  it('the owner of a use case enters them; Finance reviews, validates and confirms', async () => {
    const { org } = await ready();
    const b = ok(await org.as('owner').post(pathOf(ID, '/benefits'), benefitBody('api-001')), 201);
    expect(b).toMatchObject({ state: 'claimed', amountMicros: 20_000_000, createdBy: 'owner', useCaseId: ID });
    ok(await org.as('owner').post(pathOf(ID, '/benefits'), benefitBody('api-002', { type: 'quality' })), 201);

    expect(ok(await org.as('cfo').get('/api/v1/benefits')).map((x: { attributionRef: string }) => x.attributionRef).sort()).toEqual(['api-001', 'api-002']);
    const validated = ok(await org.as('cfo').post(`/api/v1/benefits/${b.benefitId}/validate`, { decision: 'approve', comment: 'Checked against the ledger' }));
    expect(validated).toMatchObject({ state: 'validated', validation: { by: 'cfo', decision: 'approve', comment: 'Checked against the ledger' } });
    expect(ok(await org.as('cfo').get('/api/v1/benefits?state=claimed')).map((x: { attributionRef: string }) => x.attributionRef)).toEqual(['api-002']);
    expect(ok(await org.as('cfo').get('/api/v1/benefits?state=validated')).map((x: { attributionRef: string }) => x.attributionRef)).toEqual(['api-001']);
    expect(ok(await org.as('cfo').post(`/api/v1/benefits/${b.benefitId}/realise`, { comment: 'Booked' }))).toMatchObject({ state: 'realised', realisation: { by: 'cfo', comment: 'Booked' } });
    // Anyone who can read the use case sees its benefits.
    expect(ok(await org.as('ceo').get(pathOf(ID, '/benefits'))).map((x: { state: string }) => x.state).sort()).toEqual(['claimed', 'realised']);
    refused(await org.as('cfo').post(`/api/v1/benefits/${b.benefitId}/validate`, { decision: 'approve' }), 409, 'conflict');
    refused(await org.as('cfo').post('/api/v1/benefits/ben_unknown/validate', { decision: 'approve' }), 404, 'not_found');
    refused(await org.as('cfo').get(pathOf('ghost', '/benefits')), 404, 'not_found');
  });

  it('nobody else but the administrator enters or validates them', async () => {
    const { org } = await ready();
    for (const who of ['other-owner', 'cfo', 'cto', 'ceo', 'compliance']) {
      expect(refused(await org.as(who).post(pathOf(ID, '/benefits'), benefitBody('api-001')), 403, 'forbidden').message, who).toBe('missing permission benefits.write');
    }
    const b = ok(await org.as('owner').post(pathOf(ID, '/benefits'), benefitBody('api-001')), 201);
    for (const who of ['owner', 'other-owner', 'cto', 'ceo', 'compliance']) {
      expect(refused(await org.as(who).post(`/api/v1/benefits/${b.benefitId}/validate`, { decision: 'approve' }), 403, 'forbidden').message, who).toBe('missing permission benefits.validate');
      refused(await org.as(who).post(`/api/v1/benefits/${b.benefitId}/realise`, {}), 403, 'forbidden');
      refused(await org.as(who).get('/api/v1/benefits'), 403, 'forbidden');
    }
    expect(ok(await org.as('cfo').get('/api/v1/benefits'))).toMatchObject([{ benefitId: b.benefitId, state: 'claimed' }]);
  });

  it('who entered a benefit comes from the session, never from the request', async () => {
    const { org } = await ready();
    const b = ok(await org.as('owner').post(pathOf(ID, '/benefits'), { ...benefitBody('api-001'), createdBy: 'cfo', state: 'validated', validation: { by: 'cfo', decision: 'approve' }, amountMicros: 9_000_000_000, monetary: true, version: 7 }), 201);
    expect(b).toMatchObject({ createdBy: 'owner', state: 'claimed', amountMicros: 20_000_000, version: 1 });
    expect(b.validation).toBeUndefined();
  });
});
