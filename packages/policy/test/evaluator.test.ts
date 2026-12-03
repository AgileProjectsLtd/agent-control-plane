// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import type { PolicySetDocument } from '@acp/contracts';
import { checkInvariants, conditionMatches, evaluate, ruleMatches, selectLayers, type Attributes, type PolicyLayer, type Rule } from '../src/index';

const NOW = new Date('2026-06-01T00:00:00Z');
const runAttrs: Attributes = { registered: true, stage: 'production' };
const toolAttrs = (a: Attributes = {}): Attributes => ({ registered: true, stage: 'production', toolApproved: true, realSideEffect: false, ...a });
const rule = (id: string, effect: Rule['effect'], match: Rule['match'] = {}, extra: Partial<Rule> = {}): Rule => ({ id, action: 'run.start', match, effect, ...extra });
const layer = (level: PolicyLayer['level'], policySetId: string, rules: Rule[]): PolicyLayer => ({ level, policySetId, rules });
const set = (id: string, scope: PolicySetDocument['scope'] | undefined, rules: Rule[] = []): PolicySetDocument =>
  ({ kind: 'PolicySet', schemaVersion: 1, id, ...(scope ? { scope } : {}), rules }) as PolicySetDocument;

describe('conditionMatches', () => {
  it('matches when there is no condition', () => {
    expect(conditionMatches(undefined, undefined, false)).toBe(true);
  });

  it('matches scalar and equals conditions only on equal present values', () => {
    expect(conditionMatches('x', 'x', false)).toBe(true);
    expect(conditionMatches('x', 'y', true)).toBe(false);
    expect(conditionMatches(false, undefined, true)).toBe(false);
    expect(conditionMatches(false, false, false)).toBe(true);
    expect(conditionMatches({ equals: true }, true, false)).toBe(true);
    expect(conditionMatches({ equals: true }, undefined, true)).toBe(false);
    expect(conditionMatches({ equals: 'a' }, 'b', true)).toBe(false);
  });

  it('never matches "in" for unknown or missing values', () => {
    expect(conditionMatches({ in: ['a', 'b'] }, 'b', false)).toBe(true);
    expect(conditionMatches({ in: ['a', 'unknown'] }, 'unknown', true)).toBe(false);
    expect(conditionMatches({ in: ['a'] }, undefined, true)).toBe(false);
  });

  it('matches "notIn" for unknown values only on restrictive rules', () => {
    expect(conditionMatches({ notIn: ['a'] }, 'b', false)).toBe(true);
    expect(conditionMatches({ notIn: ['a'] }, 'a', true)).toBe(false);
    expect(conditionMatches({ notIn: ['a'] }, undefined, true)).toBe(true);
    expect(conditionMatches({ notIn: ['a'] }, 'unknown', true)).toBe(true);
    expect(conditionMatches({ notIn: ['a'] }, undefined, false)).toBe(false);
    expect(conditionMatches({ notIn: ['a'] }, 'unknown', false)).toBe(false);
  });

  it('evaluates exists against known values fail-safe', () => {
    expect(conditionMatches({ exists: true }, 'x', false)).toBe(true);
    expect(conditionMatches({ exists: true }, 'unknown', true)).toBe(false);
    expect(conditionMatches({ exists: true }, undefined, true)).toBe(false);
    expect(conditionMatches({ exists: false }, 'x', true)).toBe(false);
    expect(conditionMatches({ exists: false }, 'unknown', true)).toBe(true);
    expect(conditionMatches({ exists: false }, undefined, true)).toBe(true);
    expect(conditionMatches({ exists: false }, 'unknown', false)).toBe(false);
    // Non-restrictive (allow) rules never match on an absent attribute, as docs/decisions.md states.
    expect(conditionMatches({ exists: false }, undefined, false)).toBe(false);
  });

  it('rejects unrecognised operator objects', () => {
    expect(conditionMatches({ matches: '.*' } as never, 'x', true)).toBe(false);
  });
});

describe('ruleMatches', () => {
  it('requires the same action', () => {
    expect(ruleMatches(rule('r', 'allow'), 'tool.invoke', runAttrs, NOW)).toBe(false);
    expect(ruleMatches(rule('r', 'allow'), 'run.start', runAttrs, NOW)).toBe(true);
  });

  it('ignores expired rules, including one expiring exactly now', () => {
    expect(ruleMatches(rule('r', 'allow', {}, { expiresAt: '2026-05-31T23:59:59Z' }), 'run.start', runAttrs, NOW)).toBe(false);
    expect(ruleMatches(rule('r', 'allow', {}, { expiresAt: NOW.toISOString() }), 'run.start', runAttrs, NOW)).toBe(false);
    expect(ruleMatches(rule('r', 'allow', {}, { expiresAt: '2026-06-01T00:00:01Z' }), 'run.start', runAttrs, NOW)).toBe(true);
  });

  it('requires every condition and uses the rule effect to decide restrictiveness', () => {
    const m = { registered: true, businessUnitId: { notIn: ['ops'] } } as Rule['match'];
    expect(ruleMatches(rule('r', 'deny', m), 'run.start', runAttrs, NOW)).toBe(true);
    expect(ruleMatches(rule('r', 'allow', m), 'run.start', runAttrs, NOW)).toBe(false);
    expect(ruleMatches(rule('r', 'allow', m), 'run.start', { ...runAttrs, businessUnitId: 'finance' }, NOW)).toBe(true);
    expect(ruleMatches(rule('r', 'deny', m), 'run.start', { ...runAttrs, businessUnitId: 'ops' }, NOW)).toBe(false);
  });
});

describe('selectLayers', () => {
  const sets = [
    set('z-ent', undefined),
    set('a-ent', { level: 'enterprise' }),
    set('bu-fin', { level: 'business_unit', businessUnitId: 'finance' }),
    set('bu-ops', { level: 'business_unit', businessUnitId: 'ops' }),
    set('agent-any', { level: 'agent', agentId: 'agent-1' }),
    set('agent-prod', { level: 'agent', agentId: 'agent-1', stage: 'production' }),
    set('agent-sbx', { level: 'agent', agentId: 'agent-1', stage: 'sandbox' }),
    set('agent-other', { level: 'agent', agentId: 'agent-2' }),
    set('stage-prod', { level: 'stage', stage: 'production' }),
    set('stage-sbx', { level: 'stage', stage: 'sandbox' }),
  ];

  it('selects matching layers in level order, then by id', () => {
    const l = selectLayers(sets, { businessUnitId: 'finance', agentId: 'agent-1', stage: 'production' });
    expect(l.map((x) => `${x.level}:${x.policySetId}`)).toEqual([
      'enterprise:a-ent',
      'enterprise:z-ent',
      'business_unit:bu-fin',
      'agent:agent-any',
      'agent:agent-prod',
      'stage:stage-prod',
    ]);
  });

  it('selects only enterprise layers for an empty context', () => {
    expect(selectLayers(sets, {}).map((x) => x.policySetId)).toEqual(['a-ent', 'z-ent']);
    expect(selectLayers([], { stage: 'sandbox' })).toEqual([]);
  });
});

describe('checkInvariants', () => {
  it.each([
    ['run.start', { stage: 'production' }, 'unregistered_principal'],
    ['run.start', { registered: 'true' as unknown as boolean, stage: 'production' }, 'unregistered_principal'],
    ['run.start', { registered: true }, 'stage_mismatch'],
    ['run.start', { registered: true, stage: 'staging' }, 'stage_mismatch'],
    ['tool.invoke', { registered: true, stage: 'production' }, 'tool_not_approved'],
    ['tool.invoke', { registered: true, stage: 'sandbox', toolApproved: true }, 'sandbox_real_side_effect'],
    ['tool.invoke', { registered: true, stage: 'sandbox', toolApproved: true, realSideEffect: true }, 'sandbox_real_side_effect'],
    ['model.invoke', { registered: true, stage: 'sandbox' }, 'model_not_approved'],
  ] as const)('%s with %j is denied with %s', (action, attrs, reason) => {
    expect(checkInvariants(action, attrs as Attributes)).toEqual({ effect: 'deny', reason, decidingRuleId: `invariant:${reason}`, matchedRuleIds: [], invariant: true });
  });

  it('passes valid contexts through to policy', () => {
    expect(checkInvariants('run.start', runAttrs)).toBeNull();
    expect(checkInvariants('tool.invoke', toolAttrs({ stage: 'sandbox' }))).toBeNull();
    expect(checkInvariants('tool.invoke', toolAttrs({ realSideEffect: true }))).toBeNull();
    expect(checkInvariants('model.invoke', { ...runAttrs, modelApproved: true })).toBeNull();
  });
});

describe('evaluate precedence', () => {
  it('denies with config_invalid when no enterprise layer exists', () => {
    expect(evaluate([layer('stage', 's', [rule('a', 'allow')])], 'run.start', runAttrs, NOW)).toEqual({
      effect: 'deny',
      reason: 'config_invalid',
      decidingRuleId: null,
      matchedRuleIds: [],
    });
  });

  it('denies with no_matching_rule and lists nothing when the enterprise layer has no match', () => {
    expect(evaluate([layer('enterprise', 'e', [rule('a', 'allow', { registered: false })])], 'run.start', runAttrs, NOW)).toEqual({
      effect: 'deny',
      reason: 'no_matching_rule',
      decidingRuleId: null,
      matchedRuleIds: [],
    });
  });

  it('combines enterprise matches across layers with deny > require_approval > allow', () => {
    const layers = [layer('enterprise', 'e1', [rule('allow', 'allow'), rule('approve', 'require_approval')]), layer('enterprise', 'e2', [rule('deny', 'deny')])];
    expect(evaluate(layers, 'run.start', runAttrs, NOW)).toEqual({
      effect: 'deny',
      reason: 'policy_denied',
      decidingRuleId: 'e2/deny',
      matchedRuleIds: ['e1/allow', 'e1/approve', 'e2/deny'],
    });
  });

  it('keeps the first rule among equal effects', () => {
    const layers = [layer('enterprise', 'e', [rule('first', 'allow'), rule('second', 'allow')])];
    expect(evaluate(layers, 'run.start', runAttrs, NOW).decidingRuleId).toBe('e/first');
  });

  it('defaults the approver role and honours an explicit one', () => {
    const ent = [layer('enterprise', 'e', [rule('a', 'require_approval')])];
    expect(evaluate(ent, 'run.start', runAttrs, NOW)).toMatchObject({ effect: 'require_approval', reason: 'approval_required', approverRole: 'approver', decidingRuleId: 'e/a' });
    const withRole = [layer('enterprise', 'e', [rule('a', 'allow')]), layer('agent', 'ag', [rule('b', 'require_approval', {}, { approverRole: 'compliance' })])];
    expect(evaluate(withRole, 'run.start', runAttrs, NOW)).toMatchObject({ effect: 'require_approval', approverRole: 'compliance', decidingRuleId: 'ag/b', matchedRuleIds: ['e/a', 'ag/b'] });
  });

  it('lets lower layers escalate but never relax, recording every match', () => {
    const layers = [
      layer('enterprise', 'e', [rule('approve', 'require_approval')]),
      layer('business_unit', 'bu', [rule('allow', 'allow'), rule('approve-too', 'require_approval')]),
      layer('stage', 'st', [rule('deny', 'deny'), rule('later-approve', 'require_approval')]),
    ];
    expect(evaluate(layers, 'run.start', runAttrs, NOW)).toEqual({
      effect: 'deny',
      reason: 'policy_denied',
      decidingRuleId: 'st/deny',
      matchedRuleIds: ['e/approve', 'bu/allow', 'bu/approve-too', 'st/deny', 'st/later-approve'],
    });
  });

  it('skips non-matching lower-layer rules and allows when nothing escalates', () => {
    const layers = [layer('enterprise', 'e', [rule('allow', 'allow')]), layer('agent', 'ag', [rule('deny-ops', 'deny', { businessUnitId: 'ops' })])];
    expect(evaluate(layers, 'run.start', { ...runAttrs, businessUnitId: 'finance' }, NOW)).toEqual({
      effect: 'allow',
      reason: null,
      decidingRuleId: 'e/allow',
      matchedRuleIds: ['e/allow'],
    });
  });

  it('runs invariants before any policy', () => {
    const layers = [layer('enterprise', 'e', [rule('allow', 'allow', {}, { action: 'tool.invoke' })])];
    expect(evaluate(layers, 'tool.invoke', toolAttrs({ toolApproved: false }), NOW)).toMatchObject({ reason: 'tool_not_approved', invariant: true });
  });

  it('defaults "now" to the current time', () => {
    const layers = [layer('enterprise', 'e', [rule('expired', 'allow', {}, { expiresAt: '2000-01-01T00:00:00Z' })])];
    expect(evaluate(layers, 'run.start', runAttrs).reason).toBe('no_matching_rule');
  });
});
