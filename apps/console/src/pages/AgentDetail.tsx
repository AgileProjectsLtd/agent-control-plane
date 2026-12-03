// SPDX-License-Identifier: Apache-2.0
import { useMemo, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { BENEFIT_TYPES, type AgentDetail, type ApprovalRecord, type AuditEvent, type BenefitRecord, type ReleaseManifest, type ReleaseVersion, type RunRecord } from '@acp/contracts';
import { Alert, Badge, Button, Dialog, EmptyState, ErrorState, Field, Icon, Spinner, StatusPill, TabPanel, Table, Tabs, useAsync } from '@acp/ui';
import { api, download, issuesOf, qs, saveFile } from '../api';
import { CONTROL, describePolicy, trustText, type PolicyLike, type RoleLine } from '../agentText';
import { dateTime, label, relative, short, usd } from '../format';
import { AgentCard, ControlValue, useAgentStats } from '../components/AgentCard';
import { IssueList } from '../components/IssueList';
import { Markdown, splitFrontMatter } from '../markdown';
import { useSession } from '../session';
import { AgentFormDialog } from './AgentForm';

const SUSPENSION_NOTICE =
  'Suspension stops new controlled actions and pending approvals. Actions already dispatched to external systems may still complete, and Agent Control Plane cannot terminate external runtimes or reverse completed side effects.';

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

// ---------------- Overview ----------------

/** The card's free-text sections other than its title and purpose, which the Agent Card already shows. */
function cardNotes(markdown: string): string {
  return splitFrontMatter(markdown)
    .body.split(/^(?=## )/m)
    .filter((section) => section.startsWith('## ') && !/^## +purpose\s*$/i.test(section.split('\n')[0] ?? ''))
    .join('')
    .trim();
}

function OverviewTab({ agent }: { agent: AgentDetail }) {
  const c = agent.coverage;
  const notes = cardNotes(agent.cardMarkdown);
  return (
    <div className="acp-stack">
      <section className="acp-card">
        <h2>Control coverage</h2>
        <Table
          rows={(['model', 'tool', 'approvals', 'telemetry'] as const).map((k) => ({ k, d: c[k] }))}
          rowKey={(r) => r.k}
          columns={[
            { key: 'k', header: 'Capability', render: (r) => r.k },
            { key: 'l', header: 'Level', render: (r) => <StatusPill status={r.d.level} /> },
            { key: 'e', header: 'Evidence', render: (r) => <span className="acp-small">{r.d.evidence ?? '—'}</span> },
            { key: 't', header: 'Last verified', render: (r) => relative(r.d.lastVerifiedAt) },
          ]}
        />
        <p className="acp-small">
          Network non-bypass: <Badge tone="warn">{c.networkNonBypass.replace('_', ' ')}</Badge>
        </p>
        <ul className="acp-small" data-testid="coverage-limitations">
          {c.limitations.map((l) => (
            <li key={l}>{l}</li>
          ))}
        </ul>
      </section>
      {notes ? (
        <section className="acp-card acp-md">
          <Markdown source={notes} />
        </section>
      ) : null}
      <section className="acp-card">
        <h2>Record</h2>
        <dl className="acp-dl">
          <dt>Agent ID</dt>
          <dd>
            <code>{agent.agentId}</code>
          </dd>
          <dt>Active release</dt>
          <dd>{agent.activeVersion ? `${agent.activeVersion} (${short(agent.activeReleaseId, 16)})` : 'none'}</dd>
          <dt>Control</dt>
          <dd>
            <ControlValue agent={agent} />
          </dd>
          <dt>Card revision</dt>
          <dd>
            {agent.cardRevision} <code className="acp-small">{short(agent.cardHash, 12)}</code>
          </dd>
          <dt>Registered</dt>
          <dd>{dateTime(agent.createdAt)}</dd>
        </dl>
      </section>
      <section className="acp-card">
        <h2>Workload and deployment bindings</h2>
        <Table
          rows={agent.bindings}
          rowKey={(b) => b.bindingId}
          empty={<EmptyState title="No bindings">Create or bind the sandbox and production roles on the IAM role tab.</EmptyState>}
          columns={[
            { key: 'kind', header: 'Kind', render: (b) => b.kind },
            { key: 'stage', header: 'Stage', render: (b) => b.stage },
            { key: 'role', header: 'Role ARN', render: (b) => <code className="acp-small">{b.roleArn}</code> },
            { key: 'status', header: 'Status', render: (b) => <StatusPill status={b.status} /> },
            { key: 'rel', header: 'Release', render: (b) => short(b.releaseId, 16) },
          ]}
        />
      </section>
    </div>
  );
}

// ---------------- Runs ----------------

function RunsTab({ agentId }: { agentId: string }) {
  const [stage, setStage] = useState<'production' | 'sandbox'>('production');
  const { data, error, loading, reload } = useAsync(() => api.data<RunRecord[]>(`/api/v1/agents/${agentId}/runs${qs({ stage, limit: 50 })}`), [agentId, stage]);
  return (
    <div className="acp-stack">
      <div className="acp-row">
        <Field label="Stage" htmlFor="run-stage">
          <select id="run-stage" className="acp-select" value={stage} onChange={(e) => setStage(e.target.value as 'production')}>
            <option value="production">Production</option>
            <option value="sandbox">Sandbox</option>
          </select>
        </Field>
        <Button size="small" onClick={reload}>
          Refresh
        </Button>
      </div>
      <p className="acp-small acp-muted">Runs are telemetry records registered by the external workload. Agent Control Plane does not start or execute runs.</p>
      {loading && !data ? <Spinner /> : null}
      {error ? <ErrorState error={error} onRetry={reload} /> : null}
      {data ? (
        <Table
          rows={data}
          rowKey={(r) => r.runId}
          empty={<EmptyState title="No runs yet">Runs appear when your workload registers them through the agent API.</EmptyState>}
          columns={[
            { key: 'id', header: 'Run', render: (r) => <Link to={`/runs/${r.runId}`}>{short(r.runId, 18)}</Link> },
            { key: 'status', header: 'Status', render: (r) => <StatusPill status={r.status} /> },
            { key: 'func', header: 'Functional', render: (r) => (r.functionalStatus ? <StatusPill status={r.functionalStatus} /> : '—') },
            { key: 'started', header: 'Started', render: (r) => dateTime(r.startedAt) },
            { key: 'calls', header: 'Model / tool calls', numeric: true, render: (r) => `${r.modelCalls} / ${r.toolCalls}` },
            { key: 'tokens', header: 'Tokens', numeric: true, render: (r) => r.totalTokens.toLocaleString() },
            { key: 'cost', header: 'Cost', numeric: true, render: (r) => (r.costIncomplete ? `${usd(r.costMicroUsd)} (incomplete)` : usd(r.costMicroUsd)) },
            { key: 'blocked', header: 'Blocked', numeric: true, render: (r) => r.blockedActions },
          ]}
        />
      ) : null}
    </div>
  );
}

// ---------------- Models & Tools ----------------

function ModelsToolsTab({ agent }: { agent: AgentDetail }) {
  const s = useSession();
  const models = useAsync(async () => (s.can('config.read') ? api.data<{ models: Array<{ id: string; provider: string; usable: boolean; blockedReason: string | null; displayName?: string }> }>('/api/v1/models') : null), []);
  const tools = useAsync(async () => (s.can('config.read') ? api.data<Array<{ id: string; name: string; capability: string; adapter: string; realSideEffect: boolean; stages: string[]; enabled: boolean }>>('/api/v1/tools') : null), []);
  return (
    <div className="acp-split">
      <section className="acp-card">
        <h2>Granted models</h2>
        <Table
          rows={agent.modelRefs}
          rowKey={(m) => m}
          columns={[
            { key: 'id', header: 'Alias', render: (m) => <code>{m}</code> },
            { key: 'p', header: 'Provider', render: (m) => models.data?.models.find((x) => x.id === m)?.provider ?? '—' },
            {
              key: 'u',
              header: 'Usable now',
              render: (m) => {
                const x = models.data?.models.find((y) => y.id === m);
                if (!x) return '—';
                return x.usable ? <Badge tone="ok">usable</Badge> : <Badge tone="warn">{label(x.blockedReason ?? 'blocked')}</Badge>;
              },
            },
          ]}
        />
      </section>
      <section className="acp-card">
        <h2>Granted tools</h2>
        <Table
          rows={agent.toolRefs}
          rowKey={(t) => t}
          columns={[
            { key: 'id', header: 'Tool', render: (t) => <code>{t}</code> },
            { key: 'c', header: 'Capability', render: (t) => tools.data?.find((x) => x.id === t)?.capability ?? '—' },
            {
              key: 'se',
              header: 'Side effect',
              render: (t) => {
                const x = tools.data?.find((y) => y.id === t);
                if (!x) return '—';
                return x.realSideEffect ? <Badge tone="danger">real</Badge> : <Badge>none</Badge>;
              },
            },
            { key: 's', header: 'Stages', render: (t) => tools.data?.find((x) => x.id === t)?.stages.join(', ') ?? '—' },
          ]}
        />
        <p className="acp-small acp-muted">A grant is necessary but not sufficient: the enterprise policy must also permit each action.</p>
      </section>
    </div>
  );
}

// ---------------- Evaluations ----------------

function EvaluationsTab({ versions }: { versions: ReleaseVersion[] }) {
  const rows = versions.flatMap((v) => v.evaluations.map((e) => ({ v, e })));
  return (
    <div className="acp-stack">
      <p className="acp-small acp-muted">Evaluation evidence is submitted by your external sandbox pipeline. Results are self-reported by that pipeline; deterministic checks are primary in V1.</p>
      <Table
        rows={rows}
        rowKey={(r) => `${r.v.releaseId}-${r.e.evaluationRunId}`}
        empty={<EmptyState title="No evaluations submitted">Create a version, request a sandbox test and let your pipeline submit results.</EmptyState>}
        columns={[
          { key: 'v', header: 'Version', render: (r) => r.v.version },
          { key: 'run', header: 'Evaluation run', render: (r) => r.e.evaluationRunId },
          { key: 't', header: 'Template', render: (r) => `${r.e.templateId} v${r.e.templateVersion}` },
          { key: 'pass', header: 'Pass rate', numeric: true, render: (r) => `${r.e.passRatePercent}% (${r.e.passed}/${r.e.sampleSize})` },
          { key: 'unk', header: 'Unknown', numeric: true, render: (r) => r.e.unknown },
          { key: 'acc', header: 'Accepted', render: (r) => (r.e.accepted ? <Badge tone="ok">accepted</Badge> : <Badge tone="danger">not accepted</Badge>) },
          { key: 'syn', header: 'Provider', render: (r) => (r.e.syntheticProvider ? <Badge tone="warn">synthetic</Badge> : 'real inference') },
          { key: 'at', header: 'Submitted', render: (r) => dateTime(r.e.submittedAt) },
        ]}
      />
    </div>
  );
}

// ---------------- Cost & value ----------------

function ValueTab({ agentId }: { agentId: string }) {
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
      'Benefit claim submitted for Finance validation',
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
          empty={<EmptyState title="No benefits recorded">Owners can claim benefits; Finance validates them before they count.</EmptyState>}
          columns={[
            { key: 'type', header: 'Type', render: (b) => label(b.type) },
            { key: 'period', header: 'Period', render: (b) => `${b.periodStart} → ${b.periodEnd}` },
            { key: 'qty', header: 'Quantity', numeric: true, render: (b) => `${b.quantity} ${b.unit}` },
            { key: 'amt', header: 'Amount', numeric: true, render: (b) => (b.monetary ? usd(b.validation?.convertedAmountMicroUsd ?? b.amountMicroUsd) : <span className="acp-muted">non-cash</span>) },
            { key: 'state', header: 'State', render: (b) => <StatusPill status={b.state} /> },
            { key: 'ref', header: 'Attribution', render: (b) => <code className="acp-small">{b.attributionRef}</code> },
            { key: 'v', header: 'Version', numeric: true, render: (b) => b.version },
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
                    {label(t)}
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
            <Field label="Attribution reference" htmlFor="b-ref" hint="Unique; prevents double counting">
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

// ---------------- Versions ----------------

function VersionsTab({ agent, versions, reload }: { agent: AgentDetail; versions: ReleaseVersion[]; reload: () => void }) {
  const s = useSession();
  const [form, setForm] = useState({ version: '', artifactDigest: '', sourceCommit: '' });
  const [manifest, setManifest] = useState<ReleaseManifest>();
  const [comment, setComment] = useState('');
  const act = useAction(reload);
  const base = `/api/v1/agents/${agent.agentId}/versions`;
  const ordered = [...versions].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return (
    <div className="acp-stack">
      <Alert tone="info">
        <p className="acp-small">
          Agent Control Plane never builds, deploys, runs or rolls back agent code. Your external pipeline deploys the approved artifact and submits evidence; ACP verifies it independently before activation.
        </p>
      </Alert>
      {act.message ? (
        <Alert tone="ok" role="status">
          {act.message}
        </Alert>
      ) : null}
      <ActionError error={act.error} />
      {manifest ? (
        <section className="acp-card">
          <div className="acp-row acp-row--between">
            <h3>External test manifest (for your sandbox pipeline)</h3>
            <Button
              size="small"
              onClick={() => {
                const url = URL.createObjectURL(new Blob([JSON.stringify(manifest, null, 2)], { type: 'application/json' }));
                const a = document.createElement('a');
                a.href = url;
                a.download = `${manifest.agentId}-${manifest.version}-manifest.json`;
                a.click();
                setTimeout(() => URL.revokeObjectURL(url), 1000);
              }}
            >
              Download manifest
            </Button>
          </div>
          <pre className="kv-json">{JSON.stringify(manifest, null, 2)}</pre>
        </section>
      ) : null}
      <Table
        caption="Release timeline"
        rows={ordered}
        rowKey={(v) => v.releaseId}
        empty={<EmptyState title="No versions">Create a release candidate from an immutable artifact digest.</EmptyState>}
        columns={[
          {
            key: 'v',
            header: 'Version',
            render: (v) => (
              <>
                <strong>{v.version}</strong>
                <div className="acp-small acp-muted">{short(v.releaseId, 18)}</div>
              </>
            ),
          },
          { key: 'state', header: 'State', render: (v) => <StatusPill status={v.state} /> },
          {
            key: 'artifact',
            header: 'Artifact',
            render: (v) => (
              <span className="acp-small">
                sha256 <code>{short(v.artifact.digest, 12)}</code>
                <br />
                commit <code>{v.artifact.sourceCommit.slice(0, 10)}</code>
              </span>
            ),
          },
          {
            key: 'evidence',
            header: 'Deployment evidence',
            render: (v) =>
              v.deployment ? (
                <span className="acp-small">
                  {v.deployment.verified ? <Badge tone="ok">verified</Badge> : <Badge tone="danger">not verified</Badge>}
                  {v.deployment.verificationMethod === 'simulated' ? (
                    <>
                      {' '}
                      <Badge tone="warn" title="Observed by a simulated verifier in a demo or local installation; not evidence of an AWS deployment">
                        simulated, not AWS evidence
                      </Badge>
                    </>
                  ) : null}
                  <br />
                  {v.deployment.functionArn.split(':').pop()}:{v.deployment.functionVersion}
                  {v.deployment.verificationErrors.length ? (
                    <ul>
                      {v.deployment.verificationErrors.map((e) => (
                        <li key={e}>{e}</li>
                      ))}
                    </ul>
                  ) : null}
                </span>
              ) : (
                <span className="acp-muted acp-small">none</span>
              ),
          },
          {
            key: 'decision',
            header: 'Review',
            render: (v) =>
              v.decision ? (
                <span className="acp-small">
                  {v.decision.decision} by {v.decision.by}
                  <br />
                  {dateTime(v.decision.at)}
                </span>
              ) : v.submittedBy ? (
                <span className="acp-small">submitted by {v.submittedBy}</span>
              ) : (
                '—'
              ),
          },
          {
            key: 'actions',
            header: 'Actions',
            render: (v) => (
              <div className="acp-row">
                {['draft', 'tested'].includes(v.state) && s.can('releases.submit') ? (
                  <Button size="small" disabled={act.busy} onClick={() => act.run(async () => setManifest((await api.post<{ manifest: ReleaseManifest }>(`${base}/${v.releaseId}/test`)).data.manifest), 'Test request recorded; manifest ready for your sandbox pipeline')}>
                    Export test manifest
                  </Button>
                ) : null}
                {v.state === 'tested' && s.can('releases.submit') ? (
                  <Button size="small" disabled={act.busy} onClick={() => act.run(() => api.post(`${base}/${v.releaseId}/submit`), 'Submitted for independent review')}>
                    Submit for review
                  </Button>
                ) : null}
                {v.state === 'submitted' && s.can('releases.approve') ? (
                  <>
                    <Button size="small" variant="primary" disabled={act.busy} onClick={() => act.run(() => api.post(`${base}/${v.releaseId}/approve`, { decision: 'approve', comment: comment || undefined }), 'Release approved')}>
                      Approve
                    </Button>
                    <Button size="small" variant="danger" disabled={act.busy} onClick={() => act.run(() => api.post(`${base}/${v.releaseId}/approve`, { decision: 'reject', comment: comment || undefined }), 'Release rejected')}>
                      Reject
                    </Button>
                  </>
                ) : null}
                {v.state === 'approved' && s.can('releases.activate') ? (
                  <Button size="small" variant="primary" disabled={act.busy || !v.deployment?.verified} title={v.deployment?.verified ? undefined : 'Requires independently verified deployment evidence'} onClick={() => act.run(() => api.post(`${base}/${v.releaseId}/activate`), 'Release activated')}>
                    Activate verified release
                  </Button>
                ) : null}
                {v.state === 'superseded' && s.can('releases.approve') ? (
                  <Button size="small" disabled={act.busy} onClick={() => act.run(() => api.post(`${base}/${v.releaseId}/rollback`, { comment: comment || undefined }), 'Rollback authorised: redeploy this digest externally and submit evidence')}>
                    Authorise rollback
                  </Button>
                ) : null}
                {['draft', 'tested', 'submitted', 'approved'].includes(v.state) && s.can('releases.submit') ? (
                  <Button size="small" variant="ghost" disabled={act.busy} onClick={() => act.run(() => api.post(`${base}/${v.releaseId}/withdraw`), 'Version withdrawn')}>
                    Withdraw
                  </Button>
                ) : null}
              </div>
            ),
          },
        ]}
      />
      {s.can('releases.approve') ? (
        <Field label="Review comment (used for approve / reject / rollback)" htmlFor="rev-comment">
          <input id="rev-comment" className="acp-input" value={comment} onChange={(e) => setComment(e.target.value)} />
        </Field>
      ) : null}
      {s.can('releases.submit') && agent.state !== 'retired' ? (
        <section className="acp-card">
          <h3>Create release candidate</h3>
          <div className="filters">
            <Field label="Version" htmlFor="nv-version">
              <input id="nv-version" className="acp-input" value={form.version} onChange={(e) => setForm({ ...form, version: e.target.value })} placeholder="1.1.0" />
            </Field>
            <Field label="Artifact SHA-256 (hex)" htmlFor="nv-digest">
              <input id="nv-digest" className="acp-input" value={form.artifactDigest} onChange={(e) => setForm({ ...form, artifactDigest: e.target.value.trim() })} />
            </Field>
            <Field label="Source commit" htmlFor="nv-commit">
              <input id="nv-commit" className="acp-input" value={form.sourceCommit} onChange={(e) => setForm({ ...form, sourceCommit: e.target.value.trim() })} />
            </Field>
            <div>
              <Button variant="primary" disabled={act.busy} onClick={() => act.run(() => api.post(base, form), 'Release candidate created (pinned to the current card revision)')}>
                Create candidate
              </Button>
            </div>
          </div>
        </section>
      ) : null}
    </div>
  );
}

// ---------------- IAM role ----------------

interface CompiledRole {
  roleArn?: string;
  roleName?: string;
  boundaryPolicyArn?: string;
  desiredHash?: string;
  inlinePolicy?: PolicyLike;
  trustPolicy?: PolicyLike;
  error?: { message?: string } | string;
}
interface StageView {
  desired?: CompiledRole;
  observed?: { drift?: { status: string; critical: boolean; findings: Array<{ code: string; severity: string; detail: string }> }; roleId?: string; lastObservedAt?: string; simulated?: boolean; adopted?: boolean; roleArn?: string; desiredHash?: string } | null;
  binding?: { roleArn: string; status: string; roleId?: string } | null;
  desiredMatchesApplied?: boolean;
}

/** Where a stage's role stands, in the words someone deciding what to do next needs. */
function roleStatus(v: StageView, managed: boolean): { text: string; tone: 'ok' | 'warn' | 'danger' | 'neutral' | 'info' } {
  const drift = v.observed?.drift;
  if (!v.observed || !drift) return managed ? { text: 'Not created yet', tone: 'warn' } : { text: v.binding ? 'Role bound' : 'No role bound', tone: 'neutral' };
  // A registered agent's role is only identified, never judged against a desired policy.
  if (!managed) return { text: v.binding ? (v.observed.simulated ? 'Role bound (simulated)' : 'Role bound') : 'No role bound', tone: 'neutral' };
  if (drift.status === 'in_sync') {
    // Applied from an earlier version of the desired role (its models or grants have changed since).
    if (managed && v.observed.desiredHash && !v.desiredMatchesApplied) return { text: 'Out of date: apply again', tone: 'warn' };
    if (v.observed.simulated) return { text: 'In place (simulated)', tone: 'info' };
    return { text: v.observed.adopted ? 'Your role, verified' : 'In place and verified', tone: 'ok' };
  }
  if (drift.status === 'unverified') return { text: 'Could not be checked', tone: 'warn' };
  return drift.critical && managed ? { text: 'Changed outside ACP: calls blocked', tone: 'danger' } : { text: 'Differs from the desired role', tone: 'warn' };
}

function RoleLines({ lines, kind }: { lines: RoleLine[]; kind: 'allow' | 'deny' }) {
  return (
    <ul className={`role-lines role-lines--${kind}`}>
      {lines.map((line) => (
        <li key={line.text}>
          <Icon name={kind === 'allow' ? 'check' : 'x'} size={16} />
          <span>
            {line.text}
            {kind === 'allow' && line.items?.length ? <span className="role-lines__items">{line.items.join(', ')}</span> : null}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** The compiled IAM documents, shown and downloaded only when asked for. */
function RoleJson({ stage, role }: { stage: string; role: CompiledRole }) {
  const [open, setOpen] = useState(false);
  const policy = JSON.stringify(role.inlinePolicy, null, 2);
  const trust = JSON.stringify(role.trustPolicy, null, 2);
  return (
    <div className="role-json">
      <div>
        <Button size="small" variant="ghost" aria-expanded={open} onClick={() => setOpen(!open)} data-testid={`show-role-json-${stage}`}>
          {open ? 'Hide IAM policy JSON' : 'Show IAM policy JSON'}
        </Button>
      </div>
      {open ? (
        <>
          <div className="role-json__bar">
            <p className="acp-small acp-muted">Compiled by Agent Control Plane. It is never edited by hand.</p>
            <span className="acp-row">
              <Button size="small" onClick={() => saveFile(`${role.roleName ?? stage}-policy.json`, `${policy}\n`, 'application/json')}>
                <Icon name="download" size={14} />
                Role policy
              </Button>
              <Button size="small" onClick={() => saveFile(`${role.roleName ?? stage}-trust.json`, `${trust}\n`, 'application/json')}>
                <Icon name="download" size={14} />
                Trust policy
              </Button>
            </span>
          </div>
          <pre tabIndex={0} data-testid={`role-json-${stage}`}>
            {policy}
          </pre>
        </>
      ) : null}
    </div>
  );
}

function PermissionsTab({ agent, reload }: { agent: AgentDetail; reload: () => void }) {
  const s = useSession();
  const view = useAsync(() => api.data<{ sandbox: StageView; production: StageView }>(`/api/v1/agents/${agent.agentId}/permissions`), [agent.agentId]);
  const act = useAction(() => {
    view.reload();
    reload();
  });
  const [adopt, setAdopt] = useState({ stage: 'sandbox', roleArn: '' });
  const [deployer, setDeployer] = useState({ stage: 'sandbox', roleArn: '' });
  const deployers = agent.bindings.filter((b) => b.kind === 'deployer');
  const managed = CONTROL[agent.accessProfile].managed;
  const canApply = s.can('permissions.apply');
  return (
    <div className="acp-stack">
      <section className="acp-card role-intro" data-testid="role-intro">
        <div>
          <ControlValue agent={agent} />
          <p className="acp-small acp-muted">
            {managed
              ? 'Agent Control Plane compiles one role per stage from this agent’s approved models and its permissions document; nobody writes IAM JSON. Creating the role changes AWS. Checking it only looks.'
              : 'This agent is registered only: Agent Control Plane builds no role for it and does not limit what its own role can do. Bind the role it uses so that its requests are recognised. To have its role managed, edit the agent and change how it is controlled.'}
          </p>
        </div>
        <Button disabled={act.busy} onClick={() => act.run(() => api.post(`/api/v1/agents/${agent.agentId}/permissions/reconcile`), 'Checked. Nothing was changed in IAM.')}>
          Check against AWS
        </Button>
      </section>
      {act.message ? <Alert tone="ok">{act.message}</Alert> : null}
      <ActionError error={act.error} />
      {view.loading && !view.data ? <Spinner /> : null}
      {view.error ? <ErrorState error={view.error} /> : null}
      {view.data ? (
        <div className="acp-split">
          {(['sandbox', 'production'] as const).map((stage) => {
            const v = view.data![stage];
            const drift = v.observed?.drift;
            const status = roleStatus(v, managed);
            const role = v.desired;
            const failure = role?.error ? (typeof role.error === 'string' ? role.error : (role.error.message ?? 'The role could not be compiled.')) : undefined;
            const summary = managed && role?.inlinePolicy ? describePolicy(role.inlinePolicy) : undefined;
            return (
              <section className="acp-card role-stage" key={stage} aria-label={`${stage} role`} data-testid={`role-${stage}`}>
                <div className="role-stage__head">
                  <h2>{stage}</h2>
                  <Badge tone={status.tone}>{status.text}</Badge>
                </div>
                {managed && role?.roleName ? (
                  <p className="role-stage__name">
                    <code title={role.roleArn}>{role.roleName}</code>
                  </p>
                ) : null}
                {managed && failure ? (
                  <Alert tone="danger">
                    <p className="acp-small">The role cannot be compiled: {failure}</p>
                  </Alert>
                ) : null}
                {summary ? (
                  <>
                    <h3>What it allows</h3>
                    <RoleLines kind="allow" lines={summary.allows} />
                    {summary.callsModels || summary.modelAccessSuspended ? null : (
                      <p className="acp-small acp-muted">No model: none of this agent’s models is approved for {stage} yet, so the role can call none.</p>
                    )}
                    <h3>What it can never do</h3>
                    <RoleLines kind="deny" lines={summary.denies} />
                    <p className="acp-small acp-muted">
                      {trustText(role?.trustPolicy)} The installation’s permissions boundary caps the role, so a policy added to it in AWS cannot widen it.
                    </p>
                    {role ? <RoleJson stage={stage} role={role} /> : null}
                  </>
                ) : null}
                <dl className="acp-dl">
                  <dt>Bound role</dt>
                  <dd>{v.binding ? <code className="acp-small">{v.binding.roleArn}</code> : 'none'}</dd>
                  {v.binding ? (
                    <>
                      <dt>Binding</dt>
                      <dd>
                        <StatusPill status={v.binding.status} />
                      </dd>
                    </>
                  ) : null}
                  <dt>Last checked</dt>
                  <dd>{v.observed?.lastObservedAt ? relative(v.observed.lastObservedAt) : 'never'}</dd>
                </dl>
                {v.observed?.simulated ? (
                  <Alert tone="warn">
                    <p className="acp-small">Checked by a simulated IAM controller: not evidence of AWS enforcement.</p>
                  </Alert>
                ) : null}
                {drift?.findings.length ? (
                  <ul className="acp-small">
                    {drift.findings.map((f, i) => (
                      <li key={i}>
                        <Badge tone={f.severity === 'critical' ? 'danger' : 'warn'}>{f.severity}</Badge> {f.code}: {f.detail}
                      </li>
                    ))}
                  </ul>
                ) : null}
                {managed && canApply && !failure ? (
                  <div>
                    <Button
                      size="small"
                      variant={status.tone === 'ok' || status.tone === 'info' ? 'default' : 'primary'}
                      disabled={act.busy}
                      onClick={() => act.run(() => api.post(`/api/v1/agents/${agent.agentId}/permissions/apply`, { stage, mode: 'create' }), `${stage} role applied through the scoped IAM controller`)}
                    >
                      {v.observed ? `Update the ${stage} role in AWS` : `Create the ${stage} role in AWS`}
                    </Button>
                  </div>
                ) : null}
              </section>
            );
          })}
        </div>
      ) : null}
      {canApply ? null : (
        <p className="acp-small acp-muted" data-testid="role-needs-admin">
          Creating, updating or binding a role changes AWS access, so it needs the permission to apply permissions (the administrator role).
        </p>
      )}
      {canApply ? (
        <div className="acp-split">
          <section className="acp-card">
            <h3>{managed ? 'Use a role you already have (verify only)' : 'Bind the role this agent uses'}</h3>
            <p className="acp-small acp-muted">Your own roles are observed and verified, never modified.</p>
            <div className="filters">
              <Field label="Stage" htmlFor="ad-stage">
                <select id="ad-stage" className="acp-select" value={adopt.stage} onChange={(e) => setAdopt({ ...adopt, stage: e.target.value })}>
                  <option value="sandbox">sandbox</option>
                  <option value="production">production</option>
                </select>
              </Field>
              <Field label="Role ARN" htmlFor="ad-arn">
                <input id="ad-arn" className="acp-input" value={adopt.roleArn} onChange={(e) => setAdopt({ ...adopt, roleArn: e.target.value.trim() })} />
              </Field>
            </div>
            <Button size="small" disabled={act.busy} onClick={() => act.run(() => api.post(`/api/v1/agents/${agent.agentId}/bindings`, { kind: 'workload', ...adopt }), 'Workload role adopted for verification')}>
              Adopt role
            </Button>
          </section>
          <section className="acp-card">
            <h3>Deployment identities (CI/CD)</h3>
            <Table
              rows={deployers}
              rowKey={(b) => b.bindingId}
              empty={<p className="acp-muted acp-small">No deployment identities bound.</p>}
              columns={[
                { key: 's', header: 'Stage', render: (b) => b.stage },
                { key: 'r', header: 'Role', render: (b) => <code className="acp-small">{b.roleArn}</code> },
                { key: 'st', header: 'Status', render: (b) => <StatusPill status={b.status} /> },
                {
                  key: 'a',
                  header: '',
                  render: (b) =>
                    b.status !== 'revoked' ? (
                      <Button size="small" variant="ghost" onClick={() => act.run(() => api.del(`/api/v1/agents/${agent.agentId}/bindings/${b.bindingId}`), 'Binding revoked')}>
                        Revoke
                      </Button>
                    ) : null,
                },
              ]}
            />
            <div className="filters" style={{ marginTop: 8 }}>
              <Field label="Stage" htmlFor="dp-stage">
                <select id="dp-stage" className="acp-select" value={deployer.stage} onChange={(e) => setDeployer({ ...deployer, stage: e.target.value })}>
                  <option value="sandbox">sandbox</option>
                  <option value="production">production</option>
                </select>
              </Field>
              <Field label="Role ARN" htmlFor="dp-arn">
                <input id="dp-arn" className="acp-input" value={deployer.roleArn} onChange={(e) => setDeployer({ ...deployer, roleArn: e.target.value.trim() })} />
              </Field>
            </div>
            <Button size="small" disabled={act.busy} onClick={() => act.run(() => api.post(`/api/v1/agents/${agent.agentId}/bindings`, { kind: 'deployer', ...deployer }), 'Deployment identity bound')}>
              Bind deployment identity
            </Button>
          </section>
        </div>
      ) : null}
    </div>
  );
}

// ---------------- Policies & audit ----------------

function AuditTab({ agentId }: { agentId: string }) {
  const s = useSession();
  const from = new Date(Date.now() - 29 * 86400000).toISOString().slice(0, 10);
  const { data, error, loading } = useAsync(async () => (s.can('audit.read') ? api.data<AuditEvent[]>(`/api/v1/audit${qs({ agentId, from, limit: 100 })}`) : null), [agentId]);
  if (!s.can('audit.read')) return <EmptyState title="Audit requires the audit.read permission" />;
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
          { key: 'actor', header: 'Actor', render: (e) => <span className="acp-small">{e.actor.type}: {short(e.actor.id, 40)}</span> },
          { key: 'action', header: 'Action', render: (e) => <code className="acp-small">{e.action}</code> },
          { key: 'outcome', header: 'Outcome', render: (e) => <Badge tone={e.outcome === 'success' ? 'ok' : e.outcome === 'denied' ? 'danger' : 'warn'}>{e.outcome}</Badge> },
          { key: 'reason', header: 'Reason', render: (e) => e.reason ?? '—' },
          { key: 'rev', header: 'Policy rev', numeric: true, render: (e) => e.policyRevision ?? '—' },
        ]}
      />
    </div>
  );
}

// ---------------- Suspend dialog ----------------

function SuspendDialog({ agent, onClose, onDone }: { agent: AgentDetail; onClose: () => void; onDone: (notice: string) => void }) {
  const s = useSession();
  const [reason, setReason] = useState('');
  const pending = useAsync(async () => (s.can('approvals.read') ? api.data<ApprovalRecord[]>(`/api/v1/approvals${qs({ agentId: agent.agentId, state: 'pending' })}`) : null), [agent.agentId]);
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
                const r = await api.post<{ notice: string; cancelledApprovals: number }>(`/api/v1/agents/${agent.agentId}/suspend`, { reason });
                onDone(`${r.data.notice} ${r.data.cancelledApprovals} pending approval(s) cancelled.`);
              })
            }
          >
            Suspend now
          </Button>
        </>
      }
    >
      <div className="acp-stack">
        <p>Impact summary:</p>
        <ul>
          <li>Current state: {agent.state.replace(/_/g, ' ')}</li>
          <li>Active production release: {agent.activeVersion ?? 'none'}</li>
          <li>Pending approvals to be cancelled: {pending.data ? pending.data.length : s.can('approvals.read') ? '…' : 'not visible to your role'}</li>
          <li>All new model and tool requests will be denied immediately after the change is committed.</li>
        </ul>
        <Alert tone="warn">
          <p>{SUSPENSION_NOTICE}</p>
        </Alert>
        <Field label="Reason (required)" htmlFor="susp-reason">
          <input id="susp-reason" className="acp-input" value={reason} onChange={(e) => setReason(e.target.value)} />
        </Field>
        <ActionError error={act.error} />
      </div>
    </Dialog>
  );
}

// ---------------- Model circuit breaker ----------------

interface BreakerState {
  stage: 'sandbox' | 'production';
  tripped: boolean;
  reason?: string;
  detail?: string;
  trippedAt?: string;
  iamApplied?: boolean;
}

/**
 * Shown when ACP has suspended an agent stage's model access (a call without a permit, usage above what was
 * reported or permitted, or spend past the budget). Permits are refused and, for ACP-owned roles, IAM denies
 * model invocation until an authorised operator resets it with a reason.
 */
function ModelBreakerNotice({ agentId, onChanged }: { agentId: string; onChanged: () => void }) {
  const s = useSession();
  const state = useAsync(() => api.data<{ sandbox: BreakerState; production: BreakerState }>(`/api/v1/agents/${encodeURIComponent(agentId)}/model-breaker`), [agentId]);
  const [resetting, setResetting] = useState<BreakerState | null>(null);
  const [reason, setReason] = useState('');
  const act = useAction(() => {
    state.reload();
    onChanged();
  });
  const tripped = state.data ? [state.data.production, state.data.sandbox].filter((b) => b.tripped) : [];
  if (!tripped.length) return null;
  return (
    <>
      {tripped.map((b) => (
        <Alert key={b.stage} tone="danger" role="alert">
          <p>
            <strong>Model access suspended ({b.stage}).</strong>{' '}
            {label(b.reason ?? 'violation')}: {b.detail} {b.trippedAt ? `(${dateTime(b.trippedAt)})` : null}
          </p>
          <p className="acp-small">
            New model permits are refused.{' '}
            {b.iamApplied ? 'An IAM deny on model invocation is applied to the workload role.' : 'No IAM deny could be applied (the role is not owned by ACP): investigate the workload directly.'}
          </p>
          {s.can('agents.suspend') ? (
            <Button onClick={() => setResetting(b)} disabled={act.busy}>
              Resume model access…
            </Button>
          ) : null}
        </Alert>
      ))}
      {resetting ? (
        <Dialog
          open
          title={`Resume model access (${resetting.stage})?`}
          onClose={() => setResetting(null)}
          actions={
            <>
              <Button onClick={() => setResetting(null)}>Cancel</Button>
              <Button
                variant="primary"
                disabled={act.busy || reason.trim().length < 3}
                onClick={() =>
                  act.run(async () => {
                    await api.post(`/api/v1/agents/${agentId}/model-breaker/reset`, { stage: resetting.stage, reason });
                    setResetting(null);
                    setReason('');
                  }, 'Model access resumed')
                }
              >
                Resume
              </Button>
            </>
          }
        >
          <div className="acp-stack">
            <p>Only resume after the cause is understood. The reset and your reason are audited.</p>
            <Field label="Reason (required)" htmlFor="breaker-reason">
              <input id="breaker-reason" className="acp-input" value={reason} onChange={(e) => setReason(e.target.value)} />
            </Field>
            <ActionError error={act.error} />
          </div>
        </Dialog>
      ) : null}
    </>
  );
}

// ---------------- Page ----------------

const TABS = [
  { id: 'overview', label: 'Overview' },
  { id: 'runs', label: 'Runs' },
  { id: 'models', label: 'Models & Tools' },
  { id: 'evaluations', label: 'Evaluations' },
  { id: 'value', label: 'Value' },
  { id: 'versions', label: 'Versions' },
  { id: 'permissions', label: 'IAM role' },
  { id: 'audit', label: 'Audit' },
];

export function AgentDetailPage() {
  const { id = '' } = useParams();
  const s = useSession();
  const [params] = useSearchParams();
  // A link can open a section directly, for example straight after an agent is added.
  const [tab, setTab] = useState(() => (TABS.some((t) => t.id === params.get('tab')) ? params.get('tab')! : 'overview'));
  const [suspendOpen, setSuspendOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [notice, setNotice] = useState<string>();
  const agent = useAsync(() => api.data<AgentDetail>(`/api/v1/agents/${encodeURIComponent(id)}`), [id]);
  const versions = useAsync(() => api.data<ReleaseVersion[]>(`/api/v1/agents/${encodeURIComponent(id)}/versions`), [id]);
  const canReadConfig = s.can('config.read');
  const toolCatalogue = useAsync(async () => (canReadConfig ? api.data<Array<{ id: string; approval?: unknown }>>('/api/v1/tools') : []), [canReadConfig]);
  const approvalTools = useMemo(() => new Set((toolCatalogue.data ?? []).filter((t) => t.approval).map((t) => t.id)), [toolCatalogue.data]);
  const stats = useAgentStats();
  const act = useAction(() => agent.reload());
  const reloadAll = () => {
    agent.reload();
    versions.reload();
  };
  if (agent.loading && !agent.data) return <Spinner label="Loading agent" />;
  if (agent.error) return <ErrorState error={agent.error} onRetry={agent.reload} />;
  const a = agent.data!;
  const tabs = TABS.filter((t) => (t.id === 'permissions' ? s.can('permissions.read') : t.id === 'runs' ? s.can('runs.read') : true));
  const canSuspend = s.can('agents.suspend');
  const canRetire = s.can('agents.retire') && a.state !== 'retired';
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
          approvalTools={approvalTools}
          note={a.suspendedReason ? <p className="agent-card__sub">Suspended: {a.suspendedReason}</p> : null}
          actions={
            canSuspend || canRetire ? (
              <>
                {canSuspend && a.state !== 'suspended' && a.state !== 'retired' ? (
                  <Button variant="danger" onClick={() => setSuspendOpen(true)}>
                    Suspend
                  </Button>
                ) : null}
                {canSuspend && a.state === 'suspended' ? (
                  <Button variant="primary" disabled={act.busy} onClick={() => act.run(() => api.post(`/api/v1/agents/${a.agentId}/resume`), 'Agent resumed after revalidation')}>
                    Resume (revalidate)
                  </Button>
                ) : null}
                {canRetire ? (
                  <Button
                    disabled={act.busy}
                    onClick={() => {
                      if (window.confirm(`Retire ${a.name}? Historical metrics are retained; the agent can no longer run.`)) act.run(() => api.post(`/api/v1/agents/${a.agentId}/retire`), 'Agent retired');
                    }}
                  >
                    Retire
                  </Button>
                ) : null}
              </>
            ) : undefined
          }
          footer={
            <div className="acp-row acp-row--between">
              <span className="acp-small acp-muted">Last run {relative(a.lastRunAt)}</span>
              <span className="acp-row">
                {s.can('agents.write') && a.state !== 'retired' ? (
                  <Button size="small" onClick={() => setEditOpen(true)}>
                    <Icon name="edit" size={14} />
                    Edit agent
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
          <ModelBreakerNotice agentId={a.agentId} onChanged={reloadAll} />
          {act.message ? <Alert tone="ok">{act.message}</Alert> : null}
          <ActionError error={act.error} />
          <div>
            <Tabs label="Agent sections" tabs={tabs} active={tab} onChange={setTab} />
            <TabPanel id={tab}>
              {tab === 'overview' ? <OverviewTab agent={a} /> : null}
              {tab === 'runs' ? <RunsTab agentId={a.agentId} /> : null}
              {tab === 'models' ? <ModelsToolsTab agent={a} /> : null}
              {tab === 'evaluations' ? <EvaluationsTab versions={versions.data ?? []} /> : null}
              {tab === 'value' ? <ValueTab agentId={a.agentId} /> : null}
              {tab === 'versions' ? (versions.error ? <ErrorState error={versions.error} /> : <VersionsTab agent={a} versions={versions.data ?? []} reload={reloadAll} />) : null}
              {tab === 'permissions' ? <PermissionsTab agent={a} reload={agent.reload} /> : null}
              {tab === 'audit' ? <AuditTab agentId={a.agentId} /> : null}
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
            act.setMessage('Draft card saved');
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
            setNotice(n);
            agent.reload();
          }}
        />
      ) : null}
    </div>
  );
}
