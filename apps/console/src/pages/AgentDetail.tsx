// SPDX-License-Identifier: Apache-2.0
// One register entry: its card, what the register knows about it, the benefits claimed for it and its audit
// trail. Activate, suspend, resume and retire are recorded decisions: nothing here reaches the tool itself.
import { useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { BENEFIT_TYPES, type AgentDetail, type AgentSummary, type AuditEvent, type BenefitRecord } from '@acp/contracts';
import { Alert, Badge, Button, Chip, Dialog, EmptyState, ErrorState, Field, Icon, Spinner, StatusPill, TabPanel, Table, Tabs, useAsync } from '@acp/ui';
import { api, download, issuesOf, qs } from '../api';
import { BENEFIT_TEXT, cardNotes, coverageText, markdownBody } from '../agentText';
import { dateTime, label, short, usd } from '../format';
import { AgentCard, useAgentStats } from '../components/AgentCard';
import { IssueList } from '../components/IssueList';
import { Markdown } from '../markdown';
import { useSession } from '../session';
import { AgentFormDialog } from './AgentForm';

function ActionError({ error }: { error: unknown }) {
  if (!error) return null;
  return (
    <div className="acp-stack">
      <ErrorState error={error} />
      <IssueList issues={issuesOf(error)} />
    </div>
  );
}

function useAction(after: () => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const [message, setMessage] = useState<string>();
  const run = async (fn: () => Promise<unknown>, success?: string) => {
    setBusy(true);
    setError(undefined);
    setMessage(undefined);
    try {
      await fn();
      if (success) setMessage(success);
      after();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, message, run, setMessage };
}

/** A recorded day (YYYY-MM-DD) as a date, without shifting it into the reader's timezone. */
function dayText(day: string | undefined): string {
  if (!day) return 'None recorded';
  const d = new Date(`${day}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? day : d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: '2-digit', timeZone: 'UTC' });
}

// ---------------- Overview ----------------

function OverviewTab({ agent }: { agent: AgentDetail }) {
  const coverage = coverageText(agent.coverage);
  const notes = cardNotes(markdownBody(agent.cardMarkdown));
  const card = agent.card;
  return (
    <div className="acp-stack">
      <section className="acp-card" aria-label="Coverage">
        <h2>
          Coverage: <Badge>{coverage.label}</Badge>
        </h2>
        {coverage.explanation ? <p data-testid="coverage-explanation">{coverage.explanation}</p> : null}
        <p className="acp-small acp-muted">
          Status changes made here (activate, suspend, resume, retire) are decisions recorded in this register. To switch the tool itself on or off, use its provider or ask its owner.
        </p>
      </section>
      <section className="acp-card">
        <h2>Record</h2>
        <dl className="acp-dl">
          <dt>Agent ID</dt>
          <dd>
            <code>{agent.agentId}</code>
          </dd>
          <dt>Status</dt>
          <dd>
            <StatusPill status={agent.state} />
          </dd>
          <dt>Last recorded activity</dt>
          <dd data-testid="last-activity">{dayText(agent.lastActivityDay)}</dd>
          <dt>Budget</dt>
          <dd>{card.budgetRef ? <code>{card.budgetRef}</code> : 'Default budget'}</dd>
          <dt>Benefit measured as</dt>
          <dd>{card.benefitMethod ? BENEFIT_TEXT[card.benefitMethod] : 'Not set'}</dd>
          <dt>Success metric</dt>
          <dd>{card.successMetric ? <code>{card.successMetric}</code> : 'Not set'}</dd>
          <dt>Tags</dt>
          <dd>{card.tags?.length ? card.tags.map((t) => <Chip key={t}>{t}</Chip>) : 'None'}</dd>
          <dt>Card revision</dt>
          <dd>
            {agent.cardRevision} <code className="acp-small">{short(agent.cardHash, 12)}</code>
          </dd>
          <dt>Registered</dt>
          <dd>{dateTime(agent.createdAt)}</dd>
          <dt>Last changed</dt>
          <dd>{dateTime(agent.updatedAt)}</dd>
        </dl>
      </section>
      {notes ? (
        <section className="acp-card acp-md">
          <Markdown source={notes} />
        </section>
      ) : null}
    </div>
  );
}

// ---------------- Benefits ----------------

function BenefitsTab({ agentId }: { agentId: string }) {
  const s = useSession();
  const list = useAsync(() => api.data<BenefitRecord[]>(`/api/v1/agents/${agentId}/benefits`), [agentId]);
  const [form, setForm] = useState({ type: 'realised_cost_saving', periodStart: '', periodEnd: '', quantity: '', unit: '', unitValueUsd: '', evidence: '', assumptions: '', attributionRef: '' });
  const act = useAction(list.reload);
  const nonCash = ['capacity_released', 'quality', 'risk'].includes(form.type);
  const submit = () =>
    act.run(
      () =>
        api.post(`/api/v1/agents/${agentId}/benefits`, {
          type: form.type,
          periodStart: form.periodStart,
          periodEnd: form.periodEnd,
          quantity: Number(form.quantity),
          unit: form.unit,
          unitValueMicroUsd: nonCash || form.unitValueUsd === '' ? null : Math.round(Number(form.unitValueUsd) * 1_000_000),
          evidence: form.evidence,
          assumptions: form.assumptions,
          attributionRef: form.attributionRef,
        }),
      'Benefit claim submitted for Finance to review',
    );
  const f = (k: keyof typeof form) => ({ value: form[k], onChange: (e: { target: { value: string } }) => setForm({ ...form, [k]: e.target.value }) });
  return (
    <div className="acp-stack">
      <section className="acp-card">
        <h2>Benefit records</h2>
        {list.error ? <ErrorState error={list.error} /> : null}
        <Table
          rows={list.data ?? []}
          rowKey={(b) => `${b.benefitId}-${b.version}`}
          empty={<EmptyState title="No benefits recorded">Owners claim benefits; Finance validates them before they count.</EmptyState>}
          columns={[
            { key: 'type', header: 'Type', render: (b) => BENEFIT_TEXT[b.type] ?? label(b.type) },
            { key: 'period', header: 'Period', render: (b) => `${b.periodStart} → ${b.periodEnd}` },
            { key: 'qty', header: 'Quantity', numeric: true, render: (b) => `${b.quantity} ${b.unit}` },
            { key: 'amt', header: 'Amount', numeric: true, render: (b) => (b.monetary ? usd(b.validation?.convertedAmountMicroUsd ?? b.amountMicroUsd) : <span className="acp-muted">non-cash</span>) },
            { key: 'state', header: 'State', render: (b) => <StatusPill status={b.state} /> },
            { key: 'ref', header: 'Reference', render: (b) => <code className="acp-small">{b.attributionRef}</code> },
          ]}
        />
      </section>
      {s.can('benefits.write') ? (
        <section className="acp-card">
          <h2>Claim a benefit</h2>
          {nonCash ? (
            <Alert tone="info">
              <p className="acp-small">This benefit type is non-cash. Capacity released stays in hours unless Finance explicitly converts it.</p>
            </Alert>
          ) : null}
          <div className="filters">
            <Field label="Type" htmlFor="b-type">
              <select id="b-type" className="acp-select" {...f('type')}>
                {BENEFIT_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {BENEFIT_TEXT[t]}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Period start" htmlFor="b-ps">
              <input id="b-ps" type="date" className="acp-input" {...f('periodStart')} />
            </Field>
            <Field label="Period end" htmlFor="b-pe">
              <input id="b-pe" type="date" className="acp-input" {...f('periodEnd')} />
            </Field>
            <Field label="Quantity" htmlFor="b-q">
              <input id="b-q" type="number" min="0" className="acp-input" {...f('quantity')} />
            </Field>
            <Field label="Unit" htmlFor="b-u">
              <input id="b-u" className="acp-input" {...f('unit')} placeholder="invoices, hours…" />
            </Field>
            {!nonCash ? (
              <Field label="Unit value (USD)" htmlFor="b-uv">
                <input id="b-uv" type="number" min="0" step="0.01" className="acp-input" {...f('unitValueUsd')} />
              </Field>
            ) : null}
            <Field label="Reference" htmlFor="b-ref" hint="Unique; prevents double counting">
              <input id="b-ref" className="acp-input" {...f('attributionRef')} />
            </Field>
          </div>
          <div className="acp-split">
            <Field label="Evidence" htmlFor="b-ev">
              <textarea id="b-ev" className="acp-input" rows={3} {...f('evidence')} />
            </Field>
            <Field label="Assumptions" htmlFor="b-as">
              <textarea id="b-as" className="acp-input" rows={3} {...f('assumptions')} />
            </Field>
          </div>
          <div style={{ marginTop: 12 }}>
            <Button variant="primary" onClick={submit} disabled={act.busy}>
              Submit claim
            </Button>
          </div>
          {act.message ? <Alert tone="ok">{act.message}</Alert> : null}
          <ActionError error={act.error} />
        </section>
      ) : null}
    </div>
  );
}

// ---------------- Audit ----------------

function AuditTab({ agentId }: { agentId: string }) {
  const from = new Date(Date.now() - 29 * 86400000).toISOString().slice(0, 10);
  const { data, error, loading } = useAsync(() => api.data<AuditEvent[]>(`/api/v1/audit${qs({ agentId, from, limit: 100 })}`), [agentId]);
  return (
    <div className="acp-stack">
      {loading && !data ? <Spinner /> : null}
      {error ? <ErrorState error={error} /> : null}
      <Table
        caption="Audit events (last 30 days)"
        rows={data ?? []}
        rowKey={(e) => e.eventId}
        empty={<EmptyState title="No audit events in the last 30 days" />}
        columns={[
          { key: 'at', header: 'When', render: (e) => dateTime(e.at) },
          { key: 'actor', header: 'Who', render: (e) => <span className="acp-small">{e.actor.type === 'system' ? 'system' : short(e.actor.id, 40)}</span> },
          { key: 'action', header: 'Action', render: (e) => <code className="acp-small">{e.action}</code> },
          { key: 'outcome', header: 'Outcome', render: (e) => <Badge tone={e.outcome === 'success' ? 'ok' : e.outcome === 'denied' ? 'danger' : 'warn'}>{e.outcome}</Badge> },
          { key: 'reason', header: 'Reason', render: (e) => e.reason ?? '—' },
        ]}
      />
    </div>
  );
}

// ---------------- Suspend dialog ----------------

function SuspendDialog({ agent, onClose, onDone }: { agent: AgentDetail; onClose: () => void; onDone: (notice: string) => void }) {
  const [reason, setReason] = useState('');
  const act = useAction(() => undefined);
  return (
    <Dialog
      open
      title={`Suspend ${agent.name}?`}
      onClose={onClose}
      actions={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button
            variant="danger"
            disabled={act.busy || reason.trim().length < 3}
            onClick={() =>
              act.run(async () => {
                const r = await api.post<{ agent: AgentSummary; notice: string }>(`/api/v1/agents/${agent.agentId}/suspend`, { reason });
                // The server's own words: it knows what was and was not done.
                onDone(r.data.notice);
              })
            }
          >
            Record suspension
          </Button>
        </>
      }
    >
      <div className="acp-stack">
        <Alert tone="warn">
          <p data-testid="suspend-warning">
            This records the decision to suspend. It does not switch the tool off: Agent Control Plane is not connected to it. Tell its provider or owner as well.
          </p>
        </Alert>
        <Field label="Reason (required)" htmlFor="susp-reason" hint="Shown on the agent’s page and kept in the audit trail.">
          <input id="susp-reason" className="acp-input" value={reason} onChange={(e) => setReason(e.target.value)} />
        </Field>
        <ActionError error={act.error} />
      </div>
    </Dialog>
  );
}

// ---------------- Page ----------------

const TABS = [
  { id: 'overview', label: 'Overview' },
  { id: 'benefits', label: 'Benefits' },
  { id: 'audit', label: 'Audit' },
];

export function AgentDetailPage() {
  const { id = '' } = useParams();
  const s = useSession();
  const [params] = useSearchParams();
  // A link can open a section directly.
  const [tab, setTab] = useState(() => (TABS.some((t) => t.id === params.get('tab')) ? params.get('tab')! : 'overview'));
  const [suspendOpen, setSuspendOpen] = useState(false);
  const [retireOpen, setRetireOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [notice, setNotice] = useState<string>();
  const agent = useAsync(() => api.data<AgentDetail>(`/api/v1/agents/${encodeURIComponent(id)}`), [id]);
  const stats = useAgentStats();
  const act = useAction(() => agent.reload());
  if (agent.loading && !agent.data) return <Spinner label="Loading agent" />;
  if (agent.error) return <ErrorState error={agent.error} onRetry={agent.reload} />;
  const a = agent.data!;
  const tabs = TABS.filter((t) => t.id !== 'audit' || s.can('audit.read'));
  const canActivate = s.can('agents.activate') && a.state === 'draft';
  const canSuspend = s.can('agents.suspend');
  const canRetire = s.can('agents.retire') && a.state !== 'retired';
  const post = (action: 'activate' | 'resume' | 'retire', done: string) => {
    setNotice(undefined);
    return act.run(() => api.post(`/api/v1/agents/${a.agentId}/${action}`), done);
  };
  return (
    <div>
      <p className="crumb">
        <Link to="/agents">Agents</Link>
        <span className="acp-muted">/ {a.agentId}</span>
      </p>
      <div className="agent-layout">
        <AgentCard
          variant="full"
          agent={a}
          stats={stats === null ? null : stats.get(a.agentId)}
          purpose={a.purpose}
          note={
            <>
              {a.suspendedReason ? <p className="agent-card__sub">Suspended: {a.suspendedReason}</p> : null}
              {canActivate && !a.businessOwnerUserId ? <p className="agent-card__sub">Name a business owner before activating.</p> : null}
            </>
          }
          actions={
            canActivate || canSuspend || canRetire ? (
              <>
                {canActivate ? (
                  <Button variant="primary" disabled={act.busy || !a.businessOwnerUserId} onClick={() => post('activate', 'Recorded as active.')}>
                    Activate
                  </Button>
                ) : null}
                {canSuspend && (a.state === 'active' || a.state === 'draft') ? (
                  <Button variant="danger" onClick={() => setSuspendOpen(true)}>
                    Suspend
                  </Button>
                ) : null}
                {canSuspend && a.state === 'suspended' ? (
                  <Button variant="primary" disabled={act.busy} onClick={() => post('resume', 'Suspension lifted in the register.')}>
                    Resume
                  </Button>
                ) : null}
                {canRetire ? (
                  <Button disabled={act.busy} onClick={() => setRetireOpen(true)}>
                    Retire
                  </Button>
                ) : null}
              </>
            ) : undefined
          }
          footer={
            <div className="acp-row acp-row--between">
              <span className="acp-small acp-muted">Last recorded activity: {a.lastActivityDay ? dayText(a.lastActivityDay) : 'none'}</span>
              <span className="acp-row">
                {s.can('agents.write') && a.state !== 'retired' ? (
                  <Button size="small" onClick={() => setEditOpen(true)}>
                    <Icon name="edit" size={14} />
                    Edit
                  </Button>
                ) : null}
                <Button size="small" variant="ghost" onClick={() => download(`/api/v1/agents/${a.agentId}/card`, `${a.agentId}.md`)}>
                  <Icon name="download" size={14} />
                  Export
                </Button>
              </span>
            </div>
          }
        />
        <div className="acp-stack">
          {notice ? (
            <Alert tone="warn" role="status">
              <p data-testid="suspension-notice">{notice}</p>
            </Alert>
          ) : null}
          {act.message ? (
            <Alert tone="ok" role="status">
              <p data-testid="agent-message">{act.message}</p>
            </Alert>
          ) : null}
          <ActionError error={act.error} />
          <div>
            <Tabs label="Agent sections" tabs={tabs} active={tab} onChange={setTab} />
            <TabPanel id={tab}>
              {tab === 'overview' ? <OverviewTab agent={a} /> : null}
              {tab === 'benefits' ? <BenefitsTab agentId={a.agentId} /> : null}
              {tab === 'audit' && s.can('audit.read') ? <AuditTab agentId={a.agentId} /> : null}
            </TabPanel>
          </div>
        </div>
      </div>
      {editOpen ? (
        <AgentFormDialog
          agent={a}
          onClose={() => setEditOpen(false)}
          onSaved={() => {
            setEditOpen(false);
            act.setMessage('Changes saved.');
            agent.reload();
          }}
        />
      ) : null}
      {suspendOpen ? (
        <SuspendDialog
          agent={a}
          onClose={() => setSuspendOpen(false)}
          onDone={(n) => {
            setSuspendOpen(false);
            act.setMessage(undefined);
            setNotice(n);
            agent.reload();
          }}
        />
      ) : null}
      <Dialog
        open={retireOpen}
        title={`Retire ${a.name}?`}
        onClose={() => setRetireOpen(false)}
        actions={
          <>
            <Button onClick={() => setRetireOpen(false)}>Cancel</Button>
            <Button
              variant="danger"
              disabled={act.busy}
              onClick={() => {
                setRetireOpen(false);
                void post('retire', 'Recorded as retired.');
              }}
            >
              Record as retired
            </Button>
          </>
        }
      >
        <p>
          The entry stays in the register with its history, and can no longer be edited or activated. This does not remove or switch off the tool itself: do that with its provider or owner.
        </p>
      </Dialog>
    </div>
  );
}
