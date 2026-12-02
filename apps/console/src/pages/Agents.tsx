// SPDX-License-Identifier: Apache-2.0
import { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { AGENT_STATES, COVERAGE_LEVELS, type AgentDetail, type AgentSummary } from '@acp/contracts';
import { Alert, Badge, Button, Dialog, EmptyState, ErrorState, Field, Spinner, StatusPill, Table, useAsync } from '@acp/ui';
import { api, issuesOf, qs } from '../api';
import { useSession } from '../session';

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
runtime:
  provider: aws
  service: lambda
  managedByACP: false
accessProfile: iam-managed
modelRefs: [demo-model]
toolRefs: [fixture-invoices]
budgetRef: standard-agent
evaluationRef: invoice-review-basic
---
# My Agent

## Purpose
Describe what this agent does.

## Limitations
List what it must not do.
`;

export function IssueList({ issues }: { issues: Array<{ path: string; message: string; severity?: string }> }) {
  if (!issues.length) return null;
  return (
    <div className="acp-table-wrap">
      <table className="acp-table" data-testid="validation-issues">
        <caption>Validation issues</caption>
        <thead>
          <tr>
            <th scope="col">Field path</th>
            <th scope="col">Severity</th>
            <th scope="col">Message</th>
          </tr>
        </thead>
        <tbody>
          {issues.map((i, n) => (
            <tr key={n}>
              <td>
                <code>{i.path}</code>
              </td>
              <td>
                <Badge tone={i.severity === 'warning' ? 'warn' : 'danger'}>{i.severity ?? 'error'}</Badge>
              </td>
              <td>{i.message}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function RegisterDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [markdown, setMarkdown] = useState(AGENT_CARD_TEMPLATE);
  const [error, setError] = useState<unknown>();
  const [busy, setBusy] = useState(false);
  const navigate = useNavigate();
  const submit = async () => {
    setBusy(true);
    setError(undefined);
    try {
      const r = await api.post<AgentDetail>('/api/v1/agents', { markdown });
      onClose();
      navigate(`/agents/${r.data.agentId}`);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open={open}
      title="Register agent from Agent Card"
      onClose={onClose}
      actions={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" onClick={submit} disabled={busy}>
            {busy ? 'Registering…' : 'Register draft agent'}
          </Button>
        </>
      }
    >
      <p className="acp-muted acp-small">
        Registration records the Agent Card as a draft. It grants no permissions and deploys nothing: agents run in your own, independently deployed workloads.
      </p>
      <Field label="Agent Card (Markdown with YAML front matter)" htmlFor="card-md">
        <textarea id="card-md" className="acp-textarea" value={markdown} onChange={(e) => setMarkdown(e.target.value)} spellCheck={false} />
      </Field>
      {error ? (
        <div className="acp-stack" style={{ marginTop: 12 }}>
          <ErrorState error={error} />
          <IssueList issues={issuesOf(error)} />
        </div>
      ) : null}
    </Dialog>
  );
}

export function AgentsPage() {
  const s = useSession();
  const [params, setParams] = useSearchParams();
  const [registerOpen, setRegisterOpen] = useState(false);
  const filters = {
    search: params.get('search') ?? '',
    state: params.get('state') ?? '',
    businessUnitId: params.get('businessUnitId') ?? '',
    owner: params.get('owner') ?? '',
    model: params.get('model') ?? '',
    coverage: params.get('coverage') ?? '',
  };
  const query = qs({ ...filters, limit: 200 });
  const { data, error, loading, reload } = useAsync(() => api.get<AgentSummary[]>(`/api/v1/agents${query}`), [query]);
  const set = (k: string, v: string) => {
    const next = new URLSearchParams(params);
    if (v) next.set(k, v);
    else next.delete(k);
    setParams(next, { replace: true });
  };
  return (
    <div className="acp-stack">
      <div className="page-head">
        <div>
          <h1>Agents</h1>
          <p className="acp-muted">Registry of agents you are permitted to see. Coverage reflects evidence, not registration alone.</p>
        </div>
        {s.can('agents.write') ? (
          <Button variant="primary" onClick={() => setRegisterOpen(true)}>
            Register agent
          </Button>
        ) : null}
      </div>
      <form className="filters" role="search" onSubmit={(e) => e.preventDefault()}>
        <Field label="Search" htmlFor="f-search">
          <input id="f-search" className="acp-input" value={filters.search} onChange={(e) => set('search', e.target.value)} placeholder="Name or ID" />
        </Field>
        <Field label="Status" htmlFor="f-state">
          <select id="f-state" className="acp-select" value={filters.state} onChange={(e) => set('state', e.target.value)}>
            <option value="">Any</option>
            {AGENT_STATES.map((x) => (
              <option key={x} value={x}>
                {x.replace(/_/g, ' ')}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Business unit" htmlFor="f-unit">
          <input id="f-unit" className="acp-input" value={filters.businessUnitId} onChange={(e) => set('businessUnitId', e.target.value)} />
        </Field>
        <Field label="Owner" htmlFor="f-owner">
          <input id="f-owner" className="acp-input" value={filters.owner} onChange={(e) => set('owner', e.target.value)} />
        </Field>
        <Field label="Model" htmlFor="f-model">
          <input id="f-model" className="acp-input" value={filters.model} onChange={(e) => set('model', e.target.value)} />
        </Field>
        <Field label="Coverage" htmlFor="f-cov">
          <select id="f-cov" className="acp-select" value={filters.coverage} onChange={(e) => set('coverage', e.target.value)}>
            <option value="">Any</option>
            {COVERAGE_LEVELS.map((x) => (
              <option key={x} value={x}>
                {x}
              </option>
            ))}
          </select>
        </Field>
      </form>
      {loading && !data ? <Spinner label="Loading agents" /> : null}
      {error ? <ErrorState error={error} onRetry={reload} /> : null}
      {data ? (
        <Table
          caption={`${data.meta?.total ?? data.data.length} agents`}
          rows={data.data}
          rowKey={(a) => a.agentId}
          empty={
            <EmptyState title="No agents match" action={s.can('agents.write') ? <Button onClick={() => setRegisterOpen(true)}>Register your first agent</Button> : undefined}>
              A fresh installation has no registered agents. Register an Agent Card, bind sandbox and production workload roles, then release through review.
            </EmptyState>
          }
          columns={[
            {
              key: 'name',
              header: 'Agent',
              render: (a) => (
                <>
                  <Link to={`/agents/${a.agentId}`}>{a.name}</Link>
                  <div className="acp-small acp-muted">{a.agentId}</div>
                </>
              ),
            },
            { key: 'unit', header: 'Business unit', render: (a) => a.businessUnitId },
            { key: 'state', header: 'Status', render: (a) => <StatusPill status={a.state} /> },
            { key: 'coverage', header: 'Control coverage', render: (a) => <StatusPill status={a.coverage.overall} /> },
            { key: 'risk', header: 'Risk', render: (a) => a.risk },
            {
              key: 'owners',
              header: 'Owners',
              render: (a) => (
                <span className="acp-small">
                  {a.businessOwnerUserId ?? <Badge tone="warn">no business owner</Badge>} / {a.technicalOwnerUserId ?? <Badge tone="warn">no technical owner</Badge>}
                </span>
              ),
            },
            { key: 'release', header: 'Active release', render: (a) => a.activeVersion ?? <span className="acp-muted">none</span> },
          ]}
        />
      ) : null}
      {registerOpen ? <RegisterDialog open onClose={() => setRegisterOpen(false)} /> : null}
      {!s.can('agents.write') ? (
        <Alert tone="info">
          <p className="acp-small">Your role can view the registry but not register agents.</p>
        </Alert>
      ) : null}
    </div>
  );
}
