// SPDX-License-Identifier: Apache-2.0
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import type { ApprovalRecord } from '@acp/contracts';
import { Alert, Badge, Button, EmptyState, ErrorState, Field, Spinner, StatusPill, Table, dataRefresh, useAsync } from '@acp/ui';
import { api, qs } from '../api';
import { dateTime, relative, short } from '../format';
import { useSession } from '../session';

interface ApprovalDetail extends ApprovalRecord {
  canDecide: boolean;
  currentlyPermitted: { ok: boolean; reason?: string } | null;
}

function ApprovalPanel({ id, onDone }: { id: string; onDone: () => void }) {
  const s = useSession();
  const { data, error, loading, reload } = useAsync(() => api.data<ApprovalDetail>(`/api/v1/approvals/${encodeURIComponent(id)}`), [id]);
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<unknown>();
  const [done, setDone] = useState<string>();
  if (loading && !data) return <Spinner label="Loading approval" />;
  if (error) return <ErrorState error={error} onRetry={reload} />;
  const a = data!;
  const decide = async (decision: 'approve' | 'reject') => {
    setBusy(true);
    setActionError(undefined);
    try {
      const r = await api.post<ApprovalRecord>(`/api/v1/approvals/${a.approvalId}/decision`, { decision, payloadHash: a.payloadHash, comment: comment || undefined });
      setDone(`Decision recorded: ${r.data.state}${r.data.dispatch?.status ? ` (dispatch ${r.data.dispatch.status})` : ''}`);
      reload();
      onDone();
      void dataRefresh.emit(); // the count of waiting approvals in the navigation follows the decision at once
    } catch (e) {
      setActionError(e);
      reload();
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="acp-card" aria-label="Approval detail">
      <div className="acp-row acp-row--between">
        <h2>Requested action</h2>
        <StatusPill status={a.state} />
      </div>
      <dl className="acp-dl">
        <dt>Agent</dt>
        <dd>
          <Link to={`/agents/${a.agentId}`}>{a.agentName ?? a.agentId}</Link> ({a.stage})
        </dd>
        <dt>Release</dt>
        <dd>
          <code className="acp-small">{a.releaseId}</code>
        </dd>
        <dt>Run</dt>
        <dd>
          <Link to={`/runs/${a.runId}`}>{short(a.runId, 20)}</Link>
        </dd>
        <dt>Tool</dt>
        <dd>
          <code>{a.toolId}</code> · adapter {a.adapter} v{a.adapterVersion} · capability {a.capability}
        </dd>
        <dt>Required approver</dt>
        <dd>{a.requiredApproverRole}</dd>
        <dt>Policy</dt>
        <dd>
          revision {a.policyRevision} · {a.matchedRuleIds.join(', ')}
        </dd>
        <dt>Requested</dt>
        <dd>{dateTime(a.createdAt)}</dd>
        <dt>Expires</dt>
        <dd>
          {dateTime(a.expiresAt)} ({relative(a.expiresAt)})
        </dd>
        <dt>Payload hash</dt>
        <dd>
          <code className="acp-small">{a.payloadHash}</code>
        </dd>
      </dl>
      <h3 style={{ marginTop: 12 }}>Exact action content</h3>
      {a.payload ? (
        <div className="acp-table-wrap" data-testid="approval-payload">
          <table className="acp-table">
            <tbody>
              {Object.entries(a.payload).map(([k, v]) => (
                <tr key={k}>
                  <th scope="row">{k}</th>
                  <td style={{ whiteSpace: 'pre-wrap' }}>{typeof v === 'string' ? v : JSON.stringify(v, null, 2)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="acp-muted">The payload is visible only to the designated approver role.</p>
      )}
      {a.currentlyPermitted && !a.currentlyPermitted.ok ? (
        <Alert tone="danger">
          <p>This action is no longer permitted ({a.currentlyPermitted.reason}). It cannot be approved; an approval never overrides a deny.</p>
        </Alert>
      ) : null}
      {a.decision ? (
        <p className="acp-small">
          {a.decision.decision} by {a.decision.by} at {dateTime(a.decision.at)}
          {a.decision.comment ? ` — “${a.decision.comment}”` : ''}
        </p>
      ) : null}
      {a.dispatch?.status ? <p className="acp-small">Dispatch: {a.dispatch.status}{a.dispatch.reason ? ` (${a.dispatch.reason})` : ''}</p> : null}
      {done ? (
        <Alert tone="ok" role="status">
          {done}
        </Alert>
      ) : null}
      {actionError ? <ErrorState error={actionError} /> : null}
      {a.canDecide && s.can('approvals.decide') ? (
        <div className="acp-stack" style={{ marginTop: 12 }}>
          <Field label="Comment (optional)" htmlFor="ap-comment">
            <input id="ap-comment" className="acp-input" value={comment} onChange={(e) => setComment(e.target.value)} />
          </Field>
          <div className="acp-row">
            <Button variant="primary" disabled={busy} onClick={() => decide('approve')}>
              Approve exact action
            </Button>
            <Button variant="danger" disabled={busy} onClick={() => decide('reject')}>
              Reject
            </Button>
          </div>
          <p className="acp-small acp-muted">Your decision binds this exact payload hash. Any content change requires a new request. Approval is single-use.</p>
        </div>
      ) : null}
    </section>
  );
}

export function ApprovalsPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [state, setState] = useState('pending');
  const list = useAsync(() => api.data<ApprovalRecord[]>(`/api/v1/approvals${qs({ state, limit: 200 })}`), [state]);
  return (
    <div className="acp-stack">
      <div className="page-head">
        <div>
          <h1>Approvals</h1>
        </div>
        <Field label="State" htmlFor="ap-state">
          <select id="ap-state" className="acp-select" value={state} onChange={(e) => setState(e.target.value)}>
            {['pending', 'approved', 'rejected', 'expired', 'cancelled', 'dispatched', 'outcome_unknown'].map((x) => (
              <option key={x} value={x}>
                {x.replace('_', ' ')}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <div className="acp-split">
        <div>
          {list.loading && !list.data ? <Spinner /> : null}
          {list.error ? <ErrorState error={list.error} onRetry={list.reload} /> : null}
          {list.data ? (
            <Table
              rows={list.data}
              rowKey={(a) => a.approvalId}
              empty={<EmptyState title={`No ${state.replace('_', ' ')} approvals`} />}
              columns={[
                {
                  key: 'id',
                  header: 'Request',
                  render: (a) => (
                    <Link to={`/approvals/${a.approvalId}`} aria-current={a.approvalId === id ? 'true' : undefined}>
                      {a.toolId} · {a.agentName ?? a.agentId}
                    </Link>
                  ),
                },
                { key: 'stage', header: 'Stage', render: (a) => a.stage },
                { key: 'state', header: 'State', render: (a) => <StatusPill status={a.state} /> },
                { key: 'role', header: 'Approver', render: (a) => <Badge>{a.requiredApproverRole}</Badge> },
                { key: 'exp', header: 'Expires', render: (a) => relative(a.expiresAt) },
              ]}
            />
          ) : null}
        </div>
        <div>{id ? <ApprovalPanel id={id} onDone={list.reload} key={id} /> : <EmptyState title="Select a request to review the exact action" />}</div>
      </div>
      {id ? (
        <Button variant="ghost" onClick={() => navigate('/approvals')}>
          Close detail
        </Button>
      ) : null}
    </div>
  );
}
