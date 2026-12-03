// SPDX-License-Identifier: Apache-2.0
// Direct tests of benefit evidence: creation validation, margin and cash rules, corrections and Finance validation.
import { describe, expect, it } from 'vitest';
import * as benefitService from '../src/services/benefits';
import { editDoc, errorOf, failNext, principal, registerAgent, setup, testClock } from './service-fixtures';

const base = {
  type: 'realised_cost_saving',
  periodStart: '2026-11-01',
  periodEnd: '2026-11-30',
  quantity: 10,
  unit: 'hours',
  unitValueMicroUsd: 1000,
  evidence: 'timesheet export',
  assumptions: 'hours would otherwise be spent manually',
  attributionRef: 'ref-001',
};
const all = () => true;

async function ready() {
  const clock = testClock('2026-12-02T10:00:00.000Z');
  const h = await setup({ clock });
  await registerAgent(h);
  return { h, clock, cfo: await principal(h, 'cfo'), owner: await principal(h, 'owner') };
}

describe('benefits: create validation', () => {
  it('rejects unknown agents', async () => {
    const { h } = await ready();
    expect(await errorOf(benefitService.createBenefit(h.ctx, 'ghost', base, 'owner'))).toMatchObject({ code: 'not_found' });
  });

  const cases: Array<[string, Record<string, unknown>, RegExp]> = [
    ['unknown type', { type: 'synergy' }, /^type must be one of realised_cost_saving/],
    ['bad periodStart', { periodStart: '2026/11/01' }, /^periodStart must be YYYY-MM-DD$/],
    ['missing periodEnd', { periodEnd: undefined }, /^periodEnd must be YYYY-MM-DD$/],
    ['end before start', { periodStart: '2026-11-30', periodEnd: '2026-11-01' }, /periodEnd precedes periodStart/],
    ['negative quantity', { quantity: -1 }, /quantity must be a non-negative number/],
    ['infinite quantity', { quantity: Infinity }, /quantity/],
    ['string quantity', { quantity: '5' }, /quantity/],
    ['empty unit', { unit: '' }, /unit required/],
    ['long unit', { unit: 'u'.repeat(31) }, /unit required/],
    ['fractional unit value', { unitValueMicroUsd: 1.5 }, /unitValueMicroUsd must be a non-negative integer or null/],
    ['negative unit value', { unitValueMicroUsd: -1 }, /unitValueMicroUsd/],
    ['short evidence', { evidence: 'ab' }, /^evidence must be 3-4000 characters$/],
    ['long assumptions', { assumptions: 'a'.repeat(4001) }, /^assumptions must be 3-4000 characters$/],
    ['bad attributionRef', { attributionRef: 'has space' }, /attributionRef must be a unique reference/],
    ['short attributionRef', { attributionRef: 'ab' }, /attributionRef/],
    ['margin on non-revenue', { marginPercent: 20 }, /marginPercent applies only to revenue_uplift/],
    ['margin over 100', { type: 'revenue_uplift', marginPercent: 101 }, /marginPercent must be an integer 0-100/],
    ['fractional margin', { type: 'revenue_uplift', marginPercent: 12.5 }, /marginPercent must be an integer 0-100/],
    ['gross revenue without margin', { type: 'revenue_uplift' }, /revenue_uplift requires marginPercent/],
  ];
  for (const [name, patch, message] of cases) {
    it(`rejects ${name}`, async () => {
      const { h } = await ready();
      const e = await errorOf(benefitService.createBenefit(h.ctx, 'invoice-review', { ...base, ...patch }, 'owner'));
      expect(e).toMatchObject({ code: 'validation_failed', status: 422 });
      expect(e.message).toMatch(message);
    });
  }
});

describe('benefits: amounts', () => {
  it('computes cash amounts, keeps non-cash and unvalued benefits non-monetary, and margin-adjusts revenue', async () => {
    const { h } = await ready();
    const cash = await benefitService.createBenefit(h.ctx, 'invoice-review', base, 'owner');
    expect(cash).toMatchObject({ agentId: 'invoice-review', businessUnitId: 'finance', version: 1, state: 'claimed', amountMicroUsd: 10_000, monetary: true, createdBy: 'owner', createdAt: '2026-12-02T10:00:00.000Z', supersedes: undefined });
    expect(cash.benefitId).toMatch(/^ben_/);
    expect(cash).not.toHaveProperty('marginPercent');

    const capacity = await benefitService.createBenefit(h.ctx, 'invoice-review', { ...base, type: 'capacity_released', attributionRef: 'ref-cap' }, 'owner');
    expect(capacity).toMatchObject({ amountMicroUsd: null, monetary: false, unitValueMicroUsd: 1000 });
    for (const type of ['quality', 'risk', 'working_capital']) {
      const r = await benefitService.createBenefit(h.ctx, 'invoice-review', { ...base, type, attributionRef: `ref-${type}` }, 'owner');
      expect(r.monetary).toBe(false);
    }
    const unvalued = await benefitService.createBenefit(h.ctx, 'invoice-review', { ...base, type: 'avoided_cost', unitValueMicroUsd: null, attributionRef: 'ref-unvalued' }, 'owner');
    expect(unvalued).toMatchObject({ amountMicroUsd: null, monetary: false, unitValueMicroUsd: null });
    const missingValue = await benefitService.createBenefit(h.ctx, 'invoice-review', { ...base, unitValueMicroUsd: undefined, attributionRef: 'ref-missing' }, 'owner');
    expect(missingValue.unitValueMicroUsd).toBeNull();

    const revenue = await benefitService.createBenefit(h.ctx, 'invoice-review', { ...base, type: 'revenue_uplift', quantity: 3, unitValueMicroUsd: 1001, marginPercent: 25, attributionRef: 'ref-rev' }, 'owner');
    expect(revenue).toMatchObject({ grossAmountMicroUsd: 3003, marginPercent: 25, amountMicroUsd: 751, monetary: true });
    const zeroMargin = await benefitService.createBenefit(h.ctx, 'invoice-review', { ...base, type: 'revenue_uplift', marginPercent: 0, attributionRef: 'ref-rev0' }, 'owner');
    expect(zeroMargin).toMatchObject({ amountMicroUsd: 0, grossAmountMicroUsd: 10_000, monetary: true });
    const unpricedRevenue = await benefitService.createBenefit(h.ctx, 'invoice-review', { ...base, type: 'revenue_uplift', unitValueMicroUsd: null, attributionRef: 'ref-rev-null' }, 'owner');
    expect(unpricedRevenue).toMatchObject({ amountMicroUsd: null, monetary: false });
    const rounded = await benefitService.createBenefit(h.ctx, 'invoice-review', { ...base, quantity: 0.5, unitValueMicroUsd: 3, attributionRef: 'ref-round' }, 'owner');
    expect(rounded.amountMicroUsd).toBe(2);
  });

  it('refuses to reuse an attributionRef across benefits', async () => {
    const { h } = await ready();
    await benefitService.createBenefit(h.ctx, 'invoice-review', base, 'owner');
    const e = await errorOf(benefitService.createBenefit(h.ctx, 'invoice-review', { ...base, type: 'avoided_cost' }, 'cto'));
    expect(e).toMatchObject({ code: 'conflict', message: 'attributionRef already used: duplicate benefit attribution is not permitted' });
    expect(await benefitService.listBenefits(h.ctx)).toHaveLength(1);
  });
});

describe('benefits: corrections', () => {
  it('only supersedes benefits returned for correction or rejected, keeping the attributionRef', async () => {
    const { h, cfo } = await ready();
    expect(await errorOf(benefitService.createBenefit(h.ctx, 'invoice-review', { ...base, supersedes: 'ben_missing' }, 'owner'))).toMatchObject({ code: 'not_found', message: 'benefit to supersede not found' });
    const v1 = await benefitService.createBenefit(h.ctx, 'invoice-review', base, 'owner');
    expect(await errorOf(benefitService.createBenefit(h.ctx, 'invoice-review', { ...base, supersedes: v1.benefitId }, 'owner'))).toMatchObject({
      code: 'conflict',
      message: 'only benefits returned for correction or rejected can be superseded',
    });
    await benefitService.validateBenefit(h.ctx, cfo, v1.benefitId, { decision: 'request_correction', comment: 'add evidence' }, all);
    expect(await errorOf(benefitService.createBenefit(h.ctx, 'invoice-review', { ...base, attributionRef: 'ref-other', supersedes: v1.benefitId }, 'owner'))).toMatchObject({
      message: 'a correction must keep the same attributionRef',
    });

    const v2 = await benefitService.createBenefit(h.ctx, 'invoice-review', { ...base, quantity: 12, supersedes: v1.benefitId }, 'owner');
    expect(v2).toMatchObject({ benefitId: v1.benefitId, version: 2, supersedes: `${v1.benefitId}#v1`, amountMicroUsd: 12_000, state: 'claimed' });
    const history = await benefitService.listBenefits(h.ctx, { agentId: 'invoice-review' });
    expect(history.map((b) => [b.version, b.state])).toEqual([
      [1, 'superseded'],
      [2, 'claimed'],
    ]);
    expect(history[0]).not.toHaveProperty('revision');
    expect(history[0]!.validation).toMatchObject({ decision: 'request_correction', by: 'cfo' });
    // Only the open version is listed across the organisation.
    expect((await benefitService.listBenefits(h.ctx)).map((b) => b.version)).toEqual([2]);

    await benefitService.validateBenefit(h.ctx, cfo, v1.benefitId, { decision: 'reject' }, all);
    const v3 = await benefitService.createBenefit(h.ctx, 'invoice-review', { ...base, supersedes: v1.benefitId }, 'owner');
    expect(v3).toMatchObject({ version: 3, supersedes: `${v1.benefitId}#v2` });
  });
});

describe('benefits: validation and realisation', () => {
  it('validates the decision, scope and state', async () => {
    const { h, cfo } = await ready();
    const b = await benefitService.createBenefit(h.ctx, 'invoice-review', base, 'owner');
    expect(await errorOf(benefitService.validateBenefit(h.ctx, cfo, b.benefitId, { decision: 'maybe' as never }, all))).toMatchObject({ code: 'validation_failed' });
    expect(await errorOf(benefitService.validateBenefit(h.ctx, cfo, b.benefitId, undefined as never, all))).toMatchObject({ code: 'validation_failed' });
    expect(await errorOf(benefitService.validateBenefit(h.ctx, cfo, 'ben_unknown', { decision: 'approve' }, all))).toMatchObject({ code: 'not_found', message: 'benefit not found' });
    expect(await errorOf(benefitService.validateBenefit(h.ctx, cfo, b.benefitId, { decision: 'approve' }, (x) => x.businessUnitId === 'operations'))).toMatchObject({ code: 'not_found' });
    expect(await errorOf(benefitService.realiseBenefit(h.ctx, cfo, b.benefitId, {}, () => false))).toMatchObject({ code: 'not_found' });
  });

  it('forbids self-validation when independent validation is required, and allows it when not', async () => {
    const { h, owner } = await ready();
    const b = await benefitService.createBenefit(h.ctx, 'invoice-review', base, 'owner');
    expect(await errorOf(benefitService.validateBenefit(h.ctx, owner, b.benefitId, { decision: 'approve' }, all))).toMatchObject({ code: 'self_approval_forbidden', status: 403 });
    await editDoc(h, 'organisation', (md) => md.replace('requireIndependentBenefitValidator: true', 'requireIndependentBenefitValidator: false'));
    const ok = await benefitService.validateBenefit(h.ctx, owner, b.benefitId, { decision: 'approve' }, all);
    expect(ok.state).toBe('validated');
    // Realisation is always independent of the author.
    expect(await errorOf(benefitService.realiseBenefit(h.ctx, owner, b.benefitId, {}, all))).toMatchObject({ code: 'self_approval_forbidden' });
  });

  it('applies conversion rules and records the decision', async () => {
    const { h, cfo } = await ready();
    const capacity = await benefitService.createBenefit(h.ctx, 'invoice-review', { ...base, type: 'capacity_released' }, 'owner');
    for (const bad of [-1, 1.5]) {
      expect(await errorOf(benefitService.validateBenefit(h.ctx, cfo, capacity.benefitId, { decision: 'approve', convertedAmountMicroUsd: bad }, all))).toMatchObject({
        message: 'convertedAmountMicroUsd must be a non-negative integer',
      });
    }
    expect(await errorOf(benefitService.validateBenefit(h.ctx, cfo, capacity.benefitId, { decision: 'reject', convertedAmountMicroUsd: 5 }, all))).toMatchObject({
      message: 'conversion only applies to approval',
    });
    const v = await benefitService.validateBenefit(h.ctx, cfo, capacity.benefitId, { decision: 'approve', convertedAmountMicroUsd: 4_000, comment: 'c'.repeat(2500) }, all);
    expect(v).toMatchObject({ state: 'validated', monetary: true, validation: { by: 'cfo', at: '2026-12-02T10:00:00.000Z', decision: 'approve', convertedAmountMicroUsd: 4_000 } });
    expect(v.validation!.comment).toHaveLength(2000);
    expect(await errorOf(benefitService.validateBenefit(h.ctx, cfo, capacity.benefitId, { decision: 'approve' }, all))).toMatchObject({ code: 'conflict', message: 'benefit is validated' });

    const plain = await benefitService.createBenefit(h.ctx, 'invoice-review', { ...base, type: 'quality', attributionRef: 'ref-q' }, 'owner');
    const noConversion = await benefitService.validateBenefit(h.ctx, cfo, plain.benefitId, { decision: 'approve', convertedAmountMicroUsd: null }, all);
    expect(noConversion).toMatchObject({ monetary: false, validation: { convertedAmountMicroUsd: null } });
  });

  it('realises only validated benefits, once', async () => {
    const { h, cfo, clock } = await ready();
    const b = await benefitService.createBenefit(h.ctx, 'invoice-review', base, 'owner');
    expect(await errorOf(benefitService.realiseBenefit(h.ctx, cfo, b.benefitId, {}, all))).toMatchObject({ code: 'conflict', message: 'benefit is claimed; only validated benefits can be marked realised' });
    await benefitService.validateBenefit(h.ctx, cfo, b.benefitId, { decision: 'approve' }, all);
    clock.advance(60_000);
    const cto = await principal(h, 'cto');
    const r = await benefitService.realiseBenefit(h.ctx, cto, b.benefitId, { comment: 'booked in ledger' }, all);
    expect(r).toMatchObject({ state: 'realised', realisation: { by: 'cto', at: '2026-12-02T10:01:00.000Z', comment: 'booked in ledger' } });
    const noComment = await errorOf(benefitService.realiseBenefit(h.ctx, cto, b.benefitId, null as never, all));
    expect(noComment).toMatchObject({ code: 'conflict', message: 'benefit is realised; only validated benefits can be marked realised' });
  });

  it('realises with a non-string comment dropped', async () => {
    const { h, cfo } = await ready();
    const b = await benefitService.createBenefit(h.ctx, 'invoice-review', base, 'owner');
    await benefitService.validateBenefit(h.ctx, cfo, b.benefitId, { decision: 'approve' }, all);
    const r = await benefitService.realiseBenefit(h.ctx, await principal(h, 'cto'), b.benefitId, { comment: 42 as never }, all);
    expect(r.realisation).toMatchObject({ by: 'cto', comment: undefined });
  });

  it('reports a concurrent change as a conflict', async () => {
    const { h, cfo } = await ready();
    const b = await benefitService.createBenefit(h.ctx, 'invoice-review', base, 'owner');
    failNext(h.ctx.store, 'put', 1, ([table]) => table === 'registry');
    expect(await errorOf(benefitService.validateBenefit(h.ctx, cfo, b.benefitId, { decision: 'approve' }, all))).toMatchObject({ code: 'conflict', message: 'benefit changed concurrently' });
    expect((await benefitService.listBenefits(h.ctx))[0]!.state).toBe('claimed');
  });
});
