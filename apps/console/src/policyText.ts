// SPDX-License-Identifier: Apache-2.0
// Policy sets in plain words. Everything here is a pure function of the policy document: how a rule reads,
// what changed between two versions, and the Markdown document for an amended policy. No model writes any
// of this text, and the server validates whatever is published, so nothing here is trusted.
import { ID_PATTERN, MATCH_FIELDS, type MatchField, type PolicyAction, type PolicyEffect, type PolicySetDocument } from '@acp/contracts';

export type PolicyRule = PolicySetDocument['rules'][number];
export type RuleMatch = PolicyRule['match'];
export type Scalar = string | boolean;

/** How a condition compares a field. `known` and `unknown` test whether the value could be established. */
export type Operator = 'is' | 'in' | 'notIn' | 'known' | 'unknown';
export interface Condition {
  field: MatchField;
  op: Operator;
  values: Scalar[];
}

export const POLICY_ACTION_ORDER: readonly PolicyAction[] = ['run.start', 'model.invoke', 'tool.invoke'];
export const ACTION_TITLE: Record<PolicyAction, string> = { 'run.start': 'Starting a run', 'model.invoke': 'Calling a model', 'tool.invoke': 'Using a tool' };
const ACTION_NOUN: Record<PolicyAction, string> = { 'run.start': 'run starts', 'model.invoke': 'model calls', 'tool.invoke': 'tool calls' };
export const EFFECT_LABEL: Record<PolicyEffect, string> = { allow: 'Allow', require_approval: 'Needs approval', deny: 'Deny' };
const EFFECT_VERB: Record<PolicyEffect, string> = { allow: 'Allow', require_approval: 'Require approval for', deny: 'Deny' };
/** Strongest first: the order rules are listed in, and the order in which they win. */
export const EFFECT_ORDER: readonly PolicyEffect[] = ['deny', 'require_approval', 'allow'];

interface FieldText {
  /** Name in a form. */
  label: string;
  /** Noun phrase in a sentence: "the tool is crm-write". */
  noun?: string;
  /** Sentences for a yes/no field. */
  yes?: string;
  no?: string;
  /** The actions the field describes; fields with none apply to every action. */
  actions?: readonly PolicyAction[];
}

export const FIELD_TEXT: Record<MatchField, FieldText> = {
  registered: { label: 'Agent is registered', yes: 'the agent is registered', no: 'the agent is not registered' },
  stage: { label: 'Stage', noun: 'the stage' },
  agentId: { label: 'Agent', noun: 'the agent' },
  businessUnitId: { label: 'Business unit', noun: 'the business unit' },
  risk: { label: 'Agent risk', noun: 'the agent’s risk' },
  accessProfile: { label: 'Access profile', noun: 'the access profile' },
  modelRef: { label: 'Model', noun: 'the model', actions: ['model.invoke'] },
  modelProvider: { label: 'Model provider', noun: 'the model provider', actions: ['model.invoke'] },
  modelApproved: { label: 'Model is approved', yes: 'the model is approved', no: 'the model is not approved', actions: ['model.invoke'] },
  modelOriginJurisdiction: { label: 'Model origin', noun: 'the model’s origin', actions: ['model.invoke'] },
  modelHostingJurisdiction: { label: 'Model hosting location', noun: 'the model’s hosting location', actions: ['model.invoke'] },
  modelWeightAvailability: { label: 'Model weight availability', noun: 'the model’s weight availability', actions: ['model.invoke'] },
  crossRegionInference: { label: 'Cross-Region inference', yes: 'the call uses cross-Region inference', no: 'the call does not use cross-Region inference', actions: ['model.invoke'] },
  toolId: { label: 'Tool', noun: 'the tool', actions: ['tool.invoke'] },
  toolAdapter: { label: 'Tool adapter', noun: 'the tool adapter', actions: ['tool.invoke'] },
  capability: { label: 'Tool capability', noun: 'the tool’s capability', actions: ['tool.invoke'] },
  toolApproved: { label: 'Tool is approved', yes: 'the tool is approved', no: 'the tool is not approved', actions: ['tool.invoke'] },
  realSideEffect: { label: 'Real side effect', yes: 'the tool has a real side effect', no: 'the tool has no real side effect', actions: ['tool.invoke'] },
};

/** Fields whose value can be the word "unknown": a restrictive "is not" rule also catches those. */
const MAY_BE_UNKNOWN: ReadonlySet<MatchField> = new Set(['modelOriginJurisdiction', 'modelHostingJurisdiction', 'modelWeightAvailability']);

const VALUE_TEXT: Record<string, string> = {
  read_only: 'read-only',
  draft_write: 'draft write',
  external_email: 'external email',
  system_of_record_write: 'system-of-record write',
};

export const isBooleanField = (field: MatchField): boolean => MATCH_FIELDS[field] === 'boolean';
export const fieldsFor = (action: PolicyAction): MatchField[] =>
  (Object.keys(MATCH_FIELDS) as MatchField[]).filter((f) => !FIELD_TEXT[f].actions || FIELD_TEXT[f].actions.includes(action));
export const valueText = (v: Scalar): string => (typeof v === 'boolean' ? (v ? 'yes' : 'no') : (VALUE_TEXT[v] ?? v));

/** The conditions of a rule, one per field, in the order they are written. */
export function conditionsOf(match: RuleMatch): Condition[] {
  const out: Condition[] = [];
  for (const [field, cond] of Object.entries(match) as Array<[MatchField, RuleMatch[MatchField]]>) {
    if (cond === undefined) continue;
    if (typeof cond === 'string' || typeof cond === 'boolean') out.push({ field, op: 'is', values: [cond] });
    else if ('equals' in cond) out.push({ field, op: 'is', values: [cond.equals] });
    else if ('in' in cond) out.push({ field, op: 'in', values: [...cond.in] });
    else if ('notIn' in cond) out.push({ field, op: 'notIn', values: [...cond.notIn] });
    else if ('exists' in cond) out.push({ field, op: cond.exists ? 'known' : 'unknown', values: [] });
  }
  return out;
}

/** The `match` of a rule for these conditions. A later condition on the same field replaces an earlier one. */
export function matchOf(conditions: Condition[]): RuleMatch {
  const match: Record<string, unknown> = {};
  for (const c of conditions) {
    if (c.op === 'known' || c.op === 'unknown') match[c.field] = { exists: c.op === 'known' };
    else if (c.op === 'is') match[c.field] = c.values[0];
    else match[c.field] = { [c.op]: [...c.values] };
  }
  return match as RuleMatch;
}

/** A piece of a sentence; `value` pieces are the policy's own values and are shown emphasised. */
export type Segment = string | { value: string };
export const segmentsText = (segments: Segment[]): string => segments.map((s) => (typeof s === 'string' ? s : s.value)).join('');

function listSegments(values: Scalar[]): Segment[] {
  const out: Segment[] = [];
  values.forEach((v, i) => {
    if (i > 0) out.push(i === values.length - 1 ? ' or ' : ', ');
    out.push({ value: valueText(v) });
  });
  return out;
}

/** One condition as a clause: "the tool’s capability is external email". */
export function conditionSegments(c: Condition, effect: PolicyEffect): Segment[] {
  const text = FIELD_TEXT[c.field] ?? { label: c.field, noun: c.field };
  if (c.op === 'is' && typeof c.values[0] === 'boolean' && text.yes && text.no) return [c.values[0] ? text.yes : text.no];
  const noun = text.noun ?? `“${text.label.toLowerCase()}”`;
  if (c.op === 'known') return [`${noun} is known`];
  if (c.op === 'unknown') return [`${noun} is not known`];
  if (c.op === 'notIn') {
    const alsoUnknown = effect !== 'allow' && MAY_BE_UNKNOWN.has(c.field);
    return [`${noun} is not `, ...listSegments(c.values), ...(alsoUnknown ? [', or is not known'] : [])];
  }
  return [`${noun} is `, ...listSegments(c.values)];
}

/** Everything after the effect: "when the stage is sandbox and the tool has a real side effect". */
export function whenSegments(rule: PolicyRule): Segment[] {
  const conditions = conditionsOf(rule.match);
  if (conditions.length === 0) return ['always'];
  const out: Segment[] = ['when '];
  conditions.forEach((c, i) => {
    if (i > 0) out.push(' and ');
    out.push(...conditionSegments(c, rule.effect));
  });
  return out;
}

const day = (iso: string): string => iso.slice(0, 10);

/** A role as people say it: "CFO", "agent owner". */
export function roleText(role: string): string {
  return /^c[a-z]o$/.test(role) ? role.toUpperCase() : role.replace(/_/g, ' ');
}

/** A rule as one sentence, for change summaries and the audit record. */
export function ruleSentence(rule: PolicyRule): string {
  const conditions = conditionsOf(rule.match);
  const what = conditions.length ? `${EFFECT_VERB[rule.effect]} ${ACTION_NOUN[rule.action]} ${segmentsText(whenSegments(rule))}` : `${EFFECT_VERB[rule.effect]} all ${ACTION_NOUN[rule.action]}`;
  const approver = rule.effect === 'require_approval' && rule.approverRole ? ` (approval from: ${roleText(rule.approverRole)})` : '';
  const until = rule.expiresAt ? `, until ${day(rule.expiresAt)}` : '';
  return `${what}${approver}${until}`;
}

/** Who a policy set applies to. */
export function scopeText(scope: PolicySetDocument['scope']): string {
  const s = scope ?? { level: 'enterprise' as const };
  if (s.level === 'business_unit') return `Agents in the ${s.businessUnitId ?? '?'} business unit`;
  if (s.level === 'agent') return `The ${s.agentId ?? '?'} agent${s.stage ? ` in ${s.stage}` : ''}`;
  if (s.level === 'stage') return `Every agent in ${s.stage ?? '?'}`;
  return 'Every agent';
}

// ---------------- what changed ----------------

const canonical = (v: unknown): string =>
  Array.isArray(v)
    ? `[${v.map(canonical).join(',')}]`
    : v && typeof v === 'object'
      ? `{${Object.keys(v as object)
          .sort()
          .map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`)
          .join(',')}}`
      : JSON.stringify(v ?? null);

/** Conditions in a form where equivalent spellings compare equal (`x` and `{equals: x}`; list order). */
const conditionKey = (match: RuleMatch): string =>
  canonical(
    conditionsOf(match)
      .map((c) => ({ field: c.field, op: c.op === 'in' && c.values.length === 1 ? 'is' : c.op, values: [...c.values].map(String).sort() }))
      .sort((a, b) => a.field.localeCompare(b.field)),
  );

export type RuleChange = { kind: 'added'; rule: PolicyRule } | { kind: 'removed'; rule: PolicyRule } | { kind: 'changed'; before: PolicyRule; after: PolicyRule; what: string[] };
export interface PolicyChanges {
  rules: RuleChange[];
  /** Changes to the policy set itself (its description or who it applies to). */
  other: string[];
}

/** What differs between two rules with the same name; empty when they mean and say the same. */
export function ruleDifferences(before: PolicyRule, after: PolicyRule): string[] {
  const what: string[] = [];
  if (before.effect !== after.effect) what.push(`now “${EFFECT_LABEL[after.effect].toLowerCase()}” instead of “${EFFECT_LABEL[before.effect].toLowerCase()}”`);
  if (before.action !== after.action) what.push(`now applies to ${ACTION_NOUN[after.action]} instead of ${ACTION_NOUN[before.action]}`);
  if (conditionKey(before.match) !== conditionKey(after.match)) what.push('conditions changed');
  if ((before.approverRole ?? '') !== (after.approverRole ?? '')) what.push(after.approverRole ? `approval now from ${roleText(after.approverRole)}` : 'approver removed');
  if ((before.expiresAt ?? '') !== (after.expiresAt ?? '')) what.push(after.expiresAt ? `expires ${day(after.expiresAt)}` : 'no longer expires');
  if ((before.exceptionReference ?? '') !== (after.exceptionReference ?? '')) what.push(after.exceptionReference ? `exception reference is now ${after.exceptionReference}` : 'exception reference removed');
  if ((before.description ?? '') !== (after.description ?? '')) what.push(after.description ? 'note changed' : 'note removed');
  return what;
}

/** Compares two versions of a policy set, rule by rule. The order of rules has no effect and is ignored. */
export function comparePolicies(before: Pick<PolicySetDocument, 'rules' | 'description' | 'scope'>, after: Pick<PolicySetDocument, 'rules' | 'description' | 'scope'>): PolicyChanges {
  const previous = new Map(before.rules.map((r) => [r.id, r]));
  const next = new Map(after.rules.map((r) => [r.id, r]));
  const rules: RuleChange[] = [];
  for (const rule of after.rules) {
    const old = previous.get(rule.id);
    if (!old) rules.push({ kind: 'added', rule });
    else {
      const what = ruleDifferences(old, rule);
      if (what.length) rules.push({ kind: 'changed', before: old, after: rule, what });
    }
  }
  for (const rule of before.rules) if (!next.has(rule.id)) rules.push({ kind: 'removed', rule });
  const other: string[] = [];
  if ((before.description ?? '') !== (after.description ?? '')) other.push('Policy description changed');
  if (canonical(before.scope ?? { level: 'enterprise' }) !== canonical(after.scope ?? { level: 'enterprise' })) other.push(`Now applies to: ${scopeText(after.scope).toLowerCase()} (was: ${scopeText(before.scope).toLowerCase()})`);
  return { rules, other };
}

export const changeCount = (c: PolicyChanges): number => c.rules.length + c.other.length;

/** One change as a sentence. */
export function changeText(c: RuleChange): string {
  if (c.kind === 'added') return `Added “${c.rule.id}”: ${ruleSentence(c.rule)}`;
  if (c.kind === 'removed') return `Removed “${c.rule.id}”: ${ruleSentence(c.rule)}`;
  const was = ruleSentence(c.before);
  const now = ruleSentence(c.after);
  return was === now ? `Changed “${c.after.id}”: ${c.what.join(', ')}` : `Changed “${c.after.id}”: ${now} (was: ${was})`;
}

/** The whole change as lines of text, most consequential first: removals and changes before additions. */
export function changeLines(changes: PolicyChanges): string[] {
  const rank = { removed: 0, changed: 1, added: 2 } as const;
  return [...[...changes.rules].sort((a, b) => rank[a.kind] - rank[b.kind]).map(changeText), ...changes.other];
}

/** A short form of the summary for the audit record of a publication. */
export function changeReason(changes: PolicyChanges, max = 480): string {
  const lines = changeLines(changes);
  const text = lines.join('; ');
  return text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`;
}

// ---------------- naming and checking a rule ----------------

const ID_REGEX = new RegExp(ID_PATTERN);
const slug = (s: string): string =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');

/** A name for a new rule from what it does ("deny-external-email"), unique among `taken`. */
export function suggestRuleId(rule: Pick<PolicyRule, 'effect' | 'action' | 'match'>, taken: Iterable<string>): string {
  const verb = { allow: 'allow', require_approval: 'approve', deny: 'deny' }[rule.effect];
  const first = conditionsOf(rule.match).find((c) => c.values.length > 0 && typeof c.values[0] === 'string');
  const subject = first ? `${first.op === 'notIn' ? 'not-' : ''}${slug(valueText(first.values[0]!))}` : slug(ACTION_NOUN[rule.action]);
  const base = `${verb}-${subject || 'rule'}`.slice(0, 56).replace(/-+$/, '');
  const used = new Set(taken);
  if (!used.has(base)) return base;
  for (let n = 2; ; n++) if (!used.has(`${base}-${n}`)) return `${base}-${n}`;
}

/** Problems that would make the server refuse a rule, in plain words. Empty when the rule can be saved. */
export function ruleProblems(rule: PolicyRule, conditions: Condition[], otherIds: Iterable<string>): string[] {
  const problems: string[] = [];
  if (!ID_REGEX.test(rule.id)) problems.push('The rule name must start with a letter and use only lower-case letters, digits and hyphens (up to 63 characters).');
  else if (new Set(otherIds).has(rule.id)) problems.push(`Another rule is already called “${rule.id}”.`);
  if (rule.effect === 'require_approval' && rule.action !== 'tool.invoke') problems.push('Approval can only be required for using a tool.');
  const seen = new Set<string>();
  for (const c of conditions) {
    const label = FIELD_TEXT[c.field]?.label ?? c.field;
    if (seen.has(c.field)) problems.push(`“${label}” is used in more than one condition; combine them into one.`);
    seen.add(c.field);
    if ((c.op === 'is' || c.op === 'in' || c.op === 'notIn') && c.values.length === 0) problems.push(`Choose a value for “${label}”.`);
  }
  if (rule.expiresAt && Number.isNaN(Date.parse(rule.expiresAt))) problems.push('The expiry is not a valid date and time.');
  return problems;
}

// ---------------- the document ----------------

const PLAIN = /^[A-Za-z][A-Za-z0-9_.-]*$/;
const RESERVED = /^(true|false|null|yes|no|on|off|y|n)$/i;

/** A YAML scalar: written bare when it is unambiguous, quoted otherwise. */
export function scalar(v: unknown): string {
  if (typeof v === 'boolean' || typeof v === 'number') return String(v);
  const s = String(v);
  return PLAIN.test(s) && !RESERVED.test(s) ? s : JSON.stringify(s);
}

/** A value on one line (YAML flow style): `{capability: external_email, toolId: {in: [crm-write]}}`. */
export function flow(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(flow).join(', ')}]`;
  if (v && typeof v === 'object')
    return `{${Object.entries(v as Record<string, unknown>)
      .filter(([, x]) => x !== undefined)
      .map(([k, x]) => `${scalar(k)}: ${flow(x)}`)
      .join(', ')}}`;
  return scalar(v);
}

const RULE_KEYS = ['id', 'description', 'action', 'match', 'effect', 'approverRole', 'expiresAt', 'exceptionReference'] as const;
const SET_KEYS = ['kind', 'schemaVersion', 'id', 'description', 'scope', 'rules'] as const;

/**
 * The Markdown document for a policy set: YAML front matter in the layout the shipped policies use (one rule
 * per block, conditions on one line), followed by the documentation body unchanged.
 */
export function policyMarkdown(doc: PolicySetDocument, body: string): string {
  const set = doc as unknown as Record<string, unknown>;
  const lines: string[] = ['---', `kind: ${scalar(doc.kind)}`, `schemaVersion: ${scalar(doc.schemaVersion)}`, `id: ${scalar(doc.id)}`];
  if (doc.description !== undefined) lines.push(`description: ${JSON.stringify(doc.description)}`);
  if (doc.scope) {
    lines.push('scope:');
    for (const [k, v] of Object.entries(doc.scope)) if (v !== undefined) lines.push(`  ${k}: ${scalar(v)}`);
  }
  for (const [k, v] of Object.entries(set)) if (!(SET_KEYS as readonly string[]).includes(k) && v !== undefined) lines.push(`${scalar(k)}: ${flow(v)}`);
  if (doc.rules.length === 0) lines.push('rules: []');
  else lines.push('rules:');
  for (const rule of doc.rules) {
    const r = rule as unknown as Record<string, unknown>;
    const entries: Array<[string, string]> = [];
    for (const k of RULE_KEYS) {
      const v = r[k];
      if (v === undefined) continue;
      entries.push([k, k === 'match' ? flow(v) : k === 'description' || k === 'expiresAt' || k === 'exceptionReference' ? JSON.stringify(v) : scalar(v)]);
    }
    for (const [k, v] of Object.entries(r)) if (!(RULE_KEYS as readonly string[]).includes(k) && v !== undefined) entries.push([scalar(k), flow(v)]);
    entries.forEach(([k, v], i) => lines.push(`${i === 0 ? '  - ' : '    '}${k}: ${v}`));
  }
  lines.push('---');
  const text = body.replace(/\r\n/g, '\n').replace(/\s+$/u, '');
  return `${lines.join('\n')}\n${text ? `${text}\n` : ''}`;
}

/** The documentation part of a stored Markdown document: everything after the front matter. */
export function markdownBody(markdown: string): string {
  const text = markdown.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  if (!text.startsWith('---\n')) return text;
  const end = text.indexOf('\n---', 4);
  return end < 0 ? '' : text.slice(end + 4).replace(/^\n/, '');
}
