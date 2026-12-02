// SPDX-License-Identifier: Apache-2.0
// Pure, deterministic policy evaluator. No I/O, no regex on inputs, no code evaluation.
import type { BuiltinRole, MatchField, PolicyAction, PolicyEffect, PolicySetDocument, ReasonCode, Stage } from '@acp/contracts';

export type AttributeValue = string | boolean;
export type Attributes = Partial<Record<MatchField, AttributeValue>>;
export type Rule = PolicySetDocument['rules'][number];
export type LayerLevel = 'enterprise' | 'business_unit' | 'agent' | 'stage';

export interface PolicyLayer {
  level: LayerLevel;
  policySetId: string;
  rules: Rule[];
}

export interface Decision {
  effect: PolicyEffect;
  reason: ReasonCode | null;
  decidingRuleId: string | null;
  matchedRuleIds: string[];
  approverRole?: BuiltinRole;
  invariant?: boolean;
}

const LEVEL_ORDER: Record<LayerLevel, number> = { enterprise: 0, business_unit: 1, agent: 2, stage: 3 };
const EFFECT_RANK: Record<PolicyEffect, number> = { allow: 0, require_approval: 1, deny: 2 };

type Condition = Rule['match'][MatchField];

/**
 * Evaluates one condition. When the attribute is missing, conditions are evaluated
 * fail-safe: they never satisfy an allow rule, while `notIn` and `exists: false`
 * still satisfy restrictive (deny / require_approval) rules.
 */
export function conditionMatches(cond: Condition, value: AttributeValue | undefined, restrictive: boolean): boolean {
  const known = value !== undefined && value !== 'unknown';
  if (cond === undefined) return true;
  if (typeof cond === 'string' || typeof cond === 'boolean') return value !== undefined && value === cond;
  if ('equals' in cond) return value !== undefined && value === cond.equals;
  if ('in' in cond) return known && (cond.in as AttributeValue[]).includes(value as AttributeValue);
  if ('notIn' in cond) {
    if (!known) return restrictive;
    return !(cond.notIn as AttributeValue[]).includes(value as AttributeValue);
  }
  if ('exists' in cond) return cond.exists ? known : !known && (restrictive || value === undefined);
  return false;
}

export function ruleMatches(rule: Rule, action: PolicyAction, attrs: Attributes, now: Date): boolean {
  if (rule.action !== action) return false;
  if (rule.expiresAt && Date.parse(rule.expiresAt) <= now.getTime()) return false;
  const restrictive = rule.effect !== 'allow';
  for (const [field, cond] of Object.entries(rule.match) as Array<[MatchField, Condition]>) {
    if (!conditionMatches(cond, attrs[field], restrictive)) return false;
  }
  return true;
}

function combine(matched: Rule[]): Rule | undefined {
  let best: Rule | undefined;
  for (const r of matched) if (!best || EFFECT_RANK[r.effect] > EFFECT_RANK[best.effect]) best = r;
  return best;
}

/** Selects the policy sets that apply to a given agent context, ordered enterprise → stage. */
export function selectLayers(
  sets: PolicySetDocument[],
  ctx: { businessUnitId?: string; agentId?: string; stage?: Stage },
): PolicyLayer[] {
  const layers: PolicyLayer[] = [];
  for (const s of sets) {
    const scope = s.scope ?? { level: 'enterprise' as const };
    const applies =
      scope.level === 'enterprise' ||
      (scope.level === 'business_unit' && scope.businessUnitId === ctx.businessUnitId) ||
      (scope.level === 'agent' && scope.agentId === ctx.agentId && (!scope.stage || scope.stage === ctx.stage)) ||
      (scope.level === 'stage' && scope.stage === ctx.stage);
    if (applies) layers.push({ level: scope.level, policySetId: s.id, rules: s.rules });
  }
  return layers.sort((a, b) => LEVEL_ORDER[a.level] - LEVEL_ORDER[b.level] || a.policySetId.localeCompare(b.policySetId));
}

/** Non-editable platform invariants evaluated before any Markdown policy. */
export function checkInvariants(action: PolicyAction, attrs: Attributes): Decision | null {
  const deny = (reason: ReasonCode): Decision => ({ effect: 'deny', reason, decidingRuleId: `invariant:${reason}`, matchedRuleIds: [], invariant: true });
  if (attrs.registered !== true) return deny('unregistered_principal');
  if (attrs.stage !== 'sandbox' && attrs.stage !== 'production') return deny('stage_mismatch');
  if (action === 'tool.invoke') {
    if (attrs.toolApproved !== true) return deny('tool_not_approved');
    if (attrs.stage === 'sandbox' && attrs.realSideEffect !== false) return deny('sandbox_real_side_effect');
  }
  if (action === 'model.invoke' && attrs.modelApproved !== true) return deny('model_not_approved');
  return null;
}

/**
 * Evaluates layered policy. The enterprise layer defines the ceiling: an action must be
 * explicitly allowed (or approval-gated) there. Lower layers may only deny or require
 * approval. Precedence: deny > require_approval > allow. Unmatched actions are denied.
 */
export function evaluate(layers: PolicyLayer[], action: PolicyAction, attrs: Attributes, now: Date = new Date()): Decision {
  const invariant = checkInvariants(action, attrs);
  if (invariant) return invariant;

  const enterprise = layers.filter((l) => l.level === 'enterprise');
  const lower = layers.filter((l) => l.level !== 'enterprise');
  if (enterprise.length === 0) return { effect: 'deny', reason: 'config_invalid', decidingRuleId: null, matchedRuleIds: [] };

  const matchedIds: string[] = [];
  const enterpriseMatches: Rule[] = [];
  for (const layer of enterprise) {
    for (const rule of layer.rules) {
      if (ruleMatches(rule, action, attrs, now)) {
        enterpriseMatches.push(rule);
        matchedIds.push(`${layer.policySetId}/${rule.id}`);
      }
    }
  }
  let deciding = combine(enterpriseMatches);
  let decidingId = deciding ? matchedIds[enterpriseMatches.indexOf(deciding)]! : null;
  if (!deciding) return { effect: 'deny', reason: 'no_matching_rule', decidingRuleId: null, matchedRuleIds: matchedIds };

  for (const layer of lower) {
    for (const rule of layer.rules) {
      if (!ruleMatches(rule, action, attrs, now)) continue;
      const id = `${layer.policySetId}/${rule.id}`;
      matchedIds.push(id);
      // Lower layers cannot expand: allow rules are recorded but never relax a decision.
      if (rule.effect !== 'allow' && EFFECT_RANK[rule.effect] > EFFECT_RANK[deciding.effect]) {
        deciding = rule;
        decidingId = id;
      }
    }
  }
  if (deciding.effect === 'deny') return { effect: 'deny', reason: 'policy_denied', decidingRuleId: decidingId, matchedRuleIds: matchedIds };
  if (deciding.effect === 'require_approval') {
    return {
      effect: 'require_approval',
      reason: 'approval_required',
      decidingRuleId: decidingId,
      matchedRuleIds: matchedIds,
      approverRole: deciding.approverRole ?? 'approver',
    };
  }
  return { effect: 'allow', reason: null, decidingRuleId: decidingId, matchedRuleIds: matchedIds };
}
