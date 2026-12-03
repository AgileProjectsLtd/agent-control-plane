// SPDX-License-Identifier: Apache-2.0
import { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { AGENT_STATES, COVERAGE_LEVELS, RISK_LEVELS, type AgentDetail, type AgentSummary } from '@acp/contracts';
import { Badge, Button, Dialog, EmptyState, ErrorState, Field, Icon, Spinner, StatusPill, Table, useAsync } from '@acp/ui';
import { api, issuesOf, qs } from '../api';
import { AgentCard, personName, useAgentStats } from '../components/AgentCard';
import { SortControl, ViewSwitch, sortRows, useView, type SortOption, type SortState } from '../components/view';
import { metric, title } from '../format';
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
      <p className="acp-muted acp-small">Saved as a draft. It grants no permissions and deploys nothing.</p>
      <Field label="Agent Card (Markdown with YAML front matter)" htmlFor="card-md">
        <textarea id="card-md" className="acp-textarea" value={markdown} onChange={(e) => setMarkdown(e.target.value)} spellCheck={false} />
      </Field>
      {error ? (
        <div className="acp-stack signin__list">
          <ErrorState error={error} />
          <IssueList issues={issuesOf(error)} />
        </div>
      ) : null}
    </Dialog>
  );
}

const RISK_RANK: Record<string, number> = Object.fromEntries(RISK_LEVELS.map((r, i) => [r, i]));
const URL_FILTERS = [
  { key: 'businessUnitId', label: 'Business unit' },
  { key: 'owner', label: 'Owner' },
  { key: 'model', label: 'Model' },
] as const;

export function AgentsPage() {
  const s = useSession();
  const [params, setParams] = useSearchParams();
  const [registerOpen, setRegisterOpen] = useState(false);
  const [view, setView] = useView('acp.agents.view');
  const [sort, setSort] = useState<SortState>({ key: 'name', dir: 'asc' });
  const stats = useAgentStats();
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
  const stat = (k: 'runs' | 'spend' | 'value') => (a: AgentSummary) => stats?.get(a.agentId)?.[k]?.value;
  const sorts: Array<SortOption<AgentSummary>> = [
    { id: 'name', label: 'Name', value: (a) => a.name },
    { id: 'state', label: 'Status', value: (a) => a.state },
    { id: 'risk', label: 'Risk', value: (a) => RISK_RANK[a.risk], numeric: true },
    { id: 'unit', label: 'Business unit', value: (a) => a.businessUnitId },
    ...(stats === null
      ? []
      : [
          { id: 'runs', label: 'Runs', value: stat('runs'), numeric: true },
          { id: 'spend', label: 'Model spend', value: stat('spend'), numeric: true },
          { id: 'value', label: 'Validated value', value: stat('value'), numeric: true },
        ]),
  ];
  const by = (id: string) => sorts.find((o) => o.id === id)?.value;
  const rows = data?.data ?? [];
  const cards = sortRows(rows, sorts, sort);
  const total = Number(data?.meta?.total ?? rows.length);
  const empty = (
    <EmptyState title="No agents match" action={s.can('agents.write') ? <Button onClick={() => setRegisterOpen(true)}>Register your first agent</Button> : undefined}>
      Register an Agent Card, bind its workload roles, then release through review.
    </EmptyState>
  );
  return (
    <div>
      <div className="page-head">
        <h1>
          Agents {data ? <span className="count-pill">{total}</span> : null}
        </h1>
        {s.can('agents.write') ? (
          <Button variant="primary" onClick={() => setRegisterOpen(true)}>
            <Icon name="plus" size={16} />
            Register agent
          </Button>
        ) : null}
      </div>
      <form className="toolbar" role="search" onSubmit={(e) => e.preventDefault()}>
        <div className="toolbar__grow">
          <Icon name="search" size={16} />
          <input className="acp-input" aria-label="Search agents" value={filters.search} onChange={(e) => set('search', e.target.value)} placeholder="Search by name or ID" />
        </div>
        <select className="acp-select" aria-label="Status" value={filters.state} onChange={(e) => set('state', e.target.value)}>
          <option value="">Any status</option>
          {AGENT_STATES.map((x) => (
            <option key={x} value={x}>
              {x.replace(/_/g, ' ')}
            </option>
          ))}
        </select>
        <select className="acp-select" aria-label="Coverage" value={filters.coverage} onChange={(e) => set('coverage', e.target.value)}>
          <option value="">Any coverage</option>
          {COVERAGE_LEVELS.map((x) => (
            <option key={x} value={x}>
              {x}
            </option>
          ))}
        </select>
        {URL_FILTERS.filter((f) => filters[f.key]).map((f) => (
          <Button key={f.key} size="small" onClick={() => set(f.key, '')} title="Remove this filter">
            {f.label}: {filters[f.key]}
            <Icon name="x" size={14} />
          </Button>
        ))}
        <div className="toolbar__end">
          {view === 'cards' ? <SortControl label="Sort agents by" options={sorts} sort={sort} onChange={setSort} testId="agent-sort" /> : null}
          <ViewSwitch view={view} onChange={setView} />
        </div>
      </form>
      {loading && !data ? <Spinner label="Loading agents" /> : null}
      {error ? <ErrorState error={error} onRetry={reload} /> : null}
      {data && rows.length === 0 ? empty : null}
      {data && rows.length > 0 && view === 'cards' ? (
        <div className="agent-grid" data-testid="agent-grid">
          {cards.map((a) => (
            <AgentCard key={a.agentId} agent={a} stats={stats === null ? null : stats.get(a.agentId)} />
          ))}
        </div>
      ) : null}
      {data && rows.length > 0 && view === 'list' ? (
        <Table
          nowrap
          rows={rows}
          rowKey={(a) => a.agentId}
          defaultSort={{ key: 'name', dir: 'asc' }}
          columns={[
            {
              key: 'name',
              header: 'Agent',
              sortValue: by('name'),
              render: (a) => (
                <>
                  <Link to={`/agents/${a.agentId}`}>
                    <strong>{a.name}</strong>
                  </Link>
                  <div className="acp-small acp-muted">{a.agentId}</div>
                </>
              ),
            },
            { key: 'unit', header: 'Business unit', sortValue: by('unit'), render: (a) => title(a.businessUnitId) },
            { key: 'state', header: 'Status', sortValue: by('state'), render: (a) => <StatusPill status={a.state} /> },
            { key: 'coverage', header: 'Coverage', sortValue: (a) => a.coverage.overall, render: (a) => <StatusPill status={a.coverage.overall} /> },
            { key: 'risk', header: 'Risk', sortValue: by('risk'), render: (a) => title(a.risk) },
            {
              key: 'owners',
              header: 'Owners',
              sortValue: (a) => a.businessOwnerUserId,
              render: (a) => (
                <span className="acp-small">
                  {a.businessOwnerUserId ? personName(a.businessOwnerUserId) : <Badge tone="warn">no business owner</Badge>}
                  <br />
                  {a.technicalOwnerUserId ? personName(a.technicalOwnerUserId) : <Badge tone="warn">no technical owner</Badge>}
                </span>
              ),
            },
            { key: 'release', header: 'Release', sortValue: (a) => a.activeVersion, render: (a) => a.activeVersion ?? <span className="acp-muted">none</span> },
            ...(stats === null
              ? []
              : ([
                  { key: 'runs', header: 'Runs' },
                  { key: 'spend', header: 'Model spend' },
                  { key: 'value', header: 'Validated value' },
                ] as const).map((c) => ({ key: c.key, header: c.header, numeric: true, sortValue: by(c.key), render: (a: AgentSummary) => metric(stats.get(a.agentId)?.[c.key]) }))),
          ]}
        />
      ) : null}
      {registerOpen ? <RegisterDialog open onClose={() => setRegisterOpen(false)} /> : null}
    </div>
  );
}
