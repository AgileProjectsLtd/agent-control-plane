// SPDX-License-Identifier: Apache-2.0
import { useEffect } from 'react';
import { Link } from 'react-router-dom';
import type { AgentSummary, ApprovalRecord, ReleaseVersion, RunRecord } from '@acp/contracts';
import { Alert, EmptyState, ErrorState, Spinner, StatusPill, Table, useAsync } from '@acp/ui';
import { api, qs } from '../api';
import { useAgentNames } from '../components/agentNames';
import { dateTime, relative, short } from '../format';
import { useSession } from '../session';

const QUEUE_STATES = new Set(['draft', 'tested', 'submitted', 'approved']);

export function ReleasesPage() {
  const names = useAgentNames();
  const s = useSession();
  const data = useAsync(async () => {
    const agents = (await api.data<AgentSummary[]>(`/api/v1/agents${qs({ limit: 200 })}`)).filter((a) => a.state !== 'retired');
    const versions = (
      await Promise.all(agents.map(async (a) => (await api.data<ReleaseVersion[]>(`/api/v1/agents/${a.agentId}/versions`)).map((v) => ({ agent: a, v }))))
    ).flat();
    const runs = s.can('runs.read')
      ? (
          await Promise.all(
            agents.flatMap((a) =>
              (['sandbox', 'production'] as const).map(async (stage) =>
                (await api.data<RunRecord[]>(`/api/v1/agents/${a.agentId}/runs${qs({ stage, limit: 20 })}`).catch(() => [] as RunRecord[])).filter((r) => r.status === 'running'),
              ),
            ),
          )
        ).flat()
      : [];
    const approvals = s.can('approvals.read') ? await api.data<ApprovalRecord[]>('/api/v1/approvals?state=pending').catch(() => [] as ApprovalRecord[]) : [];
    return { agents, versions, runs, approvals };
  }, []);
  // Poll for live run/approval state without requiring a page refresh.
  useEffect(() => {
    const t = setInterval(data.reload, 15000);
    return () => clearInterval(t);
  }, [data.reload]);
  const d = data.data;
  return (
    <div className="acp-stack">
      <div className="page-head">
        <div>
          <h1>Sandbox &amp; Releases</h1>
        </div>
      </div>
      <Alert tone="info">
        <p className="acp-small">
          Sandbox is a governance stage. Your external pipeline deploys and runs candidates under separate sandbox identities; Agent Control Plane records test requests, evaluation evidence and approvals. There is no “run” button: ACP never launches agent code.
        </p>
      </Alert>
      {data.loading && !d ? <Spinner label="Loading release workspace" /> : null}
      {data.error ? <ErrorState error={data.error} onRetry={data.reload} /> : null}
      {d ? (
        <>
          <Table
            caption="Release queue"
            rows={d.versions.filter((x) => QUEUE_STATES.has(x.v.state)).sort((a, b) => b.v.createdAt.localeCompare(a.v.createdAt))}
            rowKey={(x) => x.v.releaseId}
            empty={<EmptyState title="No candidates in progress" />}
            columns={[
              { key: 'agent', header: 'Agent', render: (x) => <Link to={`/agents/${x.agent.agentId}`}>{x.agent.name}</Link> },
              { key: 'v', header: 'Version', render: (x) => x.v.version },
              { key: 'state', header: 'State', render: (x) => <StatusPill status={x.v.state} /> },
              { key: 'eval', header: 'Evaluations', render: (x) => `${x.v.evaluations.filter((e) => e.accepted).length} accepted / ${x.v.evaluations.length}` },
              { key: 'active', header: 'Active production', render: (x) => x.agent.activeVersion ?? '—' },
              { key: 'created', header: 'Created', render: (x) => dateTime(x.v.createdAt) },
            ]}
          />
          <Table
            caption="Recent release changes"
            rows={d.versions.filter((x) => x.v.state === 'active' || x.v.state === 'superseded' || x.v.state === 'rejected').sort((a, b) => (b.v.activeFrom ?? b.v.createdAt).localeCompare(a.v.activeFrom ?? a.v.createdAt)).slice(0, 20)}
            rowKey={(x) => x.v.releaseId}
            empty={<p className="acp-muted acp-small">No activated releases yet.</p>}
            columns={[
              { key: 'agent', header: 'Agent', render: (x) => <Link to={`/agents/${x.agent.agentId}`}>{x.agent.name}</Link> },
              { key: 'v', header: 'Version', render: (x) => x.v.version },
              { key: 'state', header: 'State', render: (x) => <StatusPill status={x.v.state} /> },
              { key: 'from', header: 'Active from', render: (x) => dateTime(x.v.activeFrom) },
            ]}
          />
          {s.can('approvals.read') ? (
            <Table
              caption="Pending approvals"
              rows={d.approvals}
              rowKey={(a) => a.approvalId}
              empty={<p className="acp-muted acp-small">No pending approvals.</p>}
              columns={[
                { key: 'id', header: 'Approval', render: (a) => <Link to={`/approvals/${a.approvalId}`}>{short(a.approvalId, 16)}</Link> },
                { key: 'agent', header: 'Agent', render: (a) => a.agentName ?? a.agentId },
                { key: 'tool', header: 'Tool', render: (a) => a.toolId },
                { key: 'exp', header: 'Expires', render: (a) => relative(a.expiresAt) },
              ]}
            />
          ) : null}
          {s.can('runs.read') ? (
            <Table
              caption="Active runs (reported by external workloads)"
              rows={d.runs}
              rowKey={(r) => r.runId}
              empty={<p className="acp-muted acp-small">No runs currently reported as running.</p>}
              columns={[
                { key: 'id', header: 'Run', render: (r) => <Link to={`/runs/${r.runId}`}>{short(r.runId, 18)}</Link> },
                { key: 'agent', header: 'Agent', render: (r) => <Link to={`/agents/${r.agentId}`}>{names.get(r.agentId) ?? r.agentId}</Link> },
                { key: 'stage', header: 'Stage', render: (r) => r.stage },
                { key: 'hb', header: 'Last heartbeat', render: (r) => relative(r.lastHeartbeatAt) },
                { key: 'calls', header: 'Model / tool calls', numeric: true, render: (r) => `${r.modelCalls} / ${r.toolCalls}` },
              ]}
            />
          ) : null}
        </>
      ) : null}
    </div>
  );
}
