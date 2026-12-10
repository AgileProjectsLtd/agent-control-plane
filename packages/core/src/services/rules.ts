// SPDX-License-Identifier: Apache-2.0
// The rules a workspace can switch on. Each one is a fixed, plain check written here in TypeScript: there is no
// rule language. A rule either stops a step in ACP, sends an approval to a role, or flags an entry.
import { EXCEPTION_RULES, LIMITS, RULE_DEFINITIONS, SENSITIVE_DATA_CATEGORIES, type ApprovalKind, type ApprovalStatus, type BuiltinRole, type DataCategory, type RiskLevel, type RuleFlag, type RuleId, type RulesDocument, type RuleSetting, type UseCaseState, type UseCaseType } from '@acp/contracts';

export type EnabledRules = ReadonlySet<RuleId>;

/** The rules in force: each rule's default unless the workspace has switched it. */
export function enabledRules(doc: RulesDocument | undefined): Set<RuleId> {
  const chosen = new Map((doc?.rules ?? []).map((r) => [r.id, r.enabled]));
  return new Set(RULE_DEFINITIONS.filter((d) => chosen.get(d.id) ?? d.defaultEnabled).map((d) => d.id));
}

export function ruleSettings(doc: RulesDocument | undefined): RuleSetting[] {
  const on = enabledRules(doc);
  return RULE_DEFINITIONS.map((d) => ({ id: d.id, label: d.label, description: d.description, appliedBy: d.appliedBy, enabled: on.has(d.id) }));
}

/** The parts of an entry the rules look at. */
export interface RuleSubject {
  type: UseCaseType;
  risk: RiskLevel;
  dataCategories: DataCategory[];
  ownerEmail?: string;
  state: UseCaseState;
  /** Set when it was paused before going live: it is then not counted as in use. */
  pausedFrom?: string;
  lastReviewedAt: string;
}

export const handlesSensitiveData = (s: Pick<RuleSubject, 'dataCategories'>): boolean => s.dataCategories.some((c) => SENSITIVE_DATA_CATEGORIES.includes(c));
const inUse = (s: Pick<RuleSubject, 'state' | 'pausedFrom'>) => s.state === 'live' || (s.state === 'paused' && !s.pausedFrom);

/** True when nobody has confirmed or changed the entry within the review period. */
export function reviewDue(s: Pick<RuleSubject, 'state' | 'lastReviewedAt'>, rules: EnabledRules, now: Date): boolean {
  if (!rules.has('review_every_six_months') || s.state === 'retired') return false;
  const due = new Date(s.lastReviewedAt);
  due.setUTCMonth(due.getUTCMonth() + LIMITS.reviewMonths);
  return due.getTime() <= now.getTime();
}

const RISK_ORDER: readonly string[] = ['low', 'medium', 'high', 'critical'];

/** What an approval request asks the approvers to approve. */
export const approvalScope = (s: Pick<RuleSubject, 'risk' | 'dataCategories'>): { risk: RuleSubject['risk']; sensitiveData: boolean } => ({ risk: s.risk, sensitiveData: handlesSensitiveData(s) });

/** True when a card now describes something riskier than what was approved: a higher risk, or information about people where there was none. */
export function outgrows(s: Pick<RuleSubject, 'risk' | 'dataCategories'>, scope: { risk: string; sensitiveData: boolean }): boolean {
  return RISK_ORDER.indexOf(s.risk) > RISK_ORDER.indexOf(scope.risk) || (handlesSensitiveData(s) && !scope.sensitiveData);
}

/**
 * What a switched-on rule has to say about an entry as it stands. `exceptions` are rules this use case has an
 * approved exception to: the flag is still shown, marked as excused.
 */
export function flagsFor(s: RuleSubject, approval: ApprovalStatus, rules: EnabledRules, exceptions: ReadonlySet<RuleId> = new Set()): RuleFlag[] {
  if (s.state === 'retired') return [];
  const flags: RuleFlag[] = [];
  const flag = (ruleId: RuleId, message: string) => flags.push({ ruleId, message, exception: EXCEPTION_RULES.includes(ruleId) && exceptions.has(ruleId) });
  if (rules.has('owner_required') && !s.ownerEmail) flag('owner_required', 'No named owner with an email address.');
  if (rules.has('approval_before_live') && inUse(s) && approval !== 'approved') {
    flag('approval_before_live', approval === 'lapsed' ? 'Changed to something riskier since it was approved; it needs approving again.' : 'In use without an approval recorded here.');
  }
  if (rules.has('no_sensitive_data_in_public_tools') && s.type === 'public_tool' && handlesSensitiveData(s)) {
    flag('no_sensitive_data_in_public_tools', 'A public AI tool recorded as handling information about people.');
  }
  return flags;
}

/** The roles that must sign an approval request, in the order they are shown. */
export function requiredSignoffs(kind: ApprovalKind, s: Pick<RuleSubject, 'risk' | 'dataCategories'>, rules: EnabledRules): BuiltinRole[] {
  // An exception excuses a use case from a policy the Compliance lead owns.
  if (kind === 'exception') return ['compliance'];
  const roles: BuiltinRole[] = ['cto'];
  const highRisk = s.risk === 'high' || s.risk === 'critical';
  if ((rules.has('compliance_signs_high_risk') && highRisk) || (rules.has('compliance_signs_sensitive_data') && handlesSensitiveData(s))) roles.push('compliance');
  if (rules.has('finance_signs_off')) roles.push('cfo');
  if (rules.has('chief_executive_signs_critical') && s.risk === 'critical') roles.push('ceo');
  return roles;
}
