// SPDX-License-Identifier: Apache-2.0
import { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { AGENT_STATES, RISK_LEVELS, type AgentSummary } from '@acp/contracts';
import { Badge, Button, EmptyState, ErrorState, Icon, Spinner, StatusPill, Table, useAsync } from '@acp/ui';
import { api, qs } from '../api';
import { AgentCard, CoverageValue, personName, useAgentStats } from '../components/AgentCard';
import { SortControl, ViewSwitch, sortRows, useView, type SortOption, type SortState } from '../components/view';
import { metric, title } from '../format';
import { useSession } from '../session';
import { AgentFormDialog } from './AgentForm';

export { IssueList } from '../components/IssueList';
export { AGENT_CARD_TEMPLATE } from './AgentForm';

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
  const navigate = useNavigate();
  const [view, setView] = useView('acp.agents.view');
  const [sort, setSort] = useState<SortState>({ key: 'name', dir: 'asc' });
  const stats = useAgentStats();
  const filters = {
    search: params.get('search') ?? '',
    state: params.get('state') ?? '',
    businessUnitId: params.get('businessUnitId') ?? '',
    owner: params.get('owner') ?? '',
    model: params.get('model') ?? '',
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
          { id: 'spend', label: 'AI running cost', value: stat('spend'), numeric: true },
          { id: 'value', label: 'Validated benefit', value: stat('value'), numeric: true },
        ]),
  ];
  const by = (id: string) => sorts.find((o) => o.id === id)?.value;
  const rows = data?.data ?? [];
  const cards = sortRows(rows, sorts, sort);
  const total = Number(data?.meta?.total ?? rows.length);
  const empty = (
    <EmptyState title="No agents match" action={s.can('agents.write') ? <Button onClick={() => setRegisterOpen(true)}>Add your first agent</Button> : undefined}>
      Add each AI tool your organisation uses, name its owners, then activate it once it is in use.
    </EmptyState>
  );
  return (
    <div>
      <div className="page-head">
        <div>
          <h1>
            Agents {data ? <span className="count-pill">{total}</span> : null}
          </h1>
          <p className="acp-muted acp-small">The register of AI tools in use. Each entry is declared by its owner; Agent Control Plane is not connected to the tools themselves.</p>
        </div>
        {s.can('agents.write') ? (
          <Button variant="primary" onClick={() => setRegisterOpen(true)}>
            <Icon name="plus" size={16} />
            Add agent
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
              {title(x)}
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
            { key: 'coverage', header: 'Coverage', render: (a) => <CoverageValue level={a.coverage} /> },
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
            ...(stats === null
              ? []
              : ([
                  { key: 'runs', header: 'Runs' },
                  { key: 'spend', header: 'AI running cost' },
                  { key: 'value', header: 'Validated benefit' },
                ] as const).map((c) => ({ key: c.key, header: c.header, numeric: true, sortValue: by(c.key), render: (a: AgentSummary) => metric(stats.get(a.agentId)?.[c.key]) }))),
          ]}
        />
      ) : null}
      {registerOpen ? (
        <AgentFormDialog
          onClose={() => setRegisterOpen(false)}
          onSaved={(saved) => {
            setRegisterOpen(false);
            navigate(`/agents/${saved.agentId}`);
          }}
        />
      ) : null}
    </div>
  );
}
