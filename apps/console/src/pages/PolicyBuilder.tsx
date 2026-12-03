// SPDX-License-Identifier: Apache-2.0
// A policy set as rules in plain words. Reading needs no YAML: each rule is a row that says what happens and
// when. "Amend policy" edits the rows through forms built from the closed policy vocabulary, "Review changes"
// saves a draft and lists what would change, and publishing activates that draft. The Markdown document stays
// the source of truth: it is generated from the rows, validated by the server and shown on request.
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  ACCESS_PROFILES,
  BUILTIN_ROLES,
  CAPABILITIES,
  MODEL_PROVIDERS,
  POLICY_EFFECTS,
  RISK_LEVELS,
  STAGES,
  TOOL_ADAPTERS,
  WEIGHT_AVAILABILITY,
  type BuiltinRole,
  type ConfigDocumentMeta,
  type MatchField,
  type PolicyAction,
  type PolicyEffect,
  type PolicySetDocument,
} from '@acp/contracts';
import { Alert, Button, Dialog, ErrorState, Field, Icon, Segmented, Spinner, useAsync } from '@acp/ui';
import { ApiError, api, issuesOf } from '../api';
import { personName } from '../components/AgentCard';
import { activationPermitted } from '../configAccess';
import { dateTime, short, title } from '../format';
import {
  ACTION_TITLE,
  EFFECT_LABEL,
  EFFECT_ORDER,
  FIELD_TEXT,
  POLICY_ACTION_ORDER,
  changeCount,
  changeReason,
  comparePolicies,
  conditionSegments,
  conditionsOf,
  fieldsFor,
  isBooleanField,
  markdownBody,
  matchOf,
  policyMarkdown,
  roleText,
  ruleDifferences,
  ruleProblems,
  ruleSentence,
  scopeText,
  suggestRuleId,
  valueText,
  whenSegments,
  type Condition,
  type PolicyChanges,
  type PolicyRule,
  type Scalar,
  type Segment,
} from '../policyText';
import { useSession } from '../session';

interface Issue {
  path: string;
  message: string;
  severity?: string;
}
interface ActiveDoc {
  meta: ConfigDocumentMeta;
  markdown: string;
  data: PolicySetDocument;
  manifestRevision: number;
}
interface RevisionDoc {
  meta: ConfigDocumentMeta;
  markdown: string;
  data: PolicySetDocument;
}
interface ValidationReport {
  valid: boolean;
  issues: Issue[];
  impact: { affectedAgents: string[]; summary: string[] };
}
/** Values the installation knows for the fields that must name something that exists. */
type References = Partial<Record<MatchField, string[]>>;

const FIXED_OPTIONS: Partial<Record<MatchField, readonly string[]>> = {
  stage: STAGES,
  risk: RISK_LEVELS,
  accessProfile: ACCESS_PROFILES,
  capability: CAPABILITIES,
  modelWeightAvailability: WEIGHT_AVAILABILITY,
  modelProvider: MODEL_PROVIDERS,
  toolAdapter: TOOL_ADAPTERS,
};

/** The condition a new rule most often starts with, offered first. */
const FIRST_CONDITION: Record<PolicyAction, MatchField[]> = {
  'run.start': ['stage', 'agentId'],
  'model.invoke': ['modelRef', 'modelProvider'],
  'tool.invoke': ['toolId', 'capability'],
};

// ---------------- small pieces ----------------

function EffectPill({ effect }: { effect: PolicyEffect }) {
  return <span className={`policy-effect policy-effect--${effect}`}>{EFFECT_LABEL[effect]}</span>;
}

function Sentence({ segments }: { segments: Segment[] }) {
  return <>{segments.map((s, i) => (typeof s === 'string' ? <span key={i}>{s}</span> : <strong key={i}>{s.value}</strong>))}</>;
}

function saveText(filename: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/markdown;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

/** A server issue in words: "/rules/3/match/toolId" becomes the name of the rule it is about. */
function issueText(issue: Issue, rules: PolicyRule[]): string {
  const m = /\/rules\/(\d+)(?:\/([A-Za-z]+)(?:\/([A-Za-z]+))?)?/.exec(issue.path);
  const rule = m ? rules[Number(m[1])] : undefined;
  if (!rule) return issue.path && issue.path !== '/' ? `${issue.message} (${issue.path})` : issue.message;
  const field = m?.[3] && m[3] in FIELD_TEXT ? ` (${FIELD_TEXT[m[3] as MatchField].label.toLowerCase()})` : '';
  return `Rule “${rule.id}”${field}: ${issue.message}`;
}

function Issues({ issues, rules }: { issues: Issue[]; rules: PolicyRule[] }) {
  if (!issues.length) return null;
  return (
    <ul className="policy-issues" data-testid="policy-issues">
      {issues.map((i, n) => (
        <li key={n} className={i.severity === 'warning' ? 'warn' : 'error'}>
          <Icon name="alert" size={16} />
          <span>{issueText(i, rules)}</span>
        </li>
      ))}
    </ul>
  );
}

/** A failure: the server's own error as the console shows it everywhere, or this screen's explanation in words. */
function Problem({ error }: { error: unknown }) {
  if (error instanceof ApiError || !(error instanceof Error)) return <ErrorState error={error} />;
  return (
    <Alert tone="danger" role="alert">
      {error.message}
    </Alert>
  );
}

function ChangeList({ changes }: { changes: PolicyChanges }) {
  if (changeCount(changes) === 0) return <p className="acp-muted">No changes to the rules.</p>;
  const rank = { removed: 0, changed: 1, added: 2 } as const;
  const label = { removed: 'Removed', changed: 'Changed', added: 'Added' } as const;
  const rules = [...changes.rules].sort((a, b) => rank[a.kind] - rank[b.kind]);
  return (
    <ul className="policy-changes" data-testid="policy-changes">
      {rules.map((c) => {
        const now = c.kind === 'changed' ? c.after : c.rule;
        const reads = c.kind === 'changed' ? ruleSentence(c.before) !== ruleSentence(c.after) : true;
        return (
          <li key={`${c.kind}:${now.id}`} className={`policy-change policy-change--${c.kind}`}>
            <span className="policy-change__kind">{label[c.kind]}</span>
            <div>
              <p className={c.kind === 'removed' ? 'policy-change__gone' : undefined}>{ruleSentence(now)}</p>
              {c.kind === 'changed' && reads ? <p className="acp-small acp-muted">Was: {ruleSentence(c.before)}</p> : null}
              {c.kind === 'changed' && !reads ? <p className="acp-small acp-muted">{title(c.what.join(', '))}</p> : null}
              <p className="acp-small acp-muted">
                <code>{now.id}</code>
              </p>
            </div>
          </li>
        );
      })}
      {changes.other.map((o) => (
        <li key={o} className="policy-change policy-change--changed">
          <span className="policy-change__kind">Changed</span>
          <div>
            <p>{o}</p>
          </div>
        </li>
      ))}
    </ul>
  );
}

// ---------------- one rule, read ----------------

type RowState = 'same' | 'added' | 'changed' | 'removed';
const ROW_TAG: Record<Exclude<RowState, 'same'>, string> = { added: 'New', changed: 'Changed', removed: 'Removed' };

function RuleRow({ rule, state = 'same', children }: { rule: PolicyRule; state?: RowState; children?: ReactNode }) {
  const facts = [
    rule.effect === 'require_approval' && rule.approverRole ? `Approval from: ${roleText(rule.approverRole)}` : '',
    rule.expiresAt ? `Expires ${rule.expiresAt.slice(0, 10)}` : '',
    rule.exceptionReference ? `Exception ${rule.exceptionReference}` : '',
  ].filter(Boolean);
  return (
    <li className={`policy-rule policy-rule--${rule.effect}${state === 'same' ? '' : ` policy-rule--${state}`}`} data-testid="policy-rule" data-rule={rule.id}>
      <div className="policy-rule__main">
        <EffectPill effect={rule.effect} />
        <p className="policy-rule__when">
          <Sentence segments={whenSegments(rule)} />
        </p>
      </div>
      {rule.description ? <p className="policy-rule__note">{rule.description}</p> : null}
      <p className="policy-rule__meta">
        {state === 'same' ? null : <span className={`policy-tag policy-tag--${state}`}>{ROW_TAG[state]}</span>}
        <code>{rule.id}</code>
        {facts.map((f) => (
          <span key={f}>{f}</span>
        ))}
      </p>
      {children ? <div className="policy-rule__actions">{children}</div> : null}
    </li>
  );
}

// ---------------- one rule, edited ----------------

type FormOp = 'in' | 'notIn' | 'known' | 'unknown';
interface FormCondition {
  key: number;
  field: MatchField;
  op: FormOp;
  values: Scalar[];
  /** A spelling the form cannot show faithfully; kept exactly as written unless removed. */
  locked?: Condition;
}

function toForm(conditions: Condition[]): FormCondition[] {
  return conditions.map((c, key) => {
    const odd = isBooleanField(c.field) && (c.op === 'notIn' || c.values.length > 1);
    return { key, field: c.field, op: c.op === 'is' ? 'in' : c.op, values: [...c.values], ...(odd ? { locked: c } : {}) };
  });
}
function fromForm(conditions: FormCondition[]): Condition[] {
  return conditions.map((c) => c.locked ?? { field: c.field, op: c.op === 'in' && c.values.length === 1 ? 'is' : c.op, values: c.op === 'known' || c.op === 'unknown' ? [] : c.values });
}

function ValuePicker({ label, values, options, onChange }: { label: string; values: string[]; options?: readonly string[]; onChange: (values: string[]) => void }) {
  const [text, setText] = useState('');
  const add = (raw: string) => {
    const v = raw.trim();
    if (v && !values.includes(v)) onChange([...values, v]);
    setText('');
  };
  const remaining = options?.filter((o) => !values.includes(o)) ?? [];
  return (
    <div className="policy-values">
      {values.length ? (
        <ul className="policy-values__chosen" aria-label={`${label}: chosen values`}>
          {values.map((v) => (
            <li key={v}>
              <span className="acp-chip">
                {valueText(v)}
                <button type="button" className="policy-values__remove" aria-label={`Remove ${valueText(v)}`} onClick={() => onChange(values.filter((x) => x !== v))}>
                  <Icon name="x" size={12} />
                </button>
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      {options ? (
        remaining.length ? (
          <select className="acp-select" aria-label={`${label}: add a value`} value="" onChange={(e) => add(e.target.value)}>
            <option value="">{values.length ? 'Add another…' : 'Choose…'}</option>
            {remaining.map((o) => (
              <option key={o} value={o}>
                {valueText(o)}
              </option>
            ))}
          </select>
        ) : null
      ) : (
        <div className="policy-values__free">
          <input
            className="acp-input"
            aria-label={`${label}: add a value`}
            value={text}
            placeholder={values.length ? 'Add another' : 'Type a value'}
            onChange={(e) => setText(e.target.value)}
            onBlur={() => add(text)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                add(text);
              }
            }}
          />
          <Button type="button" size="small" disabled={!text.trim()} onClick={() => add(text)}>
            Add
          </Button>
        </div>
      )}
    </div>
  );
}

function ConditionEditor({ c, effect, fields, references, onChange, onRemove }: { c: FormCondition; effect: PolicyEffect; fields: MatchField[]; references: References; onChange: (c: FormCondition) => void; onRemove: () => void }) {
  const label = FIELD_TEXT[c.field]?.label ?? c.field;
  const remove = (
    <button type="button" className="acp-btn acp-btn--ghost acp-btn--small policy-cond__remove" aria-label={`Remove the condition on ${label.toLowerCase()}`} onClick={onRemove}>
      <Icon name="x" size={14} />
    </button>
  );
  if (c.locked)
    return (
      <li className="policy-cond policy-cond--locked">
        <p>
          <Sentence segments={conditionSegments(c.locked, effect)} />
          <span className="acp-small acp-muted"> · written in a form this editor keeps as it is</span>
        </p>
        {remove}
      </li>
    );
  const boolean = isBooleanField(c.field);
  const setField = (field: MatchField) => onChange({ ...c, field, op: 'in', values: isBooleanField(field) ? [true] : [] });
  const options = FIXED_OPTIONS[c.field] ?? references[c.field];
  return (
    <li className="policy-cond">
      <select className="acp-select policy-cond__field" aria-label="Condition on" value={c.field} onChange={(e) => setField(e.target.value as MatchField)}>
        {fields.map((f) => (
          <option key={f} value={f}>
            {FIELD_TEXT[f].label}
          </option>
        ))}
      </select>
      {boolean ? (
        <select
          className="acp-select policy-cond__op"
          aria-label={`${label}: is`}
          value={c.op === 'in' ? String(c.values[0] ?? true) : c.op}
          onChange={(e) => {
            const v = e.target.value;
            onChange(v === 'true' || v === 'false' ? { ...c, op: 'in', values: [v === 'true'] } : { ...c, op: v as FormOp, values: [] });
          }}
        >
          <option value="true">Yes</option>
          <option value="false">No</option>
          <option value="known">Is known</option>
          <option value="unknown">Is not known</option>
        </select>
      ) : (
        <select className="acp-select policy-cond__op" aria-label={`${label}: comparison`} value={c.op} onChange={(e) => onChange({ ...c, op: e.target.value as FormOp })}>
          <option value="in">is</option>
          <option value="notIn">is not</option>
          <option value="known">is known</option>
          <option value="unknown">is not known</option>
        </select>
      )}
      {remove}
      {!boolean && (c.op === 'in' || c.op === 'notIn') ? (
        <ValuePicker label={label} values={c.values.map(String)} options={options} onChange={(values) => onChange({ ...c, values })} />
      ) : null}
    </li>
  );
}

function RuleForm({ initial, isNew, takenIds, references, onSave, onCancel }: { initial: PolicyRule; isNew: boolean; takenIds: string[]; references: References; onSave: (rule: PolicyRule) => void; onCancel: () => void }) {
  const uid = useId();
  const [effect, setEffect] = useState<PolicyEffect>(initial.effect);
  const [action, setAction] = useState<PolicyAction>(initial.action);
  const [conditions, setConditions] = useState<FormCondition[]>(() => toForm(conditionsOf(initial.match)));
  const [approverRole, setApproverRole] = useState<BuiltinRole | ''>(initial.approverRole ?? (isNew ? 'approver' : ''));
  const [description, setDescription] = useState(initial.description ?? '');
  const [id, setId] = useState(initial.id);
  const [idTouched, setIdTouched] = useState(!isNew || initial.id !== '');
  const [expires, setExpires] = useState(initial.expiresAt?.slice(0, 10) ?? '');
  const [exceptionReference, setExceptionReference] = useState(initial.exceptionReference ?? '');
  const [problems, setProblems] = useState<string[]>([]);
  const nextKey = useRef(conditions.length);
  // The form opens in place of a row that may be far down the page: bring it into view and move focus to it.
  const box = useRef<HTMLLIElement>(null);
  useEffect(() => {
    box.current?.scrollIntoView({ block: 'nearest' });
    box.current?.focus({ preventScroll: true });
  }, []);

  const fields = fieldsFor(action);
  const match = matchOf(fromForm(conditions));
  const suggested = suggestRuleId({ effect, action, match }, takenIds);
  const ruleId = idTouched ? id : suggested;
  const rule: PolicyRule = {
    id: ruleId,
    ...(description.trim() ? { description: description.trim() } : {}),
    action,
    match,
    effect,
    ...(effect === 'require_approval' && approverRole ? { approverRole } : {}),
    ...(expires ? { expiresAt: initial.expiresAt?.slice(0, 10) === expires ? initial.expiresAt : `${expires}T23:59:59Z` } : {}),
    ...(exceptionReference.trim() ? { exceptionReference: exceptionReference.trim() } : {}),
  };

  const chooseEffect = (next: PolicyEffect) => {
    setEffect(next);
    if (next === 'require_approval' && action !== 'tool.invoke') chooseAction('tool.invoke');
    if (next === 'require_approval' && !approverRole) setApproverRole('approver');
  };
  const chooseAction = (next: PolicyAction) => {
    setAction(next);
    const allowed = new Set(fieldsFor(next));
    setConditions((cs) => cs.filter((c) => allowed.has(c.field)));
  };
  const unused = fields.filter((f) => !conditions.some((c) => c.field === f));
  const addCondition = () => {
    const field = FIRST_CONDITION[action].find((f) => unused.includes(f)) ?? unused[0];
    if (!field) return;
    setConditions((cs) => [...cs, { key: nextKey.current++, field, op: 'in', values: isBooleanField(field) ? [true] : [] }]);
  };
  const save = () => {
    const found = ruleProblems(rule, fromForm(conditions), takenIds);
    setProblems(found);
    if (found.length === 0) onSave(rule);
  };

  return (
    <li className="policy-form" data-testid="policy-rule-form" ref={box} tabIndex={-1} aria-label={isNew ? 'New rule' : `Edit ${initial.id}`}>
      <h4>{isNew ? 'New rule' : `Edit “${initial.id}”`}</h4>
      <div className="policy-form__grid">
        <div className="acp-field">
          <span className="policy-form__label">What happens</span>
          <Segmented<PolicyEffect> label="What happens" options={POLICY_EFFECTS.map((e) => ({ id: e, label: EFFECT_LABEL[e] }))} value={effect} onChange={chooseEffect} />
        </div>
        <Field label="Applies to" htmlFor={`${uid}-action`} hint={effect === 'require_approval' ? 'Approval can be required for using a tool only.' : undefined}>
          <select id={`${uid}-action`} className="acp-select" value={action} disabled={effect === 'require_approval'} onChange={(e) => chooseAction(e.target.value as PolicyAction)}>
            {POLICY_ACTION_ORDER.map((a) => (
              <option key={a} value={a}>
                {ACTION_TITLE[a]}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <div className="acp-field">
        <span className="policy-form__label">When</span>
        {conditions.length === 0 ? <p className="acp-small acp-muted">No conditions: the rule applies every time.</p> : null}
        <ul className="policy-conds">
          {conditions.map((c) => (
            <ConditionEditor
              key={c.key}
              c={c}
              effect={effect}
              fields={fields.filter((f) => f === c.field || unused.includes(f))}
              references={references}
              onChange={(next) => setConditions((cs) => cs.map((x) => (x.key === c.key ? next : x)))}
              onRemove={() => setConditions((cs) => cs.filter((x) => x.key !== c.key))}
            />
          ))}
        </ul>
        <div>
          <Button type="button" size="small" disabled={unused.length === 0} onClick={addCondition}>
            <Icon name="plus" size={14} />
            Add a condition
          </Button>
        </div>
      </div>
      <div className="policy-form__grid">
        {effect === 'require_approval' ? (
          <Field label="Who approves" htmlFor={`${uid}-approver`}>
            <select id={`${uid}-approver`} className="acp-select" value={approverRole} onChange={(e) => setApproverRole(e.target.value as BuiltinRole | '')}>
              {approverRole === '' ? <option value="">Not set</option> : null}
              {BUILTIN_ROLES.map((r) => (
                <option key={r} value={r}>
                  {title(roleText(r))}
                </option>
              ))}
            </select>
          </Field>
        ) : null}
        <Field label="Rule name" htmlFor={`${uid}-id`} hint={isNew ? 'Shown in decisions and the audit trail. It cannot be changed later.' : 'Decisions and the audit trail refer to this name, so it stays as it is.'}>
          <input
            id={`${uid}-id`}
            className="acp-input"
            value={ruleId}
            readOnly={!isNew}
            spellCheck={false}
            autoCapitalize="none"
            onChange={(e) => {
              setIdTouched(true);
              setId(e.target.value);
            }}
          />
        </Field>
      </div>
      <Field label="Note (optional)" htmlFor={`${uid}-note`} hint="Why the rule exists, for the people who read this policy.">
        <input id={`${uid}-note`} className="acp-input" value={description} maxLength={2000} onChange={(e) => setDescription(e.target.value)} />
      </Field>
      <details className="policy-form__more" open={Boolean(initial.expiresAt || initial.exceptionReference)}>
        <summary>Temporary exception</summary>
        <div className="policy-form__grid">
          <Field label="Stops applying after" htmlFor={`${uid}-expires`} hint="End of that day, UTC. Leave empty for a rule with no end date.">
            <input id={`${uid}-expires`} type="date" className="acp-input" value={expires} onChange={(e) => setExpires(e.target.value)} />
          </Field>
          <Field label="Exception reference" htmlFor={`${uid}-exception`} hint="The ticket or decision that granted it.">
            <input id={`${uid}-exception`} className="acp-input" value={exceptionReference} maxLength={200} onChange={(e) => setExceptionReference(e.target.value)} />
          </Field>
        </div>
      </details>
      <p className="policy-form__preview" data-testid="policy-rule-preview">
        <span className="acp-small acp-muted">This rule reads:</span> {ruleSentence(rule)}.
      </p>
      {problems.length ? (
        <Alert tone="danger" role="alert">
          <ul className="policy-form__problems">
            {problems.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        </Alert>
      ) : null}
      <div className="acp-row">
        <Button type="button" variant="primary" onClick={save}>
          {isNew ? 'Add rule' : 'Save rule'}
        </Button>
        <Button type="button" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </li>
  );
}

// ---------------- history ----------------

function History({ docId, revisions }: { docId: string; revisions: ConfigDocumentMeta[] }) {
  const [open, setOpen] = useState<number>();
  const [changes, setChanges] = useState<Record<number, PolicyChanges | 'loading' | 'failed'>>({});
  const show = async (revision: number) => {
    if (open === revision) return setOpen(undefined);
    setOpen(revision);
    if (changes[revision] && changes[revision] !== 'failed') return;
    setChanges((c) => ({ ...c, [revision]: 'loading' }));
    try {
      const [now, before] = await Promise.all([api.data<RevisionDoc>(`/api/v1/config/${docId}/revisions/${revision}`), api.data<RevisionDoc>(`/api/v1/config/${docId}/revisions/${revision - 1}`)]);
      setChanges((c) => ({ ...c, [revision]: comparePolicies(before.data, now.data) }));
    } catch {
      setChanges((c) => ({ ...c, [revision]: 'failed' }));
    }
  };
  const tone = { active: 'ok', draft: 'draft', superseded: 'past' } as const;
  const word = { active: 'In force', draft: 'Draft', superseded: 'Replaced' } as const;
  return (
    <section className="acp-card" aria-label="Revision history">
      <h3>History</h3>
      <ul className="policy-history">
        {revisions.map((r) => {
          const c = changes[r.revision];
          return (
            <li key={r.revision}>
              <div className="policy-history__row">
                <p>
                  <strong>Revision {r.revision}</strong> <span className={`policy-tag policy-tag--${tone[r.status]}`}>{word[r.status]}</span>
                  <span className="acp-small acp-muted">
                    {' '}
                    by {personName(r.author)} · {dateTime(r.createdAt)}
                  </span>
                </p>
                {r.revision > 1 ? (
                  <Button size="small" variant="ghost" aria-expanded={open === r.revision} onClick={() => void show(r.revision)}>
                    {open === r.revision ? 'Hide changes' : 'What changed'}
                  </Button>
                ) : (
                  <span className="acp-small acp-muted">First version</span>
                )}
              </div>
              {open === r.revision ? (
                <div className="policy-history__detail">
                  {c === 'loading' || c === undefined ? <Spinner label="Comparing with the revision before" /> : null}
                  {c === 'failed' ? <p className="acp-small">This revision could not be compared.</p> : null}
                  {c && typeof c === 'object' ? (
                    <>
                      <p className="acp-small acp-muted">Compared with revision {r.revision - 1}:</p>
                      {changeCount(c) ? <ChangeList changes={c} /> : <p className="acp-small">No rule changed (only the notes in the document).</p>}
                    </>
                  ) : null}
                  <p className="acp-small acp-muted">
                    SHA-256 <code>{short(r.hash, 16)}</code>
                  </p>
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

// ---------------- the builder ----------------

interface Working {
  /** The published policy the amendments started from. */
  base: { hash: string; data: PolicySetDocument; body: string };
  rules: PolicyRule[];
}
interface Review {
  /** The draft revision under review. */
  revision: number;
  /** The published policy and the configuration manifest the review was made against. */
  baseHash: string;
  manifestRevision: number;
  author: string;
  mine: boolean;
  data: PolicySetDocument;
  changes: PolicyChanges;
  report: ValidationReport;
}
type Editing = { id: string } | { newFor: PolicyAction };

export function PolicyBuilder({ docId, onActivated, onEditSource }: { docId: string; onActivated: () => void; onEditSource: () => void }) {
  const s = useSession();
  const active = useAsync(() => api.data<ActiveDoc>(`/api/v1/config/${docId}`), [docId]);
  const history = useAsync(() => api.data<ConfigDocumentMeta[]>(`/api/v1/config/${docId}/revisions`), [docId]);
  const [working, setWorking] = useState<Working>();
  const [editing, setEditing] = useState<Editing>();
  const [review, setReview] = useState<Review>();
  const [references, setReferences] = useState<References>();
  const [showYaml, setShowYaml] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const [done, setDone] = useState<string>();
  /** The last draft saved from this screen, so reviewing twice does not store the same text twice. */
  const saved = useRef<{ markdown: string; meta: ConfigDocumentMeta }>(undefined);

  const canWrite = s.can('config.write');
  const canPublish = activationPermitted(s.can, docId);

  // The lists a condition can choose from. Loaded once, when amending starts: they change rarely, and a
  // background refresh must not ask for them again on every tick.
  const wantReferences = Boolean(working) && !references;
  useEffect(() => {
    if (!wantReferences) return;
    let alive = true;
    const ids = async <T,>(path: string, pick: (d: T) => Array<{ id?: string; agentId?: string }> | undefined) => {
      try {
        return (pick(await api.data<T>(path)) ?? []).map((x) => x.id ?? x.agentId ?? '').filter(Boolean).sort();
      } catch {
        return undefined; // not permitted or not there: the field takes typed values instead
      }
    };
    void Promise.all([
      ids<{ data: { models?: Array<{ id: string }> } }>('/api/v1/config/models', (d) => d.data.models),
      ids<{ data: { tools?: Array<{ id: string }> } }>('/api/v1/config/tools', (d) => d.data.tools),
      ids<{ data: { businessUnits?: Array<{ id: string }> } }>('/api/v1/config/organisation', (d) => d.data.businessUnits),
      ids<Array<{ agentId: string }>>('/api/v1/agents?limit=200', (d) => d),
    ]).then(([modelRef, toolId, businessUnitId, agentId]) => {
      if (alive) setReferences({ ...(modelRef ? { modelRef } : {}), ...(toolId ? { toolId } : {}), ...(businessUnitId ? { businessUnitId } : {}), ...(agentId ? { agentId } : {}) });
    });
    return () => {
      alive = false;
    };
  }, [wantReferences]);

  const published = active.data;
  const changes = useMemo(() => (working ? comparePolicies(working.base.data, { ...working.base.data, rules: working.rules }) : undefined), [working]);
  const workingMarkdown = useMemo(() => (working ? policyMarkdown({ ...working.base.data, rules: working.rules }, working.base.body) : undefined), [working]);

  if (active.loading && !published) return <Spinner label="Loading policy" />;
  if (active.error && !published) return <ErrorState error={active.error} onRetry={active.reload} />;
  if (!published) return null;

  const step = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(undefined);
    setDone(undefined);
    try {
      await fn();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  const startAmending = (from?: PolicySetDocument) => {
    setWorking({ base: { hash: published.meta.hash, data: published.data, body: markdownBody(published.markdown) }, rules: (from ?? published.data).rules });
    setReview(undefined);
    setEditing(undefined);
    setDone(undefined);
    setError(undefined);
  };
  const stopAmending = () => {
    setWorking(undefined);
    setEditing(undefined);
    setReview(undefined);
    setConfirmDiscard(false);
    setError(undefined);
  };
  const setRules = (fn: (rules: PolicyRule[]) => PolicyRule[]) => setWorking((w) => (w ? { ...w, rules: fn(w.rules) } : w));

  const reviewMine = () =>
    step(async () => {
      if (!working || !workingMarkdown || !changes) return;
      const meta = saved.current?.markdown === workingMarkdown ? saved.current.meta : (await api.post<{ meta: ConfigDocumentMeta }>(`/api/v1/config/${docId}/revisions`, { markdown: workingMarkdown })).data.meta;
      saved.current = { markdown: workingMarkdown, meta };
      const report = (await api.post<ValidationReport>(`/api/v1/config/${docId}/validate`, { revision: meta.revision })).data;
      setReview({ revision: meta.revision, baseHash: published.meta.hash, manifestRevision: published.manifestRevision, author: meta.author, mine: true, data: { ...working.base.data, rules: working.rules }, changes, report });
      setEditing(undefined);
      history.reload();
    });
  const reviewDraft = (revision: number) =>
    step(async () => {
      const draft = await api.data<RevisionDoc>(`/api/v1/config/${docId}/revisions/${revision}`);
      const report = (await api.post<ValidationReport>(`/api/v1/config/${docId}/validate`, { revision })).data;
      setReview({ revision, baseHash: published.meta.hash, manifestRevision: published.manifestRevision, author: draft.meta.author, mine: false, data: draft.data, changes: comparePolicies(published.data, draft.data), report });
    });
  const publish = () =>
    step(async () => {
      if (!review) return;
      try {
        await api.post(`/api/v1/config/${docId}/activate`, { revision: review.revision, expectedManifestRevision: review.manifestRevision, reason: changeReason(review.changes) || undefined });
      } catch (e) {
        if (e instanceof ApiError && e.status === 409) {
          active.reload();
          setReview(undefined);
          throw new Error(`The configuration changed while you were reviewing, so nothing was published. Your changes are kept as draft revision ${review.revision}: review them again against the current configuration.`, { cause: e });
        }
        if (e instanceof ApiError && e.code === 'self_approval_forbidden') throw new Error(`This installation needs someone other than the author to publish a policy. Your changes are saved as draft revision ${review.revision} for them to review.`, { cause: e });
        throw e;
      }
      setDone(`Published. Revision ${review.revision} is now in force.`);
      stopAmending();
      saved.current = undefined;
      active.reload();
      history.reload();
      onActivated();
    });

  const baseMoved = Boolean(working) && working!.base.hash !== published.meta.hash;
  const revisions = history.data ?? [];
  const waiting = revisions.find((r) => r.status === 'draft');
  const shown: PolicySetDocument = working ? { ...working.base.data, rules: working.rules } : published.data;
  const baseRules = new Map((working?.base.data.rules ?? []).map((r) => [r.id, r]));
  const currentIds = new Set(shown.rules.map((r) => r.id));
  const removed = working ? working.base.data.rules.filter((r) => !currentIds.has(r.id)) : [];
  const stateOf = (rule: PolicyRule): RowState => {
    if (!working) return 'same';
    const before = baseRules.get(rule.id);
    return !before ? 'added' : ruleDifferences(before, rule).length ? 'changed' : 'same';
  };
  /** Rules in the order of the published document, new ones after them: restoring a rule leaves the document as it was. */
  const inBaseOrder = (rules: PolicyRule[]) => {
    const at = new Map((working?.base.data.rules ?? []).map((r, i) => [r.id, i]));
    return [...rules].sort((a, b) => (at.get(a.id) ?? Number.MAX_SAFE_INTEGER) - (at.get(b.id) ?? Number.MAX_SAFE_INTEGER));
  };
  const count = changes ? changeCount(changes) : 0;
  const name = title(published.data.id);
  const uploadIssues = issuesOf(error);
  const enterprise = (published.data.scope?.level ?? 'enterprise') === 'enterprise';

  // -------- review --------
  if (review) {
    const blocking = review.report.issues.filter((i) => i.severity !== 'warning');
    const stale = review.baseHash !== published.meta.hash;
    const nothing = changeCount(review.changes) === 0;
    return (
      <div className="acp-stack">
        <section className="acp-card policy-review" aria-label="Review changes" data-testid="policy-review">
          <p className="policy-kicker">Review changes</p>
          <h2>{name}</h2>
          <p className="acp-muted">
            Draft revision {review.revision}
            {review.mine ? '' : ` by ${personName(review.author)}`}. Nothing changes for your agents until it is published.
          </p>
          {stale ? (
            <Alert tone="warn" role="alert">
              This policy was republished (now revision {published.meta.revision}) after this review was made. Close the review and start again from the published policy.
            </Alert>
          ) : null}
          <h3>What will change</h3>
          {nothing && !review.mine ? <p className="acp-muted">No rule changes: only the notes in the document differ.</p> : <ChangeList changes={review.changes} />}
          <h3>Checks</h3>
          {review.report.valid ? (
            <Alert tone="ok">The draft is valid: every rule uses known values, and everything it names exists.</Alert>
          ) : (
            <Alert tone="danger" role="alert">
              The draft cannot be published until {blocking.length === 1 ? 'this is' : 'these are'} fixed.
            </Alert>
          )}
          <Issues issues={review.report.issues} rules={review.data.rules} />
          <ul className="acp-small policy-review__impact">
            <li>
              Applies to: {scopeText(review.data.scope).toLowerCase()} ({review.report.impact.affectedAgents.length} registered agent{review.report.impact.affectedAgents.length === 1 ? '' : 's'} today).
            </li>
            <li>Takes effect on the next decision after publishing. Decisions already made do not change.</li>
          </ul>
          {error ? <Problem error={error} /> : null}
          <div className="acp-row">
            {review.report.valid && canPublish ? (
              <Button variant="primary" disabled={busy || stale || (nothing && review.mine)} onClick={() => void publish()} data-testid="publish-policy">
                Publish as revision {review.revision}
              </Button>
            ) : null}
            {canWrite ? (
              <Button disabled={busy} onClick={() => (working ? setReview(undefined) : startAmending(review.data))}>
                {working ? 'Keep amending' : 'Amend this draft'}
              </Button>
            ) : null}
            {working ? null : (
              <Button disabled={busy} onClick={() => setReview(undefined)}>
                Close
              </Button>
            )}
          </div>
          {review.report.valid && !canPublish ? (
            <p className="acp-small" data-testid="policy-saved-draft">
              Saved as draft revision {review.revision}. Publishing a policy needs someone authorised to do so; they can review this draft from this page.
            </p>
          ) : null}
        </section>
        <YamlPanel docId={docId} label={`Draft revision ${review.revision}`} markdown={review.mine && workingMarkdown ? workingMarkdown : undefined} load={review.mine ? undefined : () => api.data<RevisionDoc>(`/api/v1/config/${docId}/revisions/${review.revision}`).then((d) => d.markdown)} />
      </div>
    );
  }

  // -------- read, or amend --------
  const groups = POLICY_ACTION_ORDER.map((action) => ({
    action,
    rules: [...shown.rules.filter((r) => r.action === action), ...removed.filter((r) => r.action === action)].sort((a, b) => EFFECT_ORDER.indexOf(a.effect) - EFFECT_ORDER.indexOf(b.effect)),
  })).filter((g) => working || g.rules.length);
  const takenIds = (except?: string) => [...shown.rules.map((r) => r.id), ...removed.map((r) => r.id)].filter((id) => id !== except);

  return (
    <div className="acp-stack">
      {done ? (
        <Alert tone="ok" role="status">
          {done}
        </Alert>
      ) : null}
      <section className={`acp-card policy-head${working ? ' policy-head--amending' : ''}`} aria-label="Policy">
        <p className="policy-kicker">{working ? 'Amending policy' : 'Policy'}</p>
        <h2>{name}</h2>
        {published.data.description ? <p>{published.data.description}</p> : null}
        <dl className="policy-facts">
          <div>
            <dt>Applies to</dt>
            <dd>{scopeText(published.data.scope)}</dd>
          </div>
          <div>
            <dt>In force</dt>
            <dd>
              Revision {published.meta.revision}, published {dateTime(published.meta.createdAt)} by {personName(published.meta.author)}
            </dd>
          </div>
        </dl>
        {working ? (
          <>
            <p className="acp-small acp-muted">Edit, remove or add rules below, then review. Reviewing saves your changes as a draft; nothing changes for your agents until the draft is published.</p>
            <div className="acp-row">
              <Button aria-expanded={showYaml} onClick={() => setShowYaml((v) => !v)}>
                {showYaml ? 'Hide policy YAML' : 'Show policy YAML'}
              </Button>
            </div>
          </>
        ) : (
          <div className="acp-row">
            {canWrite ? (
              <Button variant="primary" disabled={busy} onClick={() => startAmending()} data-testid="amend-policy">
                <Icon name="edit" size={16} />
                Amend policy
              </Button>
            ) : null}
            <Button aria-expanded={showYaml} onClick={() => setShowYaml((v) => !v)} data-testid="show-policy-yaml">
              {showYaml ? 'Hide policy YAML' : 'Show policy YAML'}
            </Button>
          </div>
        )}
        {!working && !canWrite ? <p className="acp-small acp-muted">Read-only: your role cannot amend policy.</p> : null}
      </section>

      {baseMoved ? (
        <Alert tone="warn" role="alert">
          <p>This policy was republished (now revision {published.meta.revision}) after you started amending it, so your changes are based on an older version.</p>
          <p>
            <Button size="small" onClick={() => startAmending()}>
              Start again from the published policy
            </Button>
          </p>
        </Alert>
      ) : null}
      {!working && waiting ? (
        <Alert tone="info">
          <p>
            Draft revision {waiting.revision} by {personName(waiting.author)} ({dateTime(waiting.createdAt)}) has not been published.
          </p>
          <p>
            <Button size="small" disabled={busy} onClick={() => void reviewDraft(waiting.revision)} data-testid="review-draft">
              Review draft
            </Button>
          </p>
        </Alert>
      ) : null}
      {error ? (
        <div className="acp-stack">
          <Problem error={error} />
          <Issues issues={uploadIssues} rules={shown.rules} />
          {uploadIssues.length ? <p className="acp-small">Nothing was saved or published.</p> : null}
        </div>
      ) : null}
      {showYaml ? (
        <YamlPanel startOpen docId={docId} label={working ? 'Your amended policy (not saved yet)' : `Revision ${published.meta.revision}, in force`} markdown={working ? workingMarkdown : published.markdown} onEditSource={!working && canWrite ? onEditSource : undefined} />
      ) : null}

      <section className="acp-card policy-rules" aria-label="Rules">
        <p className="policy-rules__order">
          When more than one rule applies, <strong>Deny</strong> wins over <strong>Needs approval</strong>, which wins over <strong>Allow</strong>.{' '}
          {enterprise ? 'Anything no rule allows is denied.' : 'This policy can add restrictions for its scope; it cannot allow what the enterprise policy denies.'}
        </p>
        {groups.map((g) => {
          const adding = editing && 'newFor' in editing && editing.newFor === g.action;
          return (
            <div key={g.action} className="policy-group">
              <h3>{ACTION_TITLE[g.action]}</h3>
              {g.rules.length === 0 && !adding ? <p className="acp-small acp-muted">No rules: {enterprise ? 'always denied.' : 'this policy adds nothing here.'}</p> : null}
              <ul className="policy-list">
                {g.rules.map((rule) => {
                  const gone = removed.includes(rule);
                  if (editing && 'id' in editing && editing.id === rule.id && !gone)
                    return (
                      <RuleForm
                        key={rule.id}
                        initial={rule}
                        isNew={!baseRules.has(rule.id)}
                        takenIds={takenIds(rule.id)}
                        references={references ?? {}}
                        onCancel={() => setEditing(undefined)}
                        onSave={(next) => {
                          setRules((rules) => rules.map((r) => (r.id === rule.id ? next : r)));
                          setEditing(undefined);
                        }}
                      />
                    );
                  const state = gone ? 'removed' : stateOf(rule);
                  return (
                    <RuleRow key={rule.id} rule={rule} state={state}>
                      {working && !editing ? (
                        gone ? (
                          <Button size="small" onClick={() => setRules((rules) => inBaseOrder([...rules, rule]))}>
                            Restore
                          </Button>
                        ) : (
                          <>
                            <Button size="small" onClick={() => setEditing({ id: rule.id })} aria-label={`Edit ${rule.id}`}>
                              <Icon name="edit" size={14} />
                              Edit
                            </Button>
                            <Button size="small" onClick={() => setRules((rules) => rules.filter((r) => r.id !== rule.id))} aria-label={`Remove ${rule.id}`}>
                              Remove
                            </Button>
                            {state === 'changed' ? (
                              <Button size="small" variant="ghost" onClick={() => setRules((rules) => rules.map((r) => (r.id === rule.id ? baseRules.get(rule.id)! : r)))} aria-label={`Undo the changes to ${rule.id}`}>
                                Undo
                              </Button>
                            ) : null}
                          </>
                        )
                      ) : null}
                    </RuleRow>
                  );
                })}
                {adding ? (
                  <RuleForm
                    initial={{ id: '', action: g.action, match: {}, effect: 'deny' }}
                    isNew
                    takenIds={takenIds()}
                    references={references ?? {}}
                    onCancel={() => setEditing(undefined)}
                    onSave={(next) => {
                      setRules((rules) => [...rules, next]);
                      setEditing(undefined);
                    }}
                  />
                ) : null}
              </ul>
              {working && !editing ? (
                <Button size="small" onClick={() => setEditing({ newFor: g.action })} data-testid={`add-rule-${g.action}`}>
                  <Icon name="plus" size={14} />
                  Add a rule
                </Button>
              ) : null}
            </div>
          );
        })}
      </section>

      {working ? (
        <div className="policy-bar" role="region" aria-label="Your changes">
          <p data-testid="policy-change-count" role="status">
            {editing ? 'Finish the rule you are editing.' : count === 0 ? 'No changes yet.' : `${count} change${count === 1 ? '' : 's'} not yet saved.`}
          </p>
          <div className="acp-row">
            <Button disabled={busy} onClick={() => (count ? setConfirmDiscard(true) : stopAmending())}>
              {count ? 'Discard' : 'Stop amending'}
            </Button>
            <Button variant="primary" disabled={busy || count === 0 || baseMoved || Boolean(editing)} onClick={() => void reviewMine()} data-testid="review-policy">
              Review changes
            </Button>
          </div>
        </div>
      ) : history.data ? (
        <History docId={docId} revisions={revisions} />
      ) : null}

      <Dialog
        open={confirmDiscard}
        title="Discard your changes?"
        onClose={() => setConfirmDiscard(false)}
        actions={
          <>
            <Button variant="danger" onClick={stopAmending}>
              Discard {count} change{count === 1 ? '' : 's'}
            </Button>
            <Button onClick={() => setConfirmDiscard(false)}>Keep amending</Button>
          </>
        }
      >
        <p>The published policy stays as it is. Changes you have not reviewed are lost.</p>
      </Dialog>
    </div>
  );
}

/** The Markdown document behind the rows, shown only when asked for. */
function YamlPanel({ docId, label, markdown, load, onEditSource, startOpen = false }: { docId: string; label: string; markdown?: string; load?: () => Promise<string>; onEditSource?: () => void; startOpen?: boolean }) {
  const [open, setOpen] = useState(startOpen);
  const [loaded, setLoaded] = useState<string>();
  const [failed, setFailed] = useState(false);
  const text = markdown ?? loaded;
  const reveal = async () => {
    setOpen(true);
    if (text !== undefined || !load) return;
    try {
      setLoaded(await load());
    } catch {
      setFailed(true);
    }
  };
  if (!open)
    return (
      <div>
        <Button variant="ghost" onClick={() => void reveal()}>
          Show policy YAML
        </Button>
      </div>
    );
  return (
    <section className="acp-card policy-yaml" aria-label="Policy YAML" data-testid="policy-yaml">
      <div className="policy-yaml__head">
        <div>
          <h3>Policy YAML</h3>
          <p className="acp-small acp-muted">{label}. The rules above are this document, read out in words.</p>
        </div>
        <div className="acp-row">
          <Button size="small" disabled={text === undefined} onClick={() => text !== undefined && saveText(`${docId}.md`, text)}>
            <Icon name="download" size={14} />
            Download
          </Button>
          {onEditSource ? (
            <Button size="small" variant="ghost" onClick={onEditSource} data-testid="edit-policy-source">
              Edit the source
            </Button>
          ) : null}
        </div>
      </div>
      {failed ? <p className="acp-small">The document could not be loaded.</p> : text === undefined ? <Spinner label="Loading document" /> : <pre tabIndex={0}>{text}</pre>}
    </section>
  );
}
