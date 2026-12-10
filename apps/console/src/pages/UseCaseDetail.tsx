// SPDX-License-Identifier: Apache-2.0
// One use case. The page opens with its card on the left and where it stands on the right: its stage, what needs
// doing next and, for an entry linked to an AWS agent, what AWS reports. Below that is everything the card cannot
// hold: the rules it breaks, approval, the rest of its details, cost and usage, benefits and history.
import { useState, type ReactNode } from 'react';
import { Link, useLocation, useParams, useSearchParams } from 'react-router-dom';
import { AWS_AGENT_KIND_LABELS, EXCEPTION_RULES, type ActivityRecord, type ApprovalRecord, type AuditEvent, type BenefitRecord, type RuleFlag, type UseCaseDetail, type UseCaseState } from '@acp/contracts';
import { Alert, Badge, Button, Dialog, EmptyState, Field, Icon, Spinner, Table, Tabs, useAsync } from '@acp/ui';
import { api, download, qs } from '../api';
import { ActivityPanel } from '../components/ActivityPanel';
import { ApprovalCard } from '../components/ApprovalCard';
import { AwsCostDetail } from '../components/AwsCost';
import { BenefitEntryForm, BenefitRow } from '../components/BenefitPanel';
import { previousMonth } from '../components/cardFigures';
import { useBusinessUnits, usePeople } from '../components/lookups';
import { UseCaseCard, type CardFigures } from '../components/UseCaseCard';
import { LoadProblem, Problem } from '../errors';
import { dateTime, day, sentence } from '../format';
import { Markdown } from '../markdown';
import { useSession, type Session } from '../session';
import { APPROVAL_LABEL, APPROVAL_TONE, BENEFIT_LABEL, COVERAGE_TONE, STATE_LABEL, STATE_MEANING, SWITCHED_OFF_MEANS, SWITCH_LABEL, SWITCH_TONE, actionLabel, coverageHelp, coverageLabel, ruleLabel } from '../words';
import { attention } from './UseCases';

const STEPS: UseCaseState[] = ['idea', 'assessed', 'approved', 'live'];

/**
 * How far along the path idea → assessed → approved → live a use case is. Paused and retired sit after live,
 * except one paused before it went live (`pausedFrom`), which stays at the stage it had reached.
 */
export function stepIndex(state: UseCaseState, pausedFrom?: UseCaseState): number {
  if (state === 'paused' && pausedFrom) return STEPS.indexOf(pausedFrom);
  return state === 'paused' || state === 'retired' ? 3 : STEPS.indexOf(state);
}

function Lifecycle({ state, pausedFrom }: { state: UseCaseState; pausedFrom?: UseCaseState }) {
  const at = stepIndex(state, pausedFrom);
  return (
    <ol className="steps" aria-label="Where this use case is" data-testid="lifecycle" data-state={state}>
      {STEPS.map((step, i) => {
        const here = i === at;
        const label = here && (state === 'paused' || state === 'retired') ? STATE_LABEL[state] : STATE_LABEL[step];
        return (
          <li key={step} className={`steps__step${i < at ? ' steps__step--done' : ''}${here ? ` steps__step--here steps__step--${state}` : ''}`} aria-current={here ? 'step' : undefined}>
            <span className="steps__dot" aria-hidden="true">
              {i < at ? <Icon name="check" size={14} /> : i + 1}
            </span>
            <span className="steps__label">
              {label}
              <span className="acp-visually-hidden">{i < at ? ' (done)' : here ? ' (now)' : ' (to come)'}</span>
            </span>
          </li>
        );
      })}
    </ol>
  );
}

export type NextAction = 'review' | 'assess' | 'ask-approval' | 'go-live' | 'resume' | null;

/**
 * The next sensible step for a use case, before asking who may take it: an entry due for review is confirmed
 * first; otherwise assess → ask for approval → mark live. A paused use case is resumed. A live, approved use
 * case needs nothing.
 */
export function nextAction(u: Pick<UseCaseDetail, 'state' | 'approval' | 'approvalCurrent' | 'reviewDue'>): NextAction {
  if (u.state === 'retired') return null;
  if (u.reviewDue) return 'review';
  if (u.state === 'idea') return 'assess';
  if (u.state === 'paused') return 'resume';
  // An approval still counts after a change to the details, unless the change made it riskier: then it has lapsed.
  const approved = u.approval === 'approved';
  if (u.state === 'approved') return approved ? 'go-live' : 'ask-approval';
  if (u.approval === 'pending') return null;
  if (!approved) return 'ask-approval';
  return null;
}

/**
 * What pausing does to the tool itself, said before and after. Only an entry linked to an AWS agent this
 * installation may switch is more than a record.
 */
export function pauseEffect(u: Pick<UseCaseDetail, 'coverage' | 'awsAgent'>): { before: string; after: string } {
  const sim = u.awsAgent?.simulated ? ' (Simulated: no real AWS agent is switched.)' : '';
  if (u.awsAgent && u.coverage === 'enforced')
    return {
      before: `Pausing records the decision and switches the linked AWS agent “${u.awsAgent.name}” off. ${SWITCHED_OFF_MEANS}${sim}`,
      after: u.awsAgent.problem ? 'Paused here, but AWS does not match. See “At AWS” below.' : u.awsAgent.reported === 'off' ? `Paused, and its AWS agent is switched off: AWS reports it is refusing requests.${sim}` : 'Paused. What AWS reports is shown under “At AWS” below.',
    };
  if (u.awsAgent)
    return {
      before: `Pausing records the decision here. This installation may not switch the linked AWS agent “${u.awsAgent.name}” off: do that at AWS.`,
      after: 'Paused here. This installation may not switch its AWS agent off, so that has to be done at AWS. What AWS reports is shown under “At AWS” below.',
    };
  return {
    before: 'Pausing records the decision here. It does not switch the tool off: do that with its provider or owner.',
    after: 'This is a record that the use case is switched off. Agent Control Plane is not connected to the tool, so the tool itself has not been switched off: that is done with its provider or owner.',
  };
}

const NEXT_WORDS: Record<Exclude<NextAction, null>, { button: string; why: string; permission: 'usecases.write' | 'usecases.assess' | 'usecases.golive' | 'usecases.pause'; who: string }> = {
  review: { button: 'Confirm this is still accurate', why: 'Nobody has confirmed or changed this entry for six months. Read it through; if something is out of date, change the details instead.', permission: 'usecases.write', who: 'its owner or the IT lead' },
  assess: { button: 'Mark as assessed', why: 'Check what it is for, what information it handles and how risky it is. If the entry describes it fairly, mark it as assessed.', permission: 'usecases.assess', who: 'the IT lead or the Compliance lead' },
  'ask-approval': { button: 'Ask for approval', why: 'The people who have to sign off are worked out from the risk, the information it handles and your rules.', permission: 'usecases.write', who: 'its owner or the IT lead' },
  'go-live': { button: 'Mark as live', why: 'It is approved. Mark it as live when people start using it.', permission: 'usecases.golive', who: 'its owner or the IT lead' },
  resume: { button: 'Resume', why: 'Record that it is switched back on.', permission: 'usecases.pause', who: 'its owner, the IT lead or the Compliance lead' },
};

const FLAG_ADVICE: Record<string, string> = {
  owner_required: 'Change the details to name an owner with an email address.',
  approval_before_live: 'Ask for approval so the right people can sign it off.',
  no_sensitive_data_in_public_tools: 'Stop using this tool with information about people and correct the entry, or ask the Compliance lead for an exception.',
};

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

/**
 * The rest of what is recorded: the fields the card at the top of the page does not show. What it is for, its
 * kind, provider, business unit, risk and the information it handles are on the card and are not repeated here.
 */
function Details({ u }: { u: UseCaseDetail }) {
  const c = u.card;
  return (
    <section className="acp-card" aria-label="More details" data-testid="more-details">
      <dl className="facts">
        <Fact label="Owner">{c.ownerName || c.ownerEmail ? [c.ownerName, c.ownerEmail].filter(Boolean).join(' · ') : <Badge tone="warn">No owner named</Badge>}</Fact>
        <Fact label="Provided by">
          {c.provider}
          {c.product ? ` · ${c.product}` : ''}
        </Fact>
        {c.technicalContact ? <Fact label="Looked after by">{c.technicalContact}</Fact> : null}
        {c.usedBy ? <Fact label="Used by">{c.usedBy}</Fact> : null}
        {c.limitations ? <Fact label="Not to be used for">{c.limitations}</Fact> : null}
        {c.benefitMethod ? <Fact label="Benefit measured as">{BENEFIT_LABEL[c.benefitMethod]}</Fact> : null}
        {c.recordUrl ? (
          <Fact label="Record kept elsewhere">
            <a href={c.recordUrl} target="_blank" rel="noreferrer noopener">
              Open the record
            </a>
          </Fact>
        ) : null}
        <Fact label="How much is checked">
          <Badge tone={u.awsAgent?.simulated ? 'neutral' : COVERAGE_TONE[u.coverage]}>{coverageLabel(u)}</Badge> <span className="acp-muted acp-small">{coverageHelp(u)}</span>
        </Fact>
      </dl>
      {u.notes.trim() ? (
        <>
          <h3>Notes</h3>
          <Markdown source={u.notes} />
        </>
      ) : null}
    </section>
  );
}

function History({ u, personName, s }: { u: UseCaseDetail; personName: (userId: string | undefined) => string; s: Session }) {
  const canRead = s.can('audit.read');
  const from = u.createdAt.slice(0, 10);
  const { data, error, loading, reload } = useAsync(async () => (canRead ? api.data<AuditEvent[]>(`/api/v1/audit${qs({ useCaseId: u.useCaseId, from, limit: 200 })}`) : []), [canRead, u.useCaseId, from, u.revision]);
  return (
    <div className="acp-stack">
      <p className="meta-line">
        <span>Added {day(u.createdAt)}</span>
        <span>Last changed {day(u.updatedAt)}</span>
        <span>Last confirmed as accurate {day(u.lastReviewedAt)}</span>
      </p>
      {!canRead ? <p className="acp-muted">The full history is in the audit trail, which the IT lead, the Compliance lead and administrators can read.</p> : null}
      {loading && !data ? <Spinner label="Loading" /> : null}
      {error ? <LoadProblem error={error} onRetry={reload} /> : null}
      {canRead && data ? (
        <Table
          caption="What has happened to this use case"
          empty={<EmptyState title="Nothing recorded yet" />}
          columns={[
            { key: 'at', header: 'When', render: (e: AuditEvent) => <span className="nowrap">{dateTime(e.at)}</span> },
            { key: 'who', header: 'Who', render: (e: AuditEvent) => (e.actor.type === 'system' ? 'Agent Control Plane' : personName(e.actor.id)) },
            { key: 'what', header: 'What', render: (e: AuditEvent) => actionLabel(e.action) },
            { key: 'reason', header: 'Reason or note', render: (e: AuditEvent) => (e.reason ? sentence(e.reason === 'approve' ? 'signed off' : e.reason === 'reject' ? 'rejected' : e.reason) : '—') },
          ]}
          rows={data}
          rowKey={(e) => e.eventId}
        />
      ) : null}
    </div>
  );
}

export function UseCaseDetailPage() {
  const { id = '' } = useParams();
  const s = useSession();
  const key = encodeURIComponent(id);
  const detail = useAsync(() => api.data<UseCaseDetail>(`/api/v1/use-cases/${key}`), [key]);
  const approvals = useAsync(() => api.data<ApprovalRecord[]>(`/api/v1/use-cases/${key}/approvals`), [key]);
  const benefits = useAsync(() => api.data<BenefitRecord[]>(`/api/v1/use-cases/${key}/benefits`), [key]);
  const activity = useAsync(() => api.data<ActivityRecord[]>(`/api/v1/use-cases/${key}/activity`), [key]);
  const { unitName } = useBusinessUnits();
  const { personName } = usePeople();
  const [params, setParams] = useSearchParams();
  const arrivedWith = (useLocation().state as { notice?: unknown } | null)?.notice;
  const tab = params.get('tab') ?? 'details';
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const [notice, setNotice] = useState<string | undefined>(typeof arrivedWith === 'string' ? arrivedWith : undefined);
  const [dialog, setDialog] = useState<'pause' | 'retire' | 'unlink' | 'ask-approval' | { exception: RuleFlag } | null>(null);
  const [text, setText] = useState('');
  const [correcting, setCorrecting] = useState<BenefitRecord>();

  const u = detail.data;
  if (detail.loading && !u) return <Spinner label="Loading" />;
  if (detail.error && !u) return <LoadProblem error={detail.error} onRetry={detail.reload} />;
  if (!u) return null;

  const reloadAll = () => {
    detail.reload();
    approvals.reload();
    benefits.reload();
    activity.reload();
  };
  const closeDialog = () => {
    setDialog(null);
    setText('');
  };
  const act = async (fn: () => Promise<string | void>) => {
    setBusy(true);
    setError(undefined);
    setNotice(undefined);
    try {
      const said = await fn();
      if (said) setNotice(said);
      closeDialog();
      reloadAll();
    } catch (e) {
      closeDialog();
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  const post = (path: string, body?: unknown) => api.post<{ notice?: string }>(`/api/v1/use-cases/${key}/${path}`, body);
  /** What the server said was done, at AWS as well as here: on the response itself or beside it. */
  const saidBy = (r: { data?: { notice?: string }; meta?: Record<string, unknown> }): string | undefined => (typeof r.meta?.notice === 'string' ? r.meta.notice : typeof r.data?.notice === 'string' ? r.data.notice : undefined);
  const aws = u.awsAgent;
  const effect = pauseEffect(u);

  const pending = (approvals.data ?? []).filter((a) => a.state === 'pending');
  const pendingUse = pending.find((a) => a.kind === 'use_case');
  const earlier = (approvals.data ?? []).filter((a) => a.state !== 'pending');
  const next = nextAction(u);
  const words = next ? NEXT_WORDS[next] : undefined;
  const mayNext = words ? s.canFor(words.permission, u) : false;
  const canEdit = s.canFor('usecases.write', u) && u.state !== 'retired';
  const mayPause = s.canFor('usecases.pause', u);
  const notYetLive = u.state === 'idea' || u.state === 'assessed' || u.state === 'approved';
  const canPause = mayPause && u.state === 'live';
  // An agent can be taking requests at AWS whatever ACP says, so a linked entry can be paused at any stage.
  const canSwitchOff = mayPause && Boolean(aws?.canSwitch) && (u.state === 'live' || notYetLive);
  const canSwitchOn = mayPause && Boolean(aws?.canSwitch) && u.state === 'paused';
  const runningUnapproved = Boolean(aws) && notYetLive && (aws?.reported === 'on' || aws?.reported === 'partly_off');
  const canRetire = s.canFor('usecases.retire', u) && u.state !== 'retired';
  const canAskApproval = s.canFor('usecases.write', u);
  const doNext = () => {
    if (next === 'review') return void act(async () => (await post('review'), 'Thank you. This entry is confirmed as accurate today.'));
    if (next === 'assess') return void act(async () => void (await post('assess')));
    if (next === 'go-live') return void act(async () => void (await post('go-live')));
    if (next === 'resume') return void act(async () => saidBy(await post('resume')));
    if (next === 'ask-approval') return setDialog('ask-approval');
  };
  const openFlags = u.flags.filter((f) => !f.exception);
  const tabs = [
    { id: 'details', label: 'Details' },
    { id: 'cost', label: 'Cost and usage' },
    { id: 'benefits', label: `Benefits${benefits.data?.length ? ` (${benefits.data.length})` : ''}` },
    { id: 'history', label: 'History' },
  ];
  const exceptionFlag = dialog && typeof dialog === 'object' ? dialog.exception : undefined;
  // The card shows the last whole month, like the cards in the list. Left out until the figures have loaded.
  const lastMonth = previousMonth(u.budget.month);
  const figures: CardFigures | undefined = activity.data ? { month: lastMonth, record: activity.data.find((r) => r.month === lastMonth), limitMicros: u.budget.limitMicros } : undefined;

  return (
    <div className="use-case-page" data-testid="use-case-page">
      <p className="crumb">
        <Link to="/use-cases">
          <Icon name="arrow" size={14} /> Use cases
        </Link>
      </p>
      <div className="uc-layout">
        <UseCaseCard variant="full" useCase={u} unit={unitName(u.businessUnitId)} purpose={u.purpose} figures={figures} currency={s.currency} attention={attention(u).filter((x) => x !== 'Awaiting approval')} />
        <div className="uc-side">
          <section className="acp-card" aria-labelledby="stands-title" data-testid="where-it-stands">
            <div className="uc-side__head">
              <h2 id="stands-title">Where it stands</h2>
              <span className="uc-side__approval">
                <span className="acp-muted acp-small">Approval</span>
                <Badge tone={APPROVAL_TONE[u.approval]}>
                  <span data-testid="use-case-approval">{u.approval === 'approved' && u.approvalCurrent === false ? 'Approved; details changed since' : APPROVAL_LABEL[u.approval]}</span>
                </Badge>
              </span>
            </div>
            <Lifecycle state={u.state} pausedFrom={u.pausedFrom} />
            <p className="acp-muted" data-testid="state-meaning">
              {STATE_MEANING[u.state]}
              {u.state === 'paused' && u.pausedFrom ? ` It had reached “${STATE_LABEL[u.pausedFrom]}”, and resuming returns it there.` : ''}
              {u.state === 'paused' && u.pausedReason ? ` Reason given: ${u.pausedReason}` : ''}
            </p>
            {u.state === 'paused' ? (
              <Alert tone={aws && u.coverage === 'enforced' && !aws.problem && aws.reported === 'off' ? 'info' : 'warn'} role="status">
                <p data-testid="pause-notice">{effect.after}</p>
              </Alert>
            ) : null}
            <Problem error={error} />
            {notice ? (
              <Alert tone="info" role="status">
                <p data-testid="action-notice">{notice}</p>
              </Alert>
            ) : null}
            <div className="next-step" data-testid="next-step">
              {words ? (
                <>
                  <div>
                    <h2>Next step</h2>
                    <p>{next === 'resume' && aws && u.coverage === 'enforced' ? 'Record that it is back in use. If Agent Control Plane switched its AWS agent off, it is switched back on.' : words.why}</p>
                    {!mayNext ? <p className="acp-muted">This is for {words.who} to do.</p> : null}
                  </div>
                  {mayNext ? (
                    <Button variant="primary" disabled={busy} onClick={doNext} data-testid="primary-action" data-action={next ?? undefined}>
                      {words.button}
                    </Button>
                  ) : null}
                </>
              ) : (
                <div>
                  <h2>Next step</h2>
                  <p data-testid="nothing-to-do">{u.state === 'retired' ? 'This use case is retired. Nothing more needs doing.' : pendingUse ? 'Waiting for the sign-offs below.' : 'Nothing needs doing. Keep its usage and cost up to date under “Cost and usage”.'}</p>
                </div>
              )}
            </div>
            <div className="acp-row other-actions">
              {canEdit ? (
                pendingUse ? (
                  <span className="acp-muted acp-small">The details cannot be changed while approval is being decided. Withdraw the request to change them.</span>
                ) : (
                  <Link className="acp-btn" to={`/use-cases/${key}/edit`} data-testid="edit-use-case">
                    <Icon name="edit" size={16} />
                    Change the details
                  </Link>
                )
              ) : null}
              {canPause ? (
                <Button disabled={busy} onClick={() => setDialog('pause')} data-testid="pause-use-case">
                  <Icon name="pause" size={16} />
                  Pause
                </Button>
              ) : null}
              {next === 'review' && u.state !== 'idea' && canAskApproval && nextAction({ ...u, reviewDue: false }) === 'ask-approval' ? (
                <Button disabled={busy} onClick={() => setDialog('ask-approval')}>
                  Ask for approval
                </Button>
              ) : null}
              {canRetire ? (
                <Button variant="ghost" disabled={busy} onClick={() => setDialog('retire')} data-testid="retire-use-case">
                  Retire
                </Button>
              ) : null}
              <Button variant="ghost" onClick={() => download(`/api/v1/use-cases/${key}/card`, `${u.useCaseId}.md`).catch(setError)}>
                <Icon name="download" size={16} />
                Download this entry
              </Button>
            </div>
            <p className="meta-line" data-testid="review-line">
              <span>Last confirmed as accurate {day(u.lastReviewedAt)}</span>
              {u.reviewDue ? <span>Due for review</span> : null}
            </p>
          </section>
          {aws ? (
            <section className="acp-card" aria-labelledby="aws-title" data-testid="aws-link" data-coverage={u.coverage} data-reported={aws.reported} data-problem={aws.problem?.code}>
              <h2 id="aws-title">At AWS</h2>
              {aws.simulated ? (
                <p className="acp-small" data-testid="aws-link-simulated">
                  <Badge tone="warn">Simulated</Badge>
                </p>
              ) : null}
              <dl className="facts">
                <Fact label="Linked agent">
                  {aws.name} · {AWS_AGENT_KIND_LABELS[aws.kind]} · <span className="nowrap">{aws.region}</span>
                  <span className="acp-muted acp-small cell-sub">{aws.resourceId}</span>
                </Fact>
                <Fact label="What AWS reports">
                  <Badge tone={SWITCH_TONE[aws.reported]}>
                    <span data-testid="aws-reported">{SWITCH_LABEL[aws.reported]}</span>
                  </Badge>{' '}
                  <span className="acp-muted acp-small">{aws.checkedAt ? `as of ${dateTime(aws.checkedAt)}` : 'not asked yet'}</span>
                </Fact>
                <Fact label="What Agent Control Plane can do">{aws.canSwitch ? `Read its usage, and switch it off when this use case is paused or retired. ${SWITCHED_OFF_MEANS}` : 'Read its state and usage. It may not switch this agent: that is done at AWS.'}</Fact>
                <Fact label="Estimated cost at AWS">
                  <AwsCostDetail cost={aws.cost} />
                </Fact>
              </dl>
              {aws.problem ? (
                <Alert tone="danger" role="alert">
                  <p data-testid="aws-problem">
                    <strong>{aws.problem.code === 'agent_missing' ? 'AWS no longer lists this agent.' : 'AWS does not match this entry.'}</strong> {aws.problem.message} <span className="acp-muted">({dateTime(aws.problem.at)})</span>
                  </p>
                  {aws.problem.code !== 'agent_missing' && aws.canSwitch && s.canFor('usecases.pause', u) ? (
                    <Button size="small" disabled={busy} data-testid="aws-try-again" onClick={() => void act(async () => saidBy(await post('aws-agent/apply')))}>
                      Try again
                    </Button>
                  ) : null}
                </Alert>
              ) : null}
              {runningUnapproved ? (
                <Alert tone="warn" role="status">
                  <p data-testid="aws-running-early">
                    <strong>Taking requests before it is live here.</strong> AWS reports this agent is in use, but this use case is still “{STATE_LABEL[u.state]}” in your list. Finish the steps above{canSwitchOff ? ', or switch it off until they are done' : ''}.
                  </p>
                </Alert>
              ) : null}
              {canSwitchOff || canSwitchOn || s.can('agents.manage') ? (
                <div className="acp-row other-actions">
                  {canSwitchOff ? (
                    <Button disabled={busy} onClick={() => setDialog('pause')} data-testid="aws-switch-off">
                      <Icon name="pause" size={16} />
                      Pause and switch off at AWS
                    </Button>
                  ) : null}
                  {canSwitchOn ? (
                    <Button disabled={busy} onClick={() => void act(async () => saidBy(await post('resume')))} data-testid="aws-switch-on">
                      Resume and switch back on
                    </Button>
                  ) : null}
                  {s.can('agents.manage') ? (
                    <Button disabled={busy} onClick={() => setDialog('unlink')} data-testid="aws-unlink">
                      Remove the link
                    </Button>
                  ) : null}
                </div>
              ) : null}
            </section>
          ) : null}
          {u.flags.length ? (
            <section className="acp-card" aria-labelledby="flags-title" data-testid="rule-flags">
              <h2 id="flags-title">{openFlags.length ? 'Rules this entry breaks' : 'Rules with an approved exception'}</h2>
              <ul className="flag-list">
                {u.flags.map((f) => {
                  const askedFor = pending.some((a) => a.kind === 'exception' && a.ruleId === f.ruleId);
                  return (
                    <li key={f.ruleId} data-testid={`flag-${f.ruleId}`} data-exception={f.exception}>
                      <Icon name={f.exception ? 'check' : 'alert'} size={18} />
                      <div>
                        <p>
                          <strong>{f.message}</strong>
                        </p>
                        <p className="acp-muted">
                          Rule: <Link to={`/rules#rule-${f.ruleId}`}>{ruleLabel(f.ruleId)}</Link>
                        </p>
                        <p>{f.exception ? 'An approved exception covers this, so it is not counted as a breach.' : (FLAG_ADVICE[f.ruleId] ?? 'Change the entry, or talk to the Compliance lead.')}</p>
                        {!f.exception && EXCEPTION_RULES.includes(f.ruleId) && canAskApproval ? (
                          askedFor ? (
                            <p className="acp-muted">An exception has been asked for and is waiting for the Compliance lead.</p>
                          ) : (
                            <Button size="small" disabled={busy} onClick={() => setDialog({ exception: f })} data-testid={`ask-exception-${f.ruleId}`}>
                              Ask for an exception
                            </Button>
                          )
                        ) : null}
                      </div>
                    </li>
                  );
                })}
              </ul>
            </section>
          ) : null}
        </div>
      </div>

      <div className="acp-stack">
        {pending.length || earlier.length ? (
          <section aria-labelledby="approval-title" data-testid="approval-section">
            <h2 id="approval-title">Approval</h2>
            <div className="acp-stack">
              {pending.map((a) => (
                <ApprovalCard key={a.approvalId} approval={a} personName={personName} onChanged={reloadAll} showUseCase={false} />
              ))}
              {earlier.length ? (
                <details className="notice">
                  <summary>
                    Earlier requests ({earlier.length}){pending.length ? '' : `: the latest was ${earlier[0]!.state}`}
                  </summary>
                  <div className="acp-stack earlier-requests">
                    {earlier.map((a) => (
                      <ApprovalCard key={a.approvalId} approval={a} personName={personName} onChanged={reloadAll} showUseCase={false} />
                    ))}
                  </div>
                </details>
              ) : null}
            </div>
          </section>
        ) : null}

        <Tabs
          label="About this use case"
          tabs={tabs}
          active={tab}
          onChange={(t) => {
            const nextParams = new URLSearchParams(params);
            if (t === 'details') nextParams.delete('tab');
            else nextParams.set('tab', t);
            setParams(nextParams, { replace: true });
          }}
        />
        <div role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`} tabIndex={0}>
          {tab === 'cost' ? (
            <ActivityPanel
              useCase={u}
              personName={personName}
              onChanged={() => {
                detail.reload();
                activity.reload();
              }}
            />
          ) : tab === 'benefits' ? (
            <div className="acp-stack">
              {correcting ? (
                <BenefitEntryForm
                  key={correcting.benefitId}
                  useCaseId={u.useCaseId}
                  correcting={correcting}
                  onCancel={() => setCorrecting(undefined)}
                  onSaved={() => {
                    setCorrecting(undefined);
                    benefits.reload();
                  }}
                />
              ) : s.canFor('benefits.write', u) && u.state !== 'retired' ? (
                <BenefitEntryForm useCaseId={u.useCaseId} onSaved={benefits.reload} />
              ) : null}
              {benefits.error ? <LoadProblem error={benefits.error} onRetry={benefits.reload} /> : null}
              {benefits.data?.length === 0 ? <EmptyState title="No benefits entered yet">The owner enters what the use case has achieved; Finance then validates it.</EmptyState> : null}
              {(benefits.data ?? [])
                .filter((b) => b.state !== 'superseded')
                .map((b) => (
                  <BenefitRow key={`${b.benefitId}-${b.version}`} benefit={b} personName={personName} canCorrect={s.canFor('benefits.write', u)} onChanged={benefits.reload} onCorrect={setCorrecting} />
                ))}
            </div>
          ) : tab === 'history' ? (
            <History u={u} personName={personName} s={s} />
          ) : (
            <Details u={u} />
          )}
        </div>
      </div>

      <Dialog
        open={dialog === 'pause'}
        title="Pause this use case"
        onClose={closeDialog}
        actions={
          <>
            <Button onClick={closeDialog}>Cancel</Button>
            <Button
              variant="danger"
              disabled={busy || text.trim().length < 3}
              data-testid="pause-confirm"
              onClick={() =>
                void act(async () => {
                  return saidBy(await post('pause', { reason: text.trim() }));
                })
              }
            >
              Pause
            </Button>
          </>
        }
      >
        <Alert tone="warn">
          <p data-testid="pause-effect">{effect.before}</p>
        </Alert>
        <Field label="Why is it being paused?" htmlFor="pause-reason" hint="Kept in the history.">
          <input id="pause-reason" className="acp-input" value={text} maxLength={500} onChange={(e) => setText(e.target.value)} data-testid="pause-reason" />
        </Field>
      </Dialog>
      <Dialog
        open={dialog === 'retire'}
        title="Retire this use case"
        onClose={closeDialog}
        actions={
          <>
            <Button onClick={closeDialog}>Cancel</Button>
            <Button variant="danger" disabled={busy} data-testid="retire-confirm" onClick={() => void act(async () => saidBy(await post('retire')))}>
              Retire
            </Button>
          </>
        }
      >
        <p>Retire a use case when it is no longer used. Its record, figures and history are kept, and it can no longer be changed.</p>
        {aws && u.coverage === 'enforced' ? (
          <Alert tone="warn">
            <p data-testid="retire-effect">
              Retiring also switches the linked AWS agent “{aws.name}” off, and Agent Control Plane will not switch it back on. {SWITCHED_OFF_MEANS} The agent itself is not deleted.
            </p>
          </Alert>
        ) : null}
      </Dialog>
      <Dialog
        open={dialog === 'unlink'}
        title="Remove the link to the AWS agent"
        onClose={closeDialog}
        actions={
          <>
            <Button onClick={closeDialog}>Cancel</Button>
            <Button
              variant="danger"
              disabled={busy}
              data-testid="aws-unlink-confirm"
              onClick={() =>
                void act(async () => {
                  await api.del(`/api/v1/use-cases/${key}/aws-agent`);
                  return 'The link was removed. This entry is “Declared” again: nothing about it is read from AWS, and pausing it is a record only.';
                })
              }
            >
              Remove the link
            </Button>
          </>
        }
      >
        <p>Removing the link changes nothing at AWS. This entry goes back to “Declared”, and the agent is shown as not in your list. If Agent Control Plane switched the agent off, resume the use case first so that it is switched back on.</p>
      </Dialog>
      <Dialog
        open={dialog === 'ask-approval' || Boolean(exceptionFlag)}
        title={exceptionFlag ? 'Ask for an exception' : 'Ask for approval'}
        onClose={closeDialog}
        actions={
          <>
            <Button onClick={closeDialog}>Cancel</Button>
            <Button
              variant="primary"
              disabled={busy || Boolean(exceptionFlag && text.trim().length < 3)}
              data-testid="ask-confirm"
              onClick={() => void act(async () => void (await post('approvals', exceptionFlag ? { kind: 'exception', ruleId: exceptionFlag.ruleId, comment: text.trim() } : { kind: 'use_case', comment: text.trim() || undefined })))}
            >
              {exceptionFlag ? 'Ask for the exception' : 'Ask for approval'}
            </Button>
          </>
        }
      >
        <p>
          {exceptionFlag
            ? `You are asking the Compliance lead to excuse this use case from the rule “${ruleLabel(exceptionFlag.ruleId)}”.`
            : 'The request goes to everyone who has to sign off. The details cannot be changed while it is being decided, so check them first.'}
        </p>
        <Field label={exceptionFlag ? 'Why should this use case be excused?' : 'Anything the approvers should know (optional)'} htmlFor="ask-comment">
          <textarea id="ask-comment" className="acp-input use-case-form__text" value={text} maxLength={500} onChange={(e) => setText(e.target.value)} data-testid="ask-comment" />
        </Field>
      </Dialog>
    </div>
  );
}
