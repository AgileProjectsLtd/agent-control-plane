// SPDX-License-Identifier: Apache-2.0
// The register: every AI use case the organisation has recorded, with search and filters. Shown as a grid of
// use-case cards, or as a list: the choice is remembered in this browser.
import { useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { RISK_LEVELS, USE_CASE_STATES, USE_CASE_TYPES, USE_CASE_TYPE_LABELS, type UseCaseSummary } from '@acp/contracts';
import { Alert, Badge, Button, Dialog, EmptyState, Field, Icon, Segmented, Spinner, Table, compareSortValues, useAsync, type SortValue } from '@acp/ui';
import { api, qs } from '../api';
import { useRegisterFigures } from '../components/cardFigures';
import { useAllUseCases, useBusinessUnits } from '../components/lookups';
import { UseCaseCard } from '../components/UseCaseCard';
import { LoadProblem, Problem } from '../errors';
import { readRegisterView, writeRegisterView, type RegisterView } from '../registerView';
import { useSession } from '../session';
import { APPROVAL_LABEL, APPROVAL_TONE, RISK_LABEL, RISK_TONE, STATE_LABEL, STATE_TONE } from '../words';

const RISK_RANK: Record<string, number> = Object.fromEntries(RISK_LEVELS.map((r, i) => [r, i]));
const STATE_RANK: Record<string, number> = Object.fromEntries(USE_CASE_STATES.map((r, i) => [r, i]));
/** How the cards can be ordered. The list is ordered from its column headings. */
export const CARD_SORTS = [
  { id: 'name', label: 'Name' },
  { id: 'risk', label: 'Risk, lowest first' },
  { id: 'risk-desc', label: 'Risk, highest first' },
  { id: 'state', label: 'Stage' },
  { id: 'unit', label: 'Business unit' },
  { id: 'owner', label: 'Owner' },
] as const;
export type CardSort = (typeof CARD_SORTS)[number]['id'];

/** Use cases in the order the cards are shown: by the chosen field, then by name. */
export function sortForCards(rows: UseCaseSummary[], sort: CardSort, unitName: (id: string | undefined) => string): UseCaseSummary[] {
  const value = (u: UseCaseSummary): SortValue => (sort === 'risk' || sort === 'risk-desc' ? RISK_RANK[u.risk] : sort === 'state' ? STATE_RANK[u.state] : sort === 'unit' ? unitName(u.businessUnitId) : sort === 'owner' ? (u.ownerName ?? u.ownerEmail) : u.name);
  const dir = sort === 'risk-desc' ? 'desc' : 'asc';
  return [...rows].sort((a, b) => compareSortValues(value(a), value(b), dir) || a.name.localeCompare(b.name));
}

const TOGGLES = [
  { key: 'flagged', label: 'Flagged by a rule' },
  { key: 'reviewDue', label: 'Due for review' },
  { key: 'awaiting', label: 'Awaiting approval' },
] as const;

/** What needs someone's attention on a use case, as short labels. */
export function attention(u: Pick<UseCaseSummary, 'flags' | 'reviewDue' | 'approval' | 'state' | 'approvalCurrent' | 'awsAgent'>): string[] {
  const out: string[] = [];
  if (u.awsAgent?.problem) out.push(u.awsAgent.problem.code === 'agent_missing' ? 'Its AWS agent is gone' : 'Does not match AWS');
  const open = u.flags.filter((f) => !f.exception).length;
  if (open) out.push(open === 1 ? 'Flagged by a rule' : `Flagged by ${open} rules`);
  if (u.approval === 'pending') out.push('Awaiting approval');
  else if (u.approval === 'lapsed') out.push('Needs approving again');
  if (u.reviewDue) out.push('Due for review');
  return out;
}

function PauseSeveral({ open, onClose, onDone, providers }: { open: boolean; onClose: () => void; onDone: () => void; providers: string[] }) {
  const { units } = useBusinessUnits();
  const [by, setBy] = useState<'businessUnitId' | 'provider'>('provider');
  const [value, setValue] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const [result, setResult] = useState<{ paused: string[]; skipped: string[]; notice: string }>();
  const close = () => {
    setResult(undefined);
    setError(undefined);
    setReason('');
    setValue('');
    onClose();
  };
  const submit = async () => {
    setBusy(true);
    setError(undefined);
    try {
      const r = await api.post<{ paused: string[]; skipped: string[]; notice: string }>('/api/v1/pauses', { [by]: value, reason: reason.trim() });
      setResult(r.data);
      onDone();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open={open}
      title="Pause several use cases"
      onClose={close}
      actions={
        result ? (
          <Button variant="primary" onClick={close}>
            Close
          </Button>
        ) : (
          <>
            <Button onClick={close}>Cancel</Button>
            <Button variant="danger" disabled={busy || !value || reason.trim().length < 3} onClick={() => void submit()} data-testid="pause-several-confirm">
              Pause them
            </Button>
          </>
        )
      }
    >
      {result ? (
        <div data-testid="pause-several-result">
          <p>
            {result.paused.length === 0 ? 'No live use cases matched, so nothing was paused.' : result.paused.length === 1 ? '1 use case is now recorded as paused.' : `${result.paused.length} use cases are now recorded as paused.`}
            {result.skipped.length ? ` ${result.skipped.length} could not be paused by you.` : ''}
          </p>
          {result.paused.length ? (
            <Alert tone="warn" role="status">
              <p>{result.notice}</p>
            </Alert>
          ) : null}
        </div>
      ) : (
        <div className="acp-stack">
          <p className="acp-muted">Use this when a provider has a problem, or a whole part of the organisation has to stop using AI for a while. Every live use case that matches is recorded as paused.</p>
          <Problem error={error} />
          <Field label="Pause everything from" htmlFor="pause-by">
            <select id="pause-by" className="acp-select" value={by} onChange={(e) => (setBy(e.target.value as typeof by), setValue(''))}>
              <option value="provider">One provider</option>
              <option value="businessUnitId">One business unit</option>
            </select>
          </Field>
          <Field label={by === 'provider' ? 'Provider' : 'Business unit'} htmlFor="pause-value">
            <select id="pause-value" className="acp-select" value={value} onChange={(e) => setValue(e.target.value)}>
              <option value="">Choose…</option>
              {by === 'provider' ? providers.map((p) => <option key={p}>{p}</option>) : units.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.name}
                    </option>
                  ))}
            </select>
          </Field>
          <Field label="Why are they being paused?" htmlFor="pause-several-reason" hint="Kept in the history of each use case.">
            <input id="pause-several-reason" className="acp-input" value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} />
          </Field>
        </div>
      )}
    </Dialog>
  );
}

export function UseCasesPage() {
  const s = useSession();
  const [params, setParams] = useSearchParams();
  const [pauseOpen, setPauseOpen] = useState(false);
  const [view, setView] = useState<RegisterView>(readRegisterView);
  const [sort, setSort] = useState<CardSort>('name');
  const chooseView = (next: RegisterView) => {
    setView(next);
    writeRegisterView(next);
  };
  const cardFigures = useRegisterFigures();
  const { units, unitName } = useBusinessUnits();
  const everything = useAllUseCases();
  const providers = useMemo(() => [...new Set(everything.useCases.map((u) => u.provider))].sort((a, b) => a.localeCompare(b)), [everything.useCases]);
  const f = {
    search: params.get('search') ?? '',
    state: params.get('state') ?? '',
    businessUnitId: params.get('businessUnitId') ?? '',
    type: params.get('type') ?? '',
    provider: params.get('provider') ?? '',
    risk: params.get('risk') ?? '',
    flagged: params.get('flagged') === 'true',
    reviewDue: params.get('reviewDue') === 'true',
    awaiting: params.get('awaiting') === 'true',
  };
  const query = qs({ search: f.search, state: f.state, businessUnitId: f.businessUnitId, type: f.type, provider: f.provider, risk: f.risk, flagged: f.flagged ? 'true' : '', reviewDue: f.reviewDue ? 'true' : '', approval: f.awaiting ? 'pending' : '', limit: 200 });
  const { data, error, loading, reload } = useAsync(() => api.all<UseCaseSummary>(`/api/v1/use-cases${query}`), [query]);
  const set = (k: string, v: string) => {
    const next = new URLSearchParams(params);
    if (v) next.set(k, v);
    else next.delete(k);
    setParams(next, { replace: true });
  };
  const rows = data?.data ?? [];
  const total = (data?.meta?.total as number | undefined) ?? rows.length;
  const filtered = Boolean(f.search || f.state || f.businessUnitId || f.type || f.provider || f.risk || f.flagged || f.reviewDue || f.awaiting);
  // A use-case owner can propose one in their own name; the register keeper can add any.
  const canAdd = s.can('usecases.write');
  // A whole list is loaded by someone who can add any use case, not only their own.
  const canImport = s.canEverywhere('usecases.write');

  return (
    <div>
      <div className="page-head">
        <div>
          <h1>
            Use cases <span className="count-pill" data-testid="use-case-count">{total}</span>
          </h1>
          <p className="acp-muted">Every way your organisation uses AI, as recorded by its owners.</p>
        </div>
        <div className="acp-row">
          {s.canEverywhere('usecases.pause') ? (
            <Button onClick={() => setPauseOpen(true)} data-testid="pause-several">
              <Icon name="pause" size={16} />
              Pause several
            </Button>
          ) : null}
          {canImport ? (
            <Link className="acp-btn" to="/use-cases/import" data-testid="import-use-cases">
              <Icon name="list" size={16} />
              Import from a spreadsheet
            </Link>
          ) : null}
          {canAdd ? (
            <Link className="acp-btn acp-btn--primary" to="/use-cases/new" data-testid="add-use-case">
              <Icon name="plus" size={16} />
              Add a use case
            </Link>
          ) : null}
        </div>
      </div>

      <form className="filters" role="search" aria-label="Find use cases" onSubmit={(e) => e.preventDefault()}>
        <Field label="Search" htmlFor="uc-search">
          <input id="uc-search" className="acp-input" type="search" placeholder="Name, provider or owner" value={f.search} onChange={(e) => set('search', e.target.value)} />
        </Field>
        <Field label="Stage" htmlFor="uc-state">
          <select id="uc-state" className="acp-select" value={f.state} onChange={(e) => set('state', e.target.value)}>
            <option value="">Any</option>
            {USE_CASE_STATES.map((x) => (
              <option key={x} value={x}>
                {STATE_LABEL[x]}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Business unit" htmlFor="uc-unit">
          <select id="uc-unit" className="acp-select" value={f.businessUnitId} onChange={(e) => set('businessUnitId', e.target.value)}>
            <option value="">Any</option>
            {units.map((u) => (
              <option key={u.id} value={u.id}>
                {u.name}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Kind" htmlFor="uc-type">
          <select id="uc-type" className="acp-select" value={f.type} onChange={(e) => set('type', e.target.value)}>
            <option value="">Any</option>
            {USE_CASE_TYPES.map((x) => (
              <option key={x} value={x}>
                {USE_CASE_TYPE_LABELS[x]}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Provider" htmlFor="uc-provider">
          <select id="uc-provider" className="acp-select" value={f.provider} onChange={(e) => set('provider', e.target.value)}>
            <option value="">Any</option>
            {[...new Set([...providers, ...(f.provider ? [f.provider] : [])])].map((p) => (
              <option key={p}>{p}</option>
            ))}
          </select>
        </Field>
        <Field label="Risk" htmlFor="uc-risk">
          <select id="uc-risk" className="acp-select" value={f.risk} onChange={(e) => set('risk', e.target.value)}>
            <option value="">Any</option>
            {RISK_LEVELS.map((x) => (
              <option key={x} value={x}>
                {RISK_LABEL[x]}
              </option>
            ))}
          </select>
        </Field>
        <fieldset className="filters__toggles">
          <legend className="acp-visually-hidden">Show only</legend>
          {TOGGLES.map((t) => (
            <label key={t.key} className="check">
              <input type="checkbox" checked={f[t.key]} onChange={(e) => set(t.key, e.target.checked ? 'true' : '')} data-testid={`filter-${t.key}`} />
              {t.label}
            </label>
          ))}
        </fieldset>
      </form>

      {loading && !data ? <Spinner label="Loading use cases" /> : null}
      {error ? <LoadProblem error={error} onRetry={reload} /> : null}
      {data && rows.length === 0 ? (
        filtered ? (
          <EmptyState title="Nothing matches" action={<Button onClick={() => setParams(new URLSearchParams(), { replace: true })}>Clear the filters</Button>}>
            No use case fits what you searched for.
          </EmptyState>
        ) : (
          <EmptyState
            title="The register is empty"
            action={
              canAdd ? (
                <span className="acp-row">
                  <Link className="acp-btn acp-btn--primary" to="/use-cases/new">
                    Add your first use case
                  </Link>
                  {canImport ? (
                    <Link className="acp-btn" to="/use-cases/import" data-testid="import-first-list">
                      Import a list from a spreadsheet
                    </Link>
                  ) : null}
                </span>
              ) : undefined
            }
          >
            Start with the AI people already use: a licensed assistant, an AI feature inside an application you already have, or a public tool staff have been trying.{canImport ? ' If you already keep a list, you can import it.' : ''}
          </EmptyState>
        )
      ) : null}
      {rows.length ? (
        <div className="view-bar">
          <Segmented<RegisterView>
            label="Show use cases as"
            value={view}
            onChange={chooseView}
            options={[
              { id: 'cards', label: 'Cards', icon: 'grid' },
              { id: 'list', label: 'List', icon: 'list' },
            ]}
          />
          {view === 'cards' ? (
            <label className="view-bar__sort">
              Sort by
              <select className="acp-select" value={sort} onChange={(e) => setSort(e.target.value as CardSort)} data-testid="card-sort">
                {CARD_SORTS.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.label}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
        </div>
      ) : null}
      {rows.length && view === 'cards' ? (
        <div className="uc-grid" data-testid="use-case-cards">
          {sortForCards(rows, sort, unitName).map((u) => (
            <UseCaseCard key={u.useCaseId} useCase={u} unit={unitName(u.businessUnitId)} figures={cardFigures.figures?.(u.useCaseId)} currency={s.currency} attention={attention(u)} />
          ))}
        </div>
      ) : null}
      {rows.length && view === 'list' ? (
        <Table
          caption="Use cases"
          defaultSort={{ key: 'name', dir: 'asc' }}
          columns={[
            {
              key: 'name',
              header: 'Use case',
              sortValue: (u: UseCaseSummary) => u.name,
              render: (u: UseCaseSummary) => (
                <span className="cell-wide">
                  <Link to={`/use-cases/${encodeURIComponent(u.useCaseId)}`} data-testid={`use-case-${u.useCaseId}`}>
                    <strong>{u.name}</strong>
                  </Link>
                  <span className="acp-muted acp-small cell-sub">
                    {USE_CASE_TYPE_LABELS[u.type]} · {u.product ?? u.provider}
                  </span>
                </span>
              ),
            },
            { key: 'unit', header: 'Business unit', sortValue: (u: UseCaseSummary) => unitName(u.businessUnitId), render: (u: UseCaseSummary) => unitName(u.businessUnitId) },
            { key: 'owner', header: 'Owner', sortValue: (u: UseCaseSummary) => u.ownerName ?? u.ownerEmail, render: (u: UseCaseSummary) => u.ownerName ?? u.ownerEmail ?? <Badge tone="warn">No owner</Badge> },
            { key: 'risk', header: 'Risk', sortValue: (u: UseCaseSummary) => RISK_RANK[u.risk], render: (u: UseCaseSummary) => <Badge tone={RISK_TONE[u.risk]}>{RISK_LABEL[u.risk]}</Badge> },
            { key: 'state', header: 'Stage', sortValue: (u: UseCaseSummary) => STATE_RANK[u.state], render: (u: UseCaseSummary) => <Badge tone={STATE_TONE[u.state]}>{STATE_LABEL[u.state]}</Badge> },
            { key: 'approval', header: 'Approval', sortValue: (u: UseCaseSummary) => u.approval, render: (u: UseCaseSummary) => <Badge tone={APPROVAL_TONE[u.approval]}>{APPROVAL_LABEL[u.approval]}</Badge> },
            {
              key: 'attention',
              header: 'Needs attention',
              render: (u: UseCaseSummary) => {
                const a = attention(u).filter((x) => x !== 'Awaiting approval');
                return a.length ? a.join(' · ') : '—';
              },
            },
          ]}
          rows={rows}
          rowKey={(u) => u.useCaseId}
        />
      ) : null}
      {data && total > rows.length ? (
        <p className="acp-muted acp-small">
          Showing the first {rows.length} of {total}. Use the search and filters to narrow the list.
        </p>
      ) : null}
      <PauseSeveral
        open={pauseOpen}
        onClose={() => setPauseOpen(false)}
        providers={providers}
        onDone={() => {
          reload();
          everything.reload();
          cardFigures.reload();
        }}
      />
    </div>
  );
}
