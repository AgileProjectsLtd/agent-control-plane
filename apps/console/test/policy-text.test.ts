// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import type { PolicySetDocument } from '@acp/contracts';
import {
  changeCount,
  changeLines,
  changeReason,
  comparePolicies,
  conditionsOf,
  fieldsFor,
  markdownBody,
  matchOf,
  policyMarkdown,
  roleText,
  ruleProblems,
  ruleSentence,
  scopeText,
  segmentsText,
  suggestRuleId,
  whenSegments,
  type PolicyRule,
} from '../src/policyText';

const rule = (r: Partial<PolicyRule> & Pick<PolicyRule, 'id'>): PolicyRule => ({ action: 'tool.invoke', match: {}, effect: 'deny', ...r });
const set = (rules: PolicyRule[], extra: Partial<PolicySetDocument> = {}): PolicySetDocument => ({ kind: 'PolicySet', schemaVersion: 1, id: 'enterprise-baseline', rules, ...extra });

describe('a rule in plain words', () => {
  it('reads yes/no conditions as statements', () => {
    expect(ruleSentence(rule({ id: 'a', action: 'run.start', match: { registered: false } }))).toBe('Deny run starts when the agent is not registered');
    expect(ruleSentence(rule({ id: 'b', action: 'model.invoke', match: { crossRegionInference: true } }))).toBe('Deny model calls when the call uses cross-Region inference');
    expect(ruleSentence(rule({ id: 'c', effect: 'allow', match: { stage: 'sandbox', realSideEffect: false } }))).toBe('Allow tool calls when the stage is sandbox and the tool has no real side effect');
  });

  it('reads lists, exclusions and the approver', () => {
    const r = rule({ id: 'email-approval', effect: 'require_approval', approverRole: 'approver', match: { capability: 'external_email', agentId: { notIn: ['accounts-receivable'] } } });
    expect(ruleSentence(r)).toBe('Require approval for tool calls when the tool’s capability is external email and the agent is not accounts-receivable (approval from: approver)');
    expect(ruleSentence(rule({ id: 'w', effect: 'allow', match: { toolId: { in: ['crm-write', 'erp-write', 'ticket-write'] } } }))).toBe('Allow tool calls when the tool is crm-write, erp-write or ticket-write');
    expect(ruleSentence(rule({ id: 'e', match: { toolId: { equals: 'erp-write' } } }))).toBe('Deny tool calls when the tool is erp-write');
    expect(ruleSentence(rule({ id: 'k', match: { toolAdapter: { exists: false } } }))).toBe('Deny tool calls when the tool adapter is not known');
  });

  it('says that a restrictive "is not" rule also catches an unknown value, as the evaluator does', () => {
    const match = { modelOriginJurisdiction: { notIn: ['US', 'GB', 'EU'] } };
    expect(ruleSentence(rule({ id: 'j', action: 'model.invoke', match }))).toBe('Deny model calls when the model’s origin is not US, GB or EU, or is not known');
    expect(ruleSentence(rule({ id: 'j', action: 'model.invoke', effect: 'allow', match }))).toBe('Allow model calls when the model’s origin is not US, GB or EU');
  });

  it('names the approving role as people say it', () => {
    expect(roleText('cfo')).toBe('CFO');
    expect(roleText('agent_owner')).toBe('agent owner');
    expect(ruleSentence(rule({ id: 'f', effect: 'require_approval', approverRole: 'cfo', match: { toolId: 'erp-write' } }))).toBe('Require approval for tool calls when the tool is erp-write (approval from: CFO)');
  });

  it('reads a rule with no conditions and one with an expiry', () => {
    expect(ruleSentence(rule({ id: 'all', effect: 'allow' }))).toBe('Allow all tool calls');
    expect(segmentsText(whenSegments(rule({ id: 'all' })))).toBe('always');
    expect(ruleSentence(rule({ id: 'x', effect: 'allow', match: { toolId: 'erp-write' }, expiresAt: '2027-03-01T00:00:00Z' }))).toBe('Allow tool calls when the tool is erp-write, until 2027-03-01');
  });

  it('keeps the policy’s own values apart from the words around them', () => {
    const values = whenSegments(rule({ id: 'v', match: { capability: { in: ['read_only', 'draft_write'] } } })).filter((s) => typeof s !== 'string');
    expect(values).toEqual([{ value: 'read-only' }, { value: 'draft write' }]);
  });

  it('describes who a policy set applies to', () => {
    expect(scopeText(undefined)).toBe('Every agent');
    expect(scopeText({ level: 'business_unit', businessUnitId: 'sales' })).toBe('Agents in the sales business unit');
    expect(scopeText({ level: 'agent', agentId: 'code-review', stage: 'production' })).toBe('The code-review agent in production');
    expect(scopeText({ level: 'stage', stage: 'sandbox' })).toBe('Every agent in sandbox');
  });

  it('offers only the fields that describe the action', () => {
    expect(fieldsFor('run.start')).toEqual(['registered', 'stage', 'agentId', 'businessUnitId', 'risk', 'accessProfile']);
    expect(fieldsFor('model.invoke')).toContain('modelOriginJurisdiction');
    expect(fieldsFor('model.invoke')).not.toContain('toolId');
    expect(fieldsFor('tool.invoke')).toContain('capability');
  });
});

describe('conditions', () => {
  it('round-trip through the editable form', () => {
    const match = { stage: 'sandbox', realSideEffect: true, toolId: { in: ['crm-write', 'erp-write'] }, agentId: { notIn: ['accounts-receivable'] }, toolAdapter: { exists: true } } as PolicyRule['match'];
    expect(matchOf(conditionsOf(match))).toEqual(match);
  });

  it('writes "is" as the plain value', () => {
    expect(matchOf(conditionsOf({ toolId: { equals: 'erp-write' } }))).toEqual({ toolId: 'erp-write' });
  });
});

describe('what changed between two versions', () => {
  const before = set([
    rule({ id: 'deny-unregistered', action: 'run.start', match: { registered: false } }),
    rule({ id: 'email-approval', effect: 'require_approval', approverRole: 'approver', match: { capability: 'external_email', agentId: { notIn: ['accounts-receivable'] } } }),
    rule({ id: 'permit-routine-reminders', effect: 'allow', match: { capability: 'external_email', agentId: 'accounts-receivable', toolApproved: true } }),
  ]);

  it('reports nothing for the same policy, for reordered rules or for equivalent spellings', () => {
    expect(changeCount(comparePolicies(before, before))).toBe(0);
    expect(changeCount(comparePolicies(before, set([...before.rules].reverse())))).toBe(0);
    const a = set([rule({ id: 'r', match: { toolId: 'erp-write', capability: { in: ['read_only', 'draft_write'] } } })]);
    const b = set([rule({ id: 'r', match: { capability: { in: ['draft_write', 'read_only'] }, toolId: { equals: 'erp-write' } } })]);
    expect(changeCount(comparePolicies(a, b))).toBe(0);
  });

  it('lists removals and changes before additions, each as a sentence', () => {
    const after = set([
      before.rules[0]!,
      { ...before.rules[1]!, match: { capability: 'external_email' } },
      rule({ id: 'deny-erp-write', match: { toolId: 'erp-write' } }),
    ]);
    expect(changeLines(comparePolicies(before, after))).toEqual([
      'Removed “permit-routine-reminders”: Allow tool calls when the tool’s capability is external email and the agent is accounts-receivable and the tool is approved',
      'Changed “email-approval”: Require approval for tool calls when the tool’s capability is external email (approval from: approver) (was: Require approval for tool calls when the tool’s capability is external email and the agent is not accounts-receivable (approval from: approver))',
      'Added “deny-erp-write”: Deny tool calls when the tool is erp-write',
    ]);
  });

  it('names what changed when the rule reads the same', () => {
    const after = set([before.rules[0]!, { ...before.rules[1]!, description: 'Reviewed by Compliance.' }, before.rules[2]!]);
    expect(changeLines(comparePolicies(before, after))).toEqual(['Changed “email-approval”: note changed']);
  });

  it('reports a change of effect and of the policy set itself', () => {
    const after = set([{ ...before.rules[0]!, effect: 'allow' }, before.rules[1]!, before.rules[2]!], { description: 'Tighter.', scope: { level: 'stage', stage: 'production' } });
    const changes = comparePolicies(before, after);
    expect(changes.rules[0]).toMatchObject({ kind: 'changed', what: ['now “allow” instead of “deny”'] });
    expect(changes.other).toEqual(['Policy description changed', 'Now applies to: every agent in production (was: every agent)']);
  });

  it('shortens the summary kept in the audit record', () => {
    const many = set(Array.from({ length: 40 }, (_, i) => rule({ id: `deny-tool-${i}`, match: { toolId: `tool-${i}` } })));
    const reason = changeReason(comparePolicies(set([]), many));
    expect(reason.length).toBeLessThanOrEqual(480);
    expect(reason.endsWith('…')).toBe(true);
    expect(changeReason(comparePolicies(before, before))).toBe('');
  });
});

describe('naming and checking a rule', () => {
  it('suggests a name from what the rule does, unique among the others', () => {
    expect(suggestRuleId(rule({ id: '', match: { capability: 'external_email' } }), [])).toBe('deny-external-email');
    expect(suggestRuleId(rule({ id: '', match: { capability: 'external_email' } }), ['deny-external-email'])).toBe('deny-external-email-2');
    expect(suggestRuleId(rule({ id: '', effect: 'require_approval', match: { toolId: { notIn: ['crm-read'] } } }), [])).toBe('approve-not-crm-read');
    expect(suggestRuleId(rule({ id: '', effect: 'allow', action: 'model.invoke', match: { modelApproved: true } }), [])).toBe('allow-model-calls');
  });

  it('explains what the server would refuse', () => {
    const r = rule({ id: 'Bad Name', effect: 'require_approval', action: 'model.invoke' });
    const problems = ruleProblems(r, [{ field: 'stage', op: 'is', values: [] }, { field: 'stage', op: 'in', values: ['sandbox'] }], []);
    expect(problems).toHaveLength(4);
    expect(problems.join(' ')).toMatch(/rule name must start with a letter/);
    expect(problems.join(' ')).toMatch(/Approval can only be required for using a tool/);
    expect(ruleProblems(rule({ id: 'ok' }), [], ['ok'])).toEqual(['Another rule is already called “ok”.']);
    expect(ruleProblems(rule({ id: 'ok', match: { toolId: 'erp-write' } }), conditionsOf({ toolId: 'erp-write' }), ['other'])).toEqual([]);
  });
});

describe('the Markdown document', () => {
  it('writes an empty policy and a document with no body', () => {
    expect(policyMarkdown(set([]), '')).toBe('---\nkind: PolicySet\nschemaVersion: 1\nid: enterprise-baseline\nrules: []\n---\n');
  });

  it('lays rules out as the shipped policies do', () => {
    const written = policyMarkdown(set([rule({ id: 'email-approval', effect: 'require_approval', approverRole: 'approver', match: { capability: 'external_email', agentId: { notIn: ['accounts-receivable'] } } })]), 'Body.');
    expect(written).toContain('  - id: email-approval\n    action: tool.invoke\n    match: {capability: external_email, agentId: {notIn: [accounts-receivable]}}\n    effect: require_approval\n    approverRole: approver\n');
    expect(written.endsWith('---\nBody.\n')).toBe(true);
  });

  it('quotes values that YAML could read as something else', () => {
    const written = policyMarkdown(set([rule({ id: 'q', match: { modelOriginJurisdiction: { notIn: ['NO', 'US', 'null'] }, toolApproved: true } })]), '');
    expect(written).toContain('match: {modelOriginJurisdiction: {notIn: ["NO", US, "null"]}, toolApproved: true}');
  });

  it('finds the documentation part of a stored document', () => {
    expect(markdownBody('---\nkind: PolicySet\n---\n# Title\n\nText.\n')).toBe('# Title\n\nText.\n');
    expect(markdownBody('---\nkind: PolicySet\n---')).toBe('');
  });
});
