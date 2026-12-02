import { describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { loadConfigDirectory } from '@acp/config';
import type { PolicySetDocument } from '@acp/contracts';
import { evaluate, selectLayers, type Attributes } from '../src/index';

const loaded = loadConfigDirectory(join(__dirname, '../../../config/defaults'));
const baseline = loaded.documents.get('policy.enterprise-baseline')!.data as unknown as PolicySetDocument;
const layers = selectLayers([baseline], { stage: 'production' });

const model = (a: Attributes = {}): Attributes => ({ registered: true, stage: 'production', modelApproved: true, crossRegionInference: false, modelOriginJurisdiction: 'unknown', ...a });
const tool = (a: Attributes = {}): Attributes => ({ registered: true, stage: 'production', toolApproved: true, realSideEffect: false, capability: 'read_only', ...a });

describe('enterprise baseline', () => {
  it('allows registered run start and denies unregistered', () => {
    expect(evaluate(layers, 'run.start', { registered: true, stage: 'sandbox' }).effect).toBe('allow');
    const d = evaluate(layers, 'run.start', { registered: false, stage: 'sandbox' });
    expect(d).toMatchObject({ effect: 'deny', reason: 'unregistered_principal', invariant: true });
  });
  it('allows approved model, blocks disabled model', () => {
    expect(evaluate(layers, 'model.invoke', model()).effect).toBe('allow');
    expect(evaluate(layers, 'model.invoke', model({ modelApproved: false })).reason).toBe('model_not_approved');
  });
  it('denies cross-region inference by default', () => {
    expect(evaluate(layers, 'model.invoke', model({ crossRegionInference: true }))).toMatchObject({ effect: 'deny', decidingRuleId: 'enterprise-baseline/deny-cross-region-default' });
  });
  it('denies record writes, allows approved fixture reads and drafts', () => {
    expect(evaluate(layers, 'tool.invoke', tool({ capability: 'system_of_record_write' })).effect).toBe('deny');
    expect(evaluate(layers, 'tool.invoke', tool()).effect).toBe('allow');
    expect(evaluate(layers, 'tool.invoke', tool({ capability: 'draft_write' })).effect).toBe('allow');
  });
  it('requires approval for external email; denies real email in sandbox', () => {
    expect(evaluate(layers, 'tool.invoke', tool({ capability: 'external_email' }))).toMatchObject({ effect: 'require_approval', approverRole: 'approver' });
    expect(evaluate(layers, 'tool.invoke', tool({ capability: 'external_email', stage: 'sandbox', realSideEffect: true })).reason).toBe('sandbox_real_side_effect');
    expect(evaluate(layers, 'tool.invoke', tool({ capability: 'external_email', stage: 'sandbox', realSideEffect: false })).effect).toBe('require_approval');
  });
  it('treats missing realSideEffect in sandbox as a real side effect (fail safe)', () => {
    expect(evaluate(layers, 'tool.invoke', { registered: true, stage: 'sandbox', toolApproved: true, capability: 'read_only' }).effect).toBe('deny');
  });
  it('denies unknown actions with no matching rule', () => {
    const only: PolicySetDocument = { kind: 'PolicySet', schemaVersion: 1, id: 'x', rules: [] };
    expect(evaluate(selectLayers([only], {}), 'run.start', { registered: true, stage: 'sandbox' }).reason).toBe('no_matching_rule');
  });
});

describe('layering', () => {
  const unit: PolicySetDocument = {
    kind: 'PolicySet', schemaVersion: 1, id: 'finance-overlay', scope: { level: 'business_unit', businessUnitId: 'finance' },
    rules: [
      { id: 'allow-record-write', action: 'tool.invoke', match: { capability: 'system_of_record_write' }, effect: 'allow' },
      { id: 'approve-drafts', action: 'tool.invoke', match: { capability: 'draft_write' }, effect: 'require_approval', approverRole: 'cfo' },
    ],
  };
  const agentLayer: PolicySetDocument = {
    kind: 'PolicySet', schemaVersion: 1, id: 'agent-x', scope: { level: 'agent', agentId: 'x' },
    rules: [{ id: 'no-email', action: 'tool.invoke', match: { capability: 'external_email' }, effect: 'deny' }],
  };
  const all = selectLayers([agentLayer, unit, baseline], { businessUnitId: 'finance', agentId: 'x', stage: 'production' });
  it('orders layers enterprise first', () => {
    expect(all.map((l) => l.level)).toEqual(['enterprise', 'business_unit', 'agent']);
  });
  it('lower layer cannot expand the enterprise ceiling', () => {
    expect(evaluate(all, 'tool.invoke', tool({ capability: 'system_of_record_write' })).effect).toBe('deny');
  });
  it('lower layer can escalate to approval or deny', () => {
    expect(evaluate(all, 'tool.invoke', tool({ capability: 'draft_write' }))).toMatchObject({ effect: 'require_approval', approverRole: 'cfo' });
    expect(evaluate(all, 'tool.invoke', tool({ capability: 'external_email' }))).toMatchObject({ effect: 'deny', decidingRuleId: 'agent-x/no-email' });
  });
  it('does not apply other units or agents', () => {
    const other = selectLayers([agentLayer, unit, baseline], { businessUnitId: 'operations', agentId: 'y', stage: 'production' });
    expect(other.length).toBe(1);
  });
});

describe('model metadata restrictions', () => {
  const jurisdiction: PolicySetDocument = {
    kind: 'PolicySet', schemaVersion: 1, id: 'jur',
    rules: [
      { id: 'known-origin', action: 'model.invoke', match: { modelOriginJurisdiction: { notIn: ['US', 'GB', 'EU'] } }, effect: 'deny' },
      { id: 'open-weights-only', action: 'model.invoke', match: { modelWeightAvailability: { notIn: ['open'] } }, effect: 'deny' },
    ],
  };
  const l = selectLayers([baseline, jurisdiction], {});
  it('rejects unknown origin when a known value is required', () => {
    expect(evaluate(l, 'model.invoke', model({ modelOriginJurisdiction: 'unknown', modelWeightAvailability: 'open' }))).toMatchObject({ effect: 'deny', decidingRuleId: 'jur/known-origin' });
  });
  it('rejects non-approved jurisdictions and closed weights', () => {
    expect(evaluate(l, 'model.invoke', model({ modelOriginJurisdiction: 'XX', modelWeightAvailability: 'open' })).effect).toBe('deny');
    expect(evaluate(l, 'model.invoke', model({ modelOriginJurisdiction: 'US', modelWeightAvailability: 'closed' })).decidingRuleId).toBe('jur/open-weights-only');
    expect(evaluate(l, 'model.invoke', model({ modelOriginJurisdiction: 'US', modelWeightAvailability: 'unknown' })).effect).toBe('deny');
  });
  it('allows a model with known, permitted metadata', () => {
    expect(evaluate(l, 'model.invoke', model({ modelOriginJurisdiction: 'US', modelWeightAvailability: 'open' })).effect).toBe('allow');
  });
  it('in-operator never matches unknown or missing values on allow rules', () => {
    const allowUS: PolicySetDocument = { kind: 'PolicySet', schemaVersion: 1, id: 'a', rules: [{ id: 'us', action: 'model.invoke', match: { modelOriginJurisdiction: { in: ['US'] } }, effect: 'allow' }] };
    const ll = selectLayers([allowUS], {});
    expect(evaluate(ll, 'model.invoke', model({ modelOriginJurisdiction: 'unknown' })).effect).toBe('deny');
    expect(evaluate(ll, 'model.invoke', model({ modelOriginJurisdiction: undefined })).effect).toBe('deny');
    expect(evaluate(ll, 'model.invoke', model({ modelOriginJurisdiction: 'US' })).effect).toBe('allow');
  });
});

describe('expiring exceptions', () => {
  const exception: PolicySetDocument = {
    kind: 'PolicySet', schemaVersion: 1, id: 'exc',
    rules: [{ id: 'temp-allow-cross-region', action: 'model.invoke', match: { crossRegionInference: true }, effect: 'allow', expiresAt: '2026-01-31T00:00:00Z', exceptionReference: 'EXC-1' }],
  };
  it('expired allow is ignored, and allow never overrides an explicit deny', () => {
    const l = selectLayers([baseline, exception], {});
    expect(evaluate(l, 'model.invoke', model({ crossRegionInference: true }), new Date('2026-01-15T00:00:00Z')).effect).toBe('deny');
    expect(evaluate(l, 'model.invoke', model({ crossRegionInference: true }), new Date('2026-02-15T00:00:00Z')).effect).toBe('deny');
  });
});
