// SPDX-License-Identifier: Apache-2.0
// Adding and editing an agent through a form. The Agent Card stays the record: the form writes its Markdown
// and the server parses and validates it, exactly as it does for a card someone pastes.
import { useEffect, useId, useState, type ReactNode } from 'react';
import { BENEFIT_TYPES, RISK_LEVELS, type AgentDetail, type AgentSummary } from '@acp/contracts';
import { Alert, Button, Dialog, ErrorState, Field, Icon } from '@acp/ui';
import { api, issuesOf } from '../api';
import { BENEFIT_TEXT, blankCard, cardBody, cardMarkdown, cardNotes, cardProblems, markdownBody, suggestAgentId, tidyCard, type AgentCardData } from '../agentText';
import { IssueList } from '../components/IssueList';
import { title } from '../format';
import { useSession } from '../session';

/** A starting point for people who would rather paste or type an Agent Card. */
export const AGENT_CARD_TEMPLATE = `---
kind: AgentCard
schemaVersion: 1
id: my-agent
name: My Agent
businessUnitId: operations
businessOwnerUserId: owner
technicalOwnerUserId: techowner
risk: low
purpose: Describe what this agent does.
modelRefs: [demo-model]
budgetRef: standard-agent
---
# My Agent

## Purpose
Describe what this agent does.

## Limitations
List what it must not do.
`;

/** What the form can offer to choose from. A list is `undefined` when the viewer may not read it: the field then takes typed values. */
interface References {
  takenIds: string[];
  units?: Array<{ id: string; name?: string }>;
  models?: string[];
  budgets?: string[];
  /** Values already used by agents the viewer can see: suggestions, never a restriction. */
  hints: { units: string[]; owners: string[]; models: string[] };
}
const NO_REFERENCES: References = { takenIds: [], hints: { units: [], owners: [], models: [] } };

const sorted = (xs: Iterable<string | undefined>): string[] => [...new Set([...xs].filter((x): x is string => Boolean(x)))].sort();

async function loadReferences(canReadConfig: boolean): Promise<References> {
  const quiet = async <T,>(path: string): Promise<T | undefined> => {
    try {
      return await api.data<T>(path);
    } catch {
      return undefined; // not permitted or not there: the field takes typed values instead
    }
  };
  const agents = (await quiet<AgentSummary[]>('/api/v1/agents?limit=200')) ?? [];
  const refs: References = {
    takenIds: agents.map((a) => a.agentId),
    hints: {
      units: sorted(agents.map((a) => a.businessUnitId)),
      owners: sorted(agents.flatMap((a) => [a.businessOwnerUserId, a.technicalOwnerUserId])),
      models: sorted(agents.flatMap((a) => a.modelRefs)),
    },
  };
  if (!canReadConfig) return refs;
  const [organisation, models, budgets] = await Promise.all([
    quiet<{ data: { businessUnits?: Array<{ id: string; name?: string }> } }>('/api/v1/config/organisation'),
    quiet<{ data: { models?: Array<{ id: string }> } }>('/api/v1/config/models'),
    quiet<{ data: { budgets?: Array<{ id: string }> } }>('/api/v1/config/budgets'),
  ]);
  return {
    ...refs,
    units: organisation?.data.businessUnits,
    models: models?.data.models ? sorted(models.data.models.map((m) => m.id)) : undefined,
    budgets: budgets?.data.budgets ? sorted(budgets.data.budgets.map((b) => b.id)) : undefined,
  };
}

/** Chosen values as removable chips, with a list to pick from when one is known and a text box otherwise. */
function PickList({ label, values, options, hints, placeholder, onChange }: { label: string; values: string[]; options?: readonly string[]; hints?: readonly string[]; placeholder: string; onChange: (values: string[]) => void }) {
  const [text, setText] = useState('');
  const listId = useId();
  const add = (raw: string) => {
    const v = raw.trim();
    if (v && !values.includes(v)) onChange([...values, v]);
    setText('');
  };
  const remaining = options?.filter((o) => !values.includes(o)) ?? [];
  return (
    <div className="pick-list">
      {values.length ? (
        <ul className="pick-list__chosen" aria-label={`${label}: chosen`}>
          {values.map((v) => (
            <li key={v}>
              <span className="acp-chip">
                {v}
                <button type="button" className="pick-list__remove" aria-label={`Remove ${v}`} onClick={() => onChange(values.filter((x) => x !== v))}>
                  <Icon name="x" size={12} />
                </button>
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      {options ? (
        remaining.length ? (
          <select className="acp-select" aria-label={`${label}: add`} value="" onChange={(e) => add(e.target.value)}>
            <option value="">{values.length ? 'Add another…' : placeholder}</option>
            {remaining.map((o) => (
              <option key={o} value={o}>
                {o}
              </option>
            ))}
          </select>
        ) : null
      ) : (
        <div className="pick-list__free">
          <input
            className="acp-input"
            aria-label={`${label}: add`}
            value={text}
            list={hints?.length ? listId : undefined}
            placeholder={values.length ? 'Add another' : placeholder}
            onChange={(e) => setText(e.target.value)}
            onBlur={() => add(text)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                add(text);
              }
            }}
          />
          {hints?.length ? (
            <datalist id={listId}>
              {hints.filter((h) => !values.includes(h)).map((h) => (
                <option key={h} value={h} />
              ))}
            </datalist>
          ) : null}
          <Button type="button" size="small" disabled={!text.trim()} onClick={() => add(text)}>
            Add
          </Button>
        </div>
      )}
    </div>
  );
}

/** One value from a known list, or typed when the list cannot be read. An empty choice leaves the value out. */
function Choice({ id, value, options, hints, none, onChange }: { id: string; value: string | undefined; options?: Array<{ id: string; label?: string }>; hints?: readonly string[]; none: string; onChange: (v: string | undefined) => void }) {
  if (options) {
    const known = options.some((o) => o.id === value);
    return (
      <select id={id} className="acp-select" value={value ?? ''} onChange={(e) => onChange(e.target.value || undefined)}>
        <option value="">{none}</option>
        {value && !known ? <option value={value}>{value}</option> : null}
        {options.map((o) => (
          <option key={o.id} value={o.id}>
            {o.label ?? o.id}
          </option>
        ))}
      </select>
    );
  }
  return (
    <>
      <input id={id} className="acp-input" value={value ?? ''} list={hints?.length ? `${id}-hints` : undefined} onChange={(e) => onChange(e.target.value.trim() || undefined)} />
      {hints?.length ? (
        <datalist id={`${id}-hints`}>
          {hints.map((h) => (
            <option key={h} value={h} />
          ))}
        </datalist>
      ) : null}
    </>
  );
}

function Section({ heading, children }: { heading: string; children: ReactNode }) {
  return (
    <section className="agent-form__section">
      <h3>{heading}</h3>
      {children}
    </section>
  );
}

/**
 * The add and edit form. With `agent` it edits that agent's card (a new card revision); without, it registers
 * a new draft entry. Either way saving only changes the register: nothing is connected, started or stopped.
 */
export function AgentFormDialog({ agent, onClose, onSaved }: { agent?: AgentDetail; onClose: () => void; onSaved: (saved: AgentDetail) => void }) {
  const s = useSession();
  const uid = useId();
  const isNew = !agent;
  const [card, setCard] = useState<AgentCardData>(() => (agent ? { ...agent.card, modelRefs: [...agent.card.modelRefs], ...(agent.card.tags ? { tags: [...agent.card.tags] } : {}) } : blankCard()));
  const [notes, setNotes] = useState(() => (agent ? cardNotes(markdownBody(agent.cardMarkdown)) : ''));
  const [idTouched, setIdTouched] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [mode, setMode] = useState<'form' | 'markdown'>('form');
  const [markdown, setMarkdown] = useState('');
  const [problems, setProblems] = useState<string[]>([]);
  const [error, setError] = useState<unknown>();
  const [busy, setBusy] = useState(false);
  const [refs, setRefs] = useState<References>(NO_REFERENCES);
  const canReadConfig = s.can('config.read');

  // The lists to choose from are read once: they change rarely, and a background refresh must not re-ask.
  useEffect(() => {
    let alive = true;
    void loadReferences(canReadConfig).then((r) => {
      if (alive) setRefs(r);
    });
    return () => {
      alive = false;
    };
  }, [canReadConfig]);

  const set = (patch: Partial<AgentCardData>) => {
    setDirty(true);
    setCard((c) => ({ ...c, ...patch }));
  };
  const setName = (name: string) => set(isNew && !idTouched ? { name, id: suggestAgentId(name, refs.takenIds) } : { name });
  const written = () => {
    const tidy = tidyCard(card);
    return cardMarkdown(tidy, cardBody(tidy, notes));
  };

  const toMarkdown = () => {
    setMarkdown(dirty ? written() : (agent?.cardMarkdown ?? AGENT_CARD_TEMPLATE));
    setProblems([]);
    setError(undefined);
    setMode('markdown');
  };

  const submit = async () => {
    let document = markdown;
    if (mode === 'form') {
      const found = cardProblems(tidyCard(card), isNew ? refs.takenIds : []);
      setProblems(found);
      if (found.length) return;
      document = written();
    }
    setBusy(true);
    setError(undefined);
    try {
      const saved = agent ? await api.patch<AgentDetail>(`/api/v1/agents/${agent.agentId}`, { markdown: document, expectedRevision: agent.revision }) : await api.post<AgentDetail>('/api/v1/agents', { markdown: document });
      onSaved(saved.data);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  const f = (name: string) => `${uid}-${name}`;
  const saveLabel = isNew ? (mode === 'markdown' ? 'Register draft agent' : 'Save draft agent') : 'Save changes';
  return (
    <Dialog
      open
      wide
      title={isNew ? (mode === 'markdown' ? 'Register agent from Agent Card' : 'Add an agent') : mode === 'markdown' ? 'Edit Agent Card' : `Edit ${agent.name}`}
      onClose={onClose}
      actions={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" onClick={submit} disabled={busy} data-testid="save-agent">
            {busy ? 'Saving…' : saveLabel}
          </Button>
        </>
      }
    >
      <div className="agent-form" data-testid="agent-form">
        <p className="acp-muted acp-small agent-form__lead">
          {isNew
            ? 'Saved as a draft entry in the register. Agent Control Plane keeps the record of this AI tool: it does not run it and is not connected to it.'
            : 'Saving creates a new revision of the card. It changes the record only, not the tool itself.'}
        </p>
        {mode === 'markdown' ? (
          <>
            <Field label={isNew ? 'Agent Card (Markdown with YAML front matter)' : 'Agent Card Markdown'} htmlFor={f('markdown')}>
              <textarea id={f('markdown')} className="acp-textarea" value={markdown} onChange={(e) => setMarkdown(e.target.value)} spellCheck={false} />
            </Field>
            <p className="acp-small acp-muted">
              <button type="button" className="agent-form__switch" onClick={() => setMode('form')} data-testid="agent-form-mode">
                Back to the form
              </button>{' '}
              Text changed here is not carried back into the form.
            </p>
          </>
        ) : (
          <>
            <Section heading="About the agent">
              <div className="agent-form__grid">
                <Field label="Name" htmlFor={f('name')}>
                  <input id={f('name')} className="acp-input" value={card.name} maxLength={200} onChange={(e) => setName(e.target.value)} />
                </Field>
                <Field label="Agent ID" htmlFor={f('id')} hint={isNew ? 'Used in links and exports. It cannot be changed later.' : 'An agent’s ID cannot be changed.'}>
                  <input
                    id={f('id')}
                    className="acp-input"
                    value={card.id}
                    disabled={!isNew}
                    spellCheck={false}
                    autoCapitalize="none"
                    onChange={(e) => {
                      setIdTouched(true);
                      set({ id: e.target.value.trim().toLowerCase() });
                    }}
                  />
                </Field>
                <Field label="Business unit" htmlFor={f('unit')}>
                  <Choice id={f('unit')} value={card.businessUnitId || undefined} options={refs.units?.map((u) => ({ id: u.id, label: u.name ?? title(u.id) }))} hints={refs.hints.units} none="Choose…" onChange={(v) => set({ businessUnitId: v ?? '' })} />
                </Field>
                <Field label="Risk" htmlFor={f('risk')}>
                  <select id={f('risk')} className="acp-select" value={card.risk} onChange={(e) => set({ risk: e.target.value as AgentCardData['risk'] })}>
                    {RISK_LEVELS.map((r) => (
                      <option key={r} value={r}>
                        {title(r)}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label="Business owner" htmlFor={f('bowner')} hint="A user ID from your directory. Accountable for what the agent is for. Needed before it can be activated.">
                  <Choice id={f('bowner')} value={card.businessOwnerUserId} hints={refs.hints.owners} none="" onChange={(v) => set({ businessOwnerUserId: v })} />
                </Field>
                <Field label="Technical owner" htmlFor={f('towner')} hint="A user ID from your directory. Accountable for how it runs.">
                  <Choice id={f('towner')} value={card.technicalOwnerUserId} hints={refs.hints.owners} none="" onChange={(v) => set({ technicalOwnerUserId: v })} />
                </Field>
              </div>
              <Field label="Purpose" htmlFor={f('purpose')} hint="One or two sentences: what it does and for whom.">
                <textarea id={f('purpose')} className="acp-textarea agent-form__text" value={card.purpose} maxLength={2000} onChange={(e) => set({ purpose: e.target.value })} />
              </Field>
            </Section>

            <Section heading="Which AI it uses">
              <div className="acp-field">
                <span className="agent-form__label">Models</span>
                <PickList label="Models" values={card.modelRefs} options={refs.models} hints={refs.hints.models} placeholder={refs.models ? 'Choose a model…' : 'Model ID'} onChange={(modelRefs) => set({ modelRefs })} />
                <span className="acp-hint">From your organisation’s model list. Recorded as declared by you: Agent Control Plane does not check which model the tool really calls.</span>
              </div>
            </Section>

            <details className="agent-form__more">
              <summary>More details</summary>
              <div className="agent-form__grid">
                <Field label="Budget" htmlFor={f('budget')} hint="A monthly limit that recorded spend is compared with. Without one, the default budget applies.">
                  <Choice id={f('budget')} value={card.budgetRef} options={refs.budgets?.map((b) => ({ id: b }))} none="Default budget" onChange={(v) => set({ budgetRef: v })} />
                </Field>
                <Field label="How its benefit is measured" htmlFor={f('benefit')}>
                  <select id={f('benefit')} className="acp-select" value={card.benefitMethod ?? ''} onChange={(e) => set({ benefitMethod: (e.target.value || undefined) as AgentCardData['benefitMethod'] })}>
                    <option value="">Not set</option>
                    {BENEFIT_TYPES.map((b) => (
                      <option key={b} value={b}>
                        {BENEFIT_TEXT[b]}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label="Success metric" htmlFor={f('metric')} hint="A short name for what counts as success, such as invoices_matched.">
                  <input id={f('metric')} className="acp-input" value={card.successMetric ?? ''} spellCheck={false} onChange={(e) => set({ successMetric: e.target.value.trim() || undefined })} />
                </Field>
                <div className="acp-field">
                  <span className="agent-form__label">Tags</span>
                  <PickList label="Tags" values={card.tags ?? []} placeholder="Tag" onChange={(tags) => set({ tags })} />
                </div>
              </div>
              <Field label="Limits and notes" htmlFor={f('notes')} hint="Shown on the agent’s page. Markdown; start a section with “## Limitations”.">
                <textarea
                  id={f('notes')}
                  className="acp-textarea agent-form__text"
                  value={notes}
                  onChange={(e) => {
                    setDirty(true);
                    setNotes(e.target.value);
                  }}
                />
              </Field>
            </details>

            <p className="acp-small acp-muted">
              <button type="button" className="agent-form__switch" onClick={toMarkdown} data-testid="agent-form-mode">
                {isNew ? 'Paste or type an Agent Card instead' : 'Edit the Agent Card as Markdown'}
              </button>
            </p>
          </>
        )}
        {problems.length ? (
          <Alert tone="danger" role="alert">
            <ul className="agent-form__problems" data-testid="agent-form-problems">
              {problems.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          </Alert>
        ) : null}
        {error ? (
          <div className="acp-stack">
            <ErrorState error={error} />
            <IssueList issues={issuesOf(error)} />
          </div>
        ) : null}
      </div>
    </Dialog>
  );
}
