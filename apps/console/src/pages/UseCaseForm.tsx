// SPDX-License-Identifier: Apache-2.0
// Add or change a use case: a guided form in plain words. What is typed here is what ACP holds;
// nothing is checked against the tool itself.
import { useEffect, useId, useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { AWS_AGENT_KEY_REGEX, AWS_AGENT_KIND_LABELS, BENEFIT_TYPES, DATA_CATEGORIES, RISK_LEVELS, USE_CASE_TYPES, USE_CASE_TYPE_LABELS, type AwsAgentView, type AwsAgentsView, type DataCategory, type RiskLevel, type UseCaseDetail, type UseCaseType } from '@acp/contracts';
import { Alert, Button, Field, Icon, Spinner, useAsync } from '@acp/ui';
import { api, issuesOf } from '../api';
import { FIELD_LABEL, checkForm, createBody, emptyForm, fieldForPath, formFromDetail, updateBody, type CardField, type CardForm } from '../cardForm';
import { useAllUseCases, useBusinessUnits } from '../components/lookups';
import { LoadProblem, Problem } from '../errors';
import { sentence } from '../format';
import { useSession } from '../session';
import { TRIAGE_QUESTIONS, answered, lowerThan, suggestRisk, withInformation, type TriageAnswers, type TriageQuestionId } from '../triage';
import { BENEFIT_LABEL, DATA_HELP, DATA_LABEL, RISK_HELP, RISK_LABEL } from '../words';

const TYPE_HELP: Record<UseCaseType, string> = {
  assistant: 'An assistant the organisation pays for, such as Microsoft 365 Copilot, ChatGPT Enterprise or Gemini.',
  embedded_feature: 'AI inside a system you already use, such as summaries in a customer-record, HR or finance system.',
  agent: 'Software that takes steps by itself without a person approving each one.',
  custom_solution: 'Something your own team or a supplier built for you.',
  public_tool: 'A free or personal AI tool that staff use on the web, not provided by the organisation.',
};

function Choice({ name, value, checked, onChange, title, help, testId }: { name: string; value: string; checked: boolean; onChange: () => void; title: string; help?: string; testId?: string }) {
  return (
    <label className={`choice${checked ? ' choice--on' : ''}`}>
      <input type="radio" name={name} value={value} checked={checked} onChange={onChange} data-testid={testId} />
      <span>
        <strong>{title}</strong>
        {help ? <span className="acp-muted acp-small">{help}</span> : null}
      </span>
    </label>
  );
}

function Section({ title, lead, children }: { title: string; lead?: string; children: ReactNode }) {
  const id = useId();
  return (
    <section className="use-case-form__section" aria-labelledby={id}>
      <h2 id={id}>{title}</h2>
      {lead ? <p className="acp-muted use-case-form__lead">{lead}</p> : null}
      {children}
    </section>
  );
}

/**
 * Five yes-or-no questions that set the risk level. Each answer moves the level below to the one the answers so
 * far point to. The person can still pick a different level, and theirs stands until they change an answer. The
 * answers are not kept.
 */
function RiskTriage({ dataCategories, chosen, onUse, startOpen }: { dataCategories: readonly DataCategory[]; chosen: RiskLevel; onUse: (level: RiskLevel) => void; startOpen: boolean }) {
  const [open, setOpen] = useState(startOpen);
  const [typed, setTyped] = useState<TriageAnswers>({});
  const answers = withInformation(typed, dataCategories);
  const suggestion = suggestRisk(answers);
  const count = answered(answers);
  const answer = (id: TriageQuestionId, value: boolean) => {
    const next = { ...typed, [id]: value };
    setTyped(next);
    // Only an answer moves the level: opening the form, or ticking a kind of information, never changes a level
    // somebody chose.
    const level = suggestRisk(withInformation(next, dataCategories))?.level;
    if (level) onUse(level);
  };
  return (
    <details className="triage" open={open} onToggle={(e) => setOpen(e.currentTarget.open)} data-testid="risk-triage">
      <summary>Not sure? Answer five questions to set the level</summary>
      <p className="acp-hint">Answer yes or no. Each answer sets the level below. You can still pick a different level yourself. Only the level is kept, not your answers.</p>
      <ol className="triage__list">
        {TRIAGE_QUESTIONS.map((q, i) => (
          <li key={q.id}>
            <fieldset className="triage__question">
              <legend>
                {i + 1}. {q.text}
              </legend>
              <span className="acp-row">
                <label className="check">
                  <input type="radio" name={`triage-${q.id}`} checked={answers[q.id] === true} onChange={() => answer(q.id, true)} data-testid={`triage-${q.id}-yes`} />
                  Yes
                </label>
                <label className="check">
                  <input type="radio" name={`triage-${q.id}`} checked={answers[q.id] === false} onChange={() => answer(q.id, false)} data-testid={`triage-${q.id}-no`} />
                  No
                </label>
                {q.id === 'people' && typed.people === undefined && answers.people ? <span className="acp-muted acp-small">Answered from the kinds of information ticked above. Change it if that is wrong.</span> : null}
              </span>
            </fieldset>
          </li>
        ))}
      </ol>
      <div className="triage__result" role="status" aria-live="polite" data-testid="triage-suggestion" data-level={suggestion?.level ?? ''}>
        {!suggestion ? (
          <p className="acp-muted">Answer a question and the level below follows.</p>
        ) : chosen === suggestion.level ? (
          <p>
            <strong>{RISK_LABEL[suggestion.level]} is selected below</strong>, because {suggestion.because}.{count < TRIAGE_QUESTIONS.length ? <span className="acp-muted"> {count} of 5 answered.</span> : null}
          </p>
        ) : (
          <>
            <p>
              <strong>Your answers point to {RISK_LABEL[suggestion.level]}</strong>, because {suggestion.because}.
            </p>
            <p className="acp-row">
              <Button size="small" onClick={() => onUse(suggestion.level)} data-testid="triage-use">
                Use {RISK_LABEL[suggestion.level]}
              </Button>
              <span className="acp-muted">{lowerThan(chosen, suggestion.level) ? `${RISK_LABEL[chosen]} is chosen below, which is lower than your answers point to. The choice is yours.` : `${RISK_LABEL[chosen]} is chosen below. The choice is yours.`}</span>
            </p>
          </>
        )}
      </div>
    </details>
  );
}

/**
 * What is known about an agent found at AWS, as the start of its entry: its name, that it is an agent, where it
 * runs, and that it is in use. Who owns it, what it is for and how risky it is are for a person to say.
 */
export function prefillFromAgent(agent: Pick<AwsAgentView, 'name' | 'kind' | 'region'>): Partial<CardForm> {
  return { stage: 'in_use', name: agent.name, type: 'agent', provider: 'Amazon Web Services', product: `${AWS_AGENT_KIND_LABELS[agent.kind]} (${agent.region})` };
}

export function UseCaseFormPage() {
  const { id } = useParams();
  const [params] = useSearchParams();
  const editing = Boolean(id);
  const agentKey = !editing && AWS_AGENT_KEY_REGEX.test(params.get('awsAgent') ?? '') ? (params.get('awsAgent') as string) : undefined;
  const existing = useAsync(async () => (id ? api.data<UseCaseDetail>(`/api/v1/use-cases/${encodeURIComponent(id)}`) : undefined), [id]);
  // Adding an agent found at AWS: only one the connection itself found, still there and not yet in the list.
  const found = useAsync(async () => (agentKey ? (await api.data<AwsAgentsView>('/api/v1/aws-agents')).agents.find((a) => a.agentKey === agentKey && a.present && !a.useCase) : undefined), [agentKey]);
  if (editing && existing.loading && !existing.data) return <Spinner label="Loading" />;
  if (editing && existing.error) return <LoadProblem error={existing.error} onRetry={existing.reload} />;
  if (agentKey && found.loading && !found.data) return <Spinner label="Loading" />;
  if (agentKey && found.error) return <LoadProblem error={found.error} onRetry={found.reload} />;
  if (agentKey && !found.data)
    return (
      <Alert tone="warn">
        <p data-testid="aws-prefill-missing">
          That AWS agent is no longer waiting to be added: it is already in your list, or AWS no longer lists it. <Link to="/aws-agents">Back to AWS agents</Link>
        </p>
      </Alert>
    );
  return <UseCaseFormBody key={existing.data?.useCaseId ?? agentKey ?? 'new'} existing={existing.data} agent={found.data} />;
}

function UseCaseFormBody({ existing: loaded, agent }: { existing?: UseCaseDetail; agent?: AwsAgentView }) {
  // The entry as it was when the form opened: saving is refused if someone else has changed it since.
  const [existing] = useState(loaded);
  const s = useSession();
  const navigate = useNavigate();
  const { units } = useBusinessUnits();
  const { useCases } = useAllUseCases();
  const providers = useMemo(() => [...new Set(useCases.map((u) => u.provider))].sort((a, b) => a.localeCompare(b)), [useCases]);
  // Someone who is only a use-case owner can add a use case in their own name, so their address is filled in.
  const ownerOnly = !s.canEverywhere('usecases.write');
  const [form, setForm] = useState<CardForm>(() => (existing ? formFromDetail(existing) : { ...emptyForm({ ownerEmail: ownerOnly ? s.me.email : undefined }), ...(agent ? prefillFromAgent(agent) : {}) }));
  const [problems, setProblems] = useState<Partial<Record<CardField, string>>>({});
  const [error, setError] = useState<unknown>();
  const [busy, setBusy] = useState(false);
  const set = <K extends keyof CardForm>(k: K, v: CardForm[K]) => {
    setForm((f) => ({ ...f, [k]: v }));
    if (k !== 'stage' && problems[k as CardField]) setProblems((p) => ({ ...p, [k]: undefined }));
  };
  // A new workspace has one business unit: choose it so the person is not asked a question with one answer.
  useEffect(() => {
    if (!existing && !form.businessUnitId && units.length === 1) setForm((f) => ({ ...f, businessUnitId: units[0]!.id }));
  }, [existing, form.businessUnitId, units]);

  const back = existing ? `/use-cases/${encodeURIComponent(existing.useCaseId)}` : agent ? '/aws-agents' : '/use-cases';
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const found = checkForm(form);
    if (found.length) {
      setProblems(Object.fromEntries(found.map((p) => [p.field, p.message])));
      setError(undefined);
      document.getElementById(`uc-${found[0]!.field}`)?.focus();
      return;
    }
    setBusy(true);
    setError(undefined);
    try {
      const saved = existing
        ? await api.put<UseCaseDetail>(`/api/v1/use-cases/${encodeURIComponent(existing.useCaseId)}`, updateBody(form, existing))
        : await api.post<UseCaseDetail>('/api/v1/use-cases', { ...createBody(form), ...(agent ? { awsAgentKey: agent.agentKey } : {}) });
      // The entry was made; if only the link failed, say so on the entry so that nobody adds it twice.
      const linkFailed = typeof saved.meta?.linkFailed === 'string' ? `This use case was added, but it could not be linked to the AWS agent: ${saved.meta.linkFailed}. Link it from the AWS agents page.` : undefined;
      navigate(`/use-cases/${encodeURIComponent(saved.data.useCaseId)}`, linkFailed ? { state: { notice: linkFailed } } : undefined);
    } catch (err) {
      const byField: Partial<Record<CardField, string>> = {};
      for (const i of issuesOf(err)) {
        const field = fieldForPath(i.path);
        if (field && !byField[field]) byField[field] = sentence(i.message);
      }
      setProblems(byField);
      setError(err);
      setBusy(false);
    }
  };
  const text = (field: CardField, opts: { hint?: string; placeholder?: string; type?: string; maxLength?: number; list?: string; autoComplete?: string } = {}) => (
    <Field label={FIELD_LABEL[field]} htmlFor={`uc-${field}`} hint={opts.hint} error={problems[field]}>
      <input
        id={`uc-${field}`}
        className="acp-input"
        type={opts.type ?? 'text'}
        value={form[field] as string}
        maxLength={opts.maxLength ?? 200}
        placeholder={opts.placeholder}
        list={opts.list}
        autoComplete={opts.autoComplete ?? 'off'}
        aria-invalid={problems[field] ? true : undefined}
        onChange={(e) => set(field, e.target.value as never)}
      />
    </Field>
  );
  const area = (field: CardField, opts: { hint?: string; maxLength?: number } = {}) => (
    <Field label={FIELD_LABEL[field]} htmlFor={`uc-${field}`} hint={opts.hint} error={problems[field]}>
      <textarea id={`uc-${field}`} className="acp-input use-case-form__text" value={form[field] as string} maxLength={opts.maxLength ?? 2000} aria-invalid={problems[field] ? true : undefined} onChange={(e) => set(field, e.target.value as never)} />
    </Field>
  );

  return (
    <div className="use-case-form-page">
      <p className="crumb">
        <Link to={back}>
          <Icon name="arrow" size={14} /> {existing ? existing.name : agent ? 'AWS agents' : 'Use cases'}
        </Link>
      </p>
      <div className="page-head">
        <div>
          <h1>{existing ? 'Change the details' : 'Add a use case'}</h1>
          <p className="acp-muted">
            {existing
              ? 'Saving also confirms the entry is accurate as of today. If it was approved, it will show as changed since approval.'
              : 'A use case is one way your organisation uses AI. Answer what you know now; everything can be changed later.'}
          </p>
        </div>
      </div>
      {agent ? (
        <Alert tone="info">
          <p data-testid="aws-prefill">
            You are adding the AWS agent <strong>{agent.name}</strong> ({AWS_AGENT_KIND_LABELS[agent.kind]}, {agent.region}) to your list. Its name and where it runs are filled in from AWS. Say who owns it, what it is for and how risky it is. The new entry is linked to the agent{agent.canSwitch ? ', so pausing or retiring it switches the agent off at AWS' : ''}.
          </p>
        </Alert>
      ) : null}
      <form className="use-case-form acp-card" onSubmit={(e) => void submit(e)} noValidate data-testid="use-case-form">
        {!existing ? (
          <Section title="Is it in use yet?">
            <div className="choice-grid" role="radiogroup" aria-label="Is it in use yet?">
              <Choice name="stage" value="idea" checked={form.stage === 'idea'} onChange={() => set('stage', 'idea')} title="This is an idea" help="Nobody uses it yet. It starts as an idea, to be assessed and approved before it goes live." testId="stage-idea" />
              <Choice name="stage" value="in_use" checked={form.stage === 'in_use'} onChange={() => set('stage', 'in_use')} title="We already use this" help="It is recorded as live straight away and shown as not yet approved, so it can be approved afterwards." testId="stage-in-use" />
            </div>
          </Section>
        ) : null}

        <Section title="What is it?">
          {text('name', { hint: 'A short name people will recognise. For example: Copilot for the finance team.' })}
          <fieldset className="choice-set">
            <legend className="use-case-form__label">{FIELD_LABEL.type}</legend>
            <div className="choice-grid">
              {USE_CASE_TYPES.map((t) => (
                <Choice key={t} name="type" value={t} checked={form.type === t} onChange={() => set('type', t)} title={USE_CASE_TYPE_LABELS[t]} help={TYPE_HELP[t]} testId={`type-${t}`} />
              ))}
            </div>
          </fieldset>
          <div className="use-case-form__grid">
            {text('provider', { hint: 'The company or team behind it. For example: Microsoft, Google, OpenAI, or your own IT team.', list: 'uc-providers', maxLength: 100 })}
            {text('product', { hint: 'Optional. For example: Microsoft 365 Copilot.' })}
          </div>
          <datalist id="uc-providers">
            {providers.map((p) => (
              <option key={p} value={p} />
            ))}
          </datalist>
        </Section>

        <Section title="Who is involved?">
          <div className="use-case-form__grid">
            <Field label={FIELD_LABEL.businessUnitId} htmlFor="uc-businessUnitId" error={problems.businessUnitId} hint="Business units are set up in Settings.">
              <select id="uc-businessUnitId" className="acp-select" value={form.businessUnitId} aria-invalid={problems.businessUnitId ? true : undefined} onChange={(e) => set('businessUnitId', e.target.value)}>
                <option value="">Choose…</option>
                {units.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.name}
                  </option>
                ))}
              </select>
            </Field>
            {text('usedBy', { hint: 'Optional. For example: about 40 people in customer service.' })}
          </div>
          <div className="use-case-form__grid">
            {text('ownerName', { hint: 'The person who answers for it: usually a manager in the business, not IT.', autoComplete: 'off' })}
            {text('ownerEmail', { type: 'email', maxLength: 320, hint: ownerOnly ? 'Use your own address: you can add use cases that you own.' : 'If this person is a member here, they can look after this entry themselves.' })}
          </div>
          {s.me.email && form.ownerEmail.trim().toLowerCase() !== s.me.email.toLowerCase() ? (
            <p>
              <button type="button" className="link-button" onClick={() => set('ownerEmail', s.me.email!)} data-testid="owner-is-me">
                I am the owner — use my email address
              </button>
            </p>
          ) : null}
          {text('technicalContact', { hint: 'Optional. For example the IT team member or supplier contact who set it up.' })}
        </Section>

        <Section title="What does it do, and what could go wrong?">
          {area('purpose', { hint: 'One or two sentences. For example: drafts replies to routine supplier emails for the accounts team to check and send.' })}
          <fieldset className="choice-set">
            <legend className="use-case-form__label">{FIELD_LABEL.dataCategories}</legend>
            <p className="acp-hint">Tick everything that applies. Agent Control Plane keeps only these labels, never the information itself.</p>
            <div className="choice-grid choice-grid--tight">
              {DATA_CATEGORIES.map((c) => (
                <label key={c} className={`choice${form.dataCategories.includes(c) ? ' choice--on' : ''}`}>
                  <input
                    type="checkbox"
                    checked={form.dataCategories.includes(c)}
                    data-testid={`data-${c}`}
                    onChange={(e) => set('dataCategories', e.target.checked ? DATA_CATEGORIES.filter((x) => x === c || form.dataCategories.includes(x)) : form.dataCategories.filter((x) => x !== c))}
                  />
                  <span>
                    <strong>{DATA_LABEL[c]}</strong>
                    <span className="acp-muted acp-small">{DATA_HELP[c]}</span>
                  </span>
                </label>
              ))}
            </div>
          </fieldset>
          <fieldset className="choice-set">
            <legend className="use-case-form__label">{FIELD_LABEL.risk}</legend>
            <RiskTriage dataCategories={form.dataCategories} chosen={form.risk} onUse={(level) => set('risk', level)} startOpen={!existing} />
            <div className="choice-grid choice-grid--tight">
              {RISK_LEVELS.map((r) => (
                <Choice key={r} name="risk" value={r} checked={form.risk === r} onChange={() => set('risk', r)} title={RISK_LABEL[r]} help={RISK_HELP[r]} testId={`risk-${r}`} />
              ))}
            </div>
          </fieldset>
          {area('limitations', { hint: 'Optional. For example: not for decisions about a person; someone always checks the result before it is sent.' })}
        </Section>

        <Section title="Value and records">
          <div className="use-case-form__grid">
            <Field label={FIELD_LABEL.benefitMethod} htmlFor="uc-benefitMethod" hint="Optional. The main way you expect it to pay off.">
              <select id="uc-benefitMethod" className="acp-select" value={form.benefitMethod} onChange={(e) => set('benefitMethod', e.target.value as CardForm['benefitMethod'])}>
                <option value="">Not decided yet</option>
                {BENEFIT_TYPES.map((b) => (
                  <option key={b} value={b}>
                    {BENEFIT_LABEL[b]}
                  </option>
                ))}
              </select>
            </Field>
            {text('recordUrl', { type: 'url', maxLength: 500, hint: 'Optional. A risk assessment, contract or project page kept somewhere else. Starts with https://' })}
          </div>
          {area('notes', { hint: 'Optional. Anything else worth keeping with this entry.', maxLength: 8000 })}
        </Section>

        <Problem error={error} />
        {Object.values(problems).some(Boolean) && !error ? (
          <Alert tone="danger" role="alert">
            <p>Some answers need another look. They are marked above.</p>
          </Alert>
        ) : null}
        <div className="acp-row use-case-form__actions">
          <Button type="submit" variant="primary" disabled={busy} data-testid="save-use-case">
            {existing ? 'Save changes' : form.stage === 'idea' ? 'Add this idea' : 'Add this use case'}
          </Button>
          <Link className="acp-btn" to={back}>
            Cancel
          </Link>
        </div>
      </form>
    </div>
  );
}
