// SPDX-License-Identifier: Apache-2.0
import { Link, useParams } from 'react-router-dom';
import type { ActionRecord, RunRecord } from '@acp/contracts';
import { Alert, Badge, EmptyState, ErrorState, Spinner, StatusPill, Table, useAsync } from '@acp/ui';
import { api } from '../api';
import { dateTime, label, usd } from '../format';

interface RunDetail {
  run: RunRecord;
  actions: ActionRecord[];
  events: Array<{ eventId: string; type: string; at: string; attributes?: Record<string, unknown>; selfReported: boolean }>;
  outcomes: Array<{ outcomeId: string; type: string; success: boolean; source: string; reportedAt: string }>;
}

export function RunDetailPage() {
  const { id = '' } = useParams();
  const { data, error, loading, reload } = useAsync(() => api.data<RunDetail>(`/api/v1/runs/${encodeURIComponent(id)}`), [id]);
  if (loading && !data) return <Spinner label="Loading run" />;
  if (error) return <ErrorState error={error} onRetry={reload} />;
  const { run, actions, events, outcomes } = data!;
  return (
    <div className="acp-stack">
      <div className="page-head">
        <div>
          <div className="acp-small acp-muted">
            <Link to={`/agents/${run.agentId}`}>{run.agentId}</Link> / run
          </div>
          <h1>Run {run.runId}</h1>
          <div className="acp-row">
            <StatusPill status={run.status} /> <span className="acp-small">{run.stage}</span>
            <span className="acp-small">release {run.releaseId}</span>
          </div>
        </div>
      </div>
      <Alert tone="info">
        <p className="acp-small">
          Run status is reported by the external workload ({run.selfReportedStatus ? 'self-reported' : 'no completion reported'}). Gateway actions below were observed by Agent Control Plane. An “unknown” status means telemetry went stale; ACP does not assert the external process stopped.
        </p>
      </Alert>
      <section className="acp-card">
        <dl className="acp-dl">
          <dt>Started</dt>
          <dd>{dateTime(run.startedAt)}</dd>
          <dt>Last heartbeat</dt>
          <dd>{dateTime(run.lastHeartbeatAt)}</dd>
          <dt>Completed</dt>
          <dd>{dateTime(run.completedAt)}</dd>
          <dt>Functional status</dt>
          <dd>{run.functionalStatus ?? '—'}</dd>
          <dt>Tokens</dt>
          <dd>{run.totalTokens.toLocaleString()}</dd>
          <dt>Cost (estimate)</dt>
          <dd>
            {usd(run.costMicroUsd)} {run.costIncomplete ? <Badge tone="warn">incomplete</Badge> : null}
          </dd>
          <dt>Interventions</dt>
          <dd>{run.interventions}</dd>
        </dl>
      </section>
      <Table
        caption="Action trace (decisions, permits and reported usage)"
        rows={actions}
        rowKey={(a) => a.actionId}
        empty={<EmptyState title="No controlled actions" />}
        columns={[
          { key: 'at', header: 'When', render: (a) => dateTime(a.createdAt) },
          { key: 'type', header: 'Type', render: (a) => a.type },
          { key: 'target', header: 'Target', render: (a) => <code>{a.target}</code> },
          { key: 'decision', header: 'Decision', render: (a) => label(a.decision) },
          { key: 'status', header: 'Status', render: (a) => <StatusPill status={a.status} /> },
          { key: 'reason', header: 'Reason', render: (a) => a.reason ?? '—' },
          { key: 'rules', header: 'Matched rules', render: (a) => <span className="acp-small">{a.matchedRuleIds.join(', ') || '—'}</span> },
          { key: 'rev', header: 'Policy rev', numeric: true, render: (a) => a.policyRevision },
          {
            key: 'usage',
            header: 'Usage',
            render: (a) =>
              a.usage ? (
                <span className="acp-small">
                  {a.usage.inputTokens}+{a.usage.outputTokens} tok · {usd(a.usage.costMicroUsd)} · {a.usage.tokensSource}
                </span>
              ) : a.approvalId ? (
                <Link to={`/approvals/${a.approvalId}`}>approval</Link>
              ) : (
                '—'
              ),
          },
        ]}
      />
      <div className="acp-split">
        <Table
          caption="Self-reported telemetry events"
          rows={events}
          rowKey={(e) => e.eventId}
          empty={<p className="acp-muted acp-small">No telemetry events.</p>}
          columns={[
            { key: 'id', header: 'Event', render: (e) => e.eventId },
            { key: 'type', header: 'Type', render: (e) => e.type },
            { key: 'at', header: 'At', render: (e) => e.at },
          ]}
        />
        <Table
          caption="Reported business outcomes (self-reported)"
          rows={outcomes}
          rowKey={(o) => o.outcomeId}
          empty={<p className="acp-muted acp-small">No outcomes reported.</p>}
          columns={[
            { key: 'id', header: 'Outcome', render: (o) => o.outcomeId },
            { key: 'type', header: 'Type', render: (o) => o.type },
            { key: 's', header: 'Success', render: (o) => (o.success ? <Badge tone="ok">yes</Badge> : <Badge tone="danger">no</Badge>) },
          ]}
        />
      </div>
    </div>
  );
}
