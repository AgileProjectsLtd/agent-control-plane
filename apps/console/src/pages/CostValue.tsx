// SPDX-License-Identifier: Apache-2.0
// Cost and value: this month's budgets against recorded cost, a month-by-month grid for entering usage and
// cost, and the benefits Finance has to review.
import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import type { ActivityRecord, BenefitRecord, BudgetsView, UseCaseSummary } from '@acp/contracts';
import { Alert, Button, EmptyState, Field, Spinner, Table, Tabs, useAsync } from '@acp/ui';
import { api, qs } from '../api';
import { BudgetLine, budgetTone, figuresOf, monthBody, type MonthFigures } from '../components/ActivityPanel';
import { BenefitRow } from '../components/BenefitPanel';
import { useAllUseCases, usePeople } from '../components/lookups';
import { LoadProblem, Problem } from '../errors';
import { amountText, currencySymbol, money, monthLabel, recentMonths, toMicros } from '../format';
import { useSession } from '../session';

/** A typed limit as micros: an empty box means no limit (0). Null when it is not an amount. */
export const limitFrom = (text: string): number | null => (text.trim() ? toMicros(text) : 0);

function Budgets() {
  const s = useSession();
  const { data, error, loading, reload } = useAsync(() => api.data<BudgetsView>('/api/v1/budgets'), []);
  const canChange = s.can('budgets.write');
  const [editing, setEditing] = useState(false);
  const [org, setOrg] = useState('');
  const [each, setEach] = useState('');
  const [own, setOwn] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<unknown>();
  const sym = currencySymbol(s.currency).trim();
  const start = (b: BudgetsView) => {
    setOrg(amountText(b.organisationMonthlyLimitMicros));
    setEach(amountText(b.defaultUseCaseMonthlyLimitMicros));
    setOwn(Object.fromEntries(b.useCases.map((u) => [u.useCaseId, u.explicit ? amountText(u.limitMicros) : ''])));
    setProblem(undefined);
    setEditing(true);
  };
  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (!data) return;
    const organisationMonthlyLimitMicros = limitFrom(org);
    const defaultUseCaseMonthlyLimitMicros = limitFrom(each);
    const useCases = data.useCases.map((u) => ({ useCaseId: u.useCaseId, monthlyLimitMicros: limitFrom(own[u.useCaseId] ?? '') }));
    if (organisationMonthlyLimitMicros === null || defaultUseCaseMonthlyLimitMicros === null || useCases.some((u) => u.monthlyLimitMicros === null)) return setProblem(new Error('A limit has to be an amount, such as 5000. Leave a box empty for no limit.'));
    setBusy(true);
    setProblem(undefined);
    try {
      await api.put('/api/v1/budgets', { organisationMonthlyLimitMicros, defaultUseCaseMonthlyLimitMicros, useCases, expectedRevision: data.revision });
      setEditing(false);
      reload();
    } catch (err) {
      setProblem(err);
    } finally {
      setBusy(false);
    }
  };
  if (loading && !data) return <Spinner label="Loading budgets" />;
  if (error && !data) return <LoadProblem error={error} onRetry={reload} />;
  if (!data) return null;
  const rows = [...data.useCases].sort((a, b) => b.spentMicros - a.spentMicros || a.name.localeCompare(b.name));
  return (
    <div className="acp-stack" data-testid="budgets">
      <section className="acp-card" aria-labelledby="org-budget">
        <div className="section-title">
          <h2 id="org-budget">Whole organisation, {monthLabel(data.month)}</h2>
          {canChange && !editing ? (
            <Button onClick={() => start(data)} data-testid="change-limits">
              Change limits
            </Button>
          ) : null}
        </div>
        <BudgetLine spentMicros={data.organisationSpentMicros} limitMicros={data.organisationMonthlyLimitMicros} currency={s.currency} label="Recorded cost against the organisation’s monthly limit" />
        <p className="acp-muted acp-small">Cost is what people have recorded here for this month. A limit is something to compare against: going over it is shown, nothing is stopped.</p>
      </section>
      {editing ? (
        <form className="acp-card acp-stack" onSubmit={(e) => void save(e)} data-testid="limits-form">
          <h2>Monthly limits</h2>
          <p className="acp-muted">Leave a box empty for no limit.</p>
          <div className="use-case-form__grid">
            <Field label={`Whole organisation, per month (${sym})`} htmlFor="limit-org">
              <input id="limit-org" className="acp-input" inputMode="decimal" value={org} onChange={(e) => setOrg(e.target.value)} />
            </Field>
            <Field label={`Each use case, per month, unless it has its own (${sym})`} htmlFor="limit-each">
              <input id="limit-each" className="acp-input" inputMode="decimal" value={each} onChange={(e) => setEach(e.target.value)} />
            </Field>
          </div>
          {data.useCases.length ? (
            <fieldset className="choice-set">
              <legend className="use-case-form__label">A use case’s own limit ({sym})</legend>
              <div className="limit-grid">
                {data.useCases.map((u) => (
                  <Field key={u.useCaseId} label={u.name} htmlFor={`limit-${u.useCaseId}`}>
                    <input id={`limit-${u.useCaseId}`} className="acp-input" inputMode="decimal" value={own[u.useCaseId] ?? ''} onChange={(e) => setOwn({ ...own, [u.useCaseId]: e.target.value })} />
                  </Field>
                ))}
              </div>
            </fieldset>
          ) : null}
          <Problem error={problem} />
          <div className="acp-row">
            <Button type="submit" variant="primary" disabled={busy} data-testid="save-limits">
              Save limits
            </Button>
            <Button onClick={() => setEditing(false)}>Cancel</Button>
          </div>
        </form>
      ) : null}
      <Table
        caption={`Each use case, ${monthLabel(data.month)}`}
        empty={<EmptyState title="No use cases yet">Budgets are compared with recorded cost once there are use cases in the register.</EmptyState>}
        rows={rows}
        rowKey={(u) => u.useCaseId}
        columns={[
          { key: 'name', header: 'Use case', sortValue: (u) => u.name, render: (u) => <Link to={`/use-cases/${encodeURIComponent(u.useCaseId)}?tab=cost`}>{u.name}</Link> },
          { key: 'spent', header: 'Recorded cost', numeric: true, sortValue: (u) => u.spentMicros, render: (u) => <span data-testid={`spent-${u.useCaseId}`}>{money(u.spentMicros, s.currency)}</span> },
          { key: 'limit', header: 'Monthly limit', numeric: true, sortValue: (u) => u.limitMicros, render: (u) => (u.limitMicros > 0 ? `${money(u.limitMicros, s.currency)}${u.explicit ? '' : ' (standard)'}` : 'No limit') },
          {
            key: 'used',
            header: 'Used',
            numeric: true,
            sortValue: (u) => (u.limitMicros > 0 ? u.spentMicros / u.limitMicros : null),
            render: (u) => {
              if (u.limitMicros <= 0) return '—';
              const tone = budgetTone(u.spentMicros, u.limitMicros, data.alertThresholdPercent);
              const percent = Math.round((u.spentMicros / u.limitMicros) * 100);
              return <span className={tone === 'danger' ? 'over-budget' : undefined}>{`${percent}%${tone === 'danger' ? ' — over' : tone === 'warn' ? ' — close' : ''}`}</span>;
            },
          },
        ]}
      />
    </div>
  );
}

type Grid = Record<string, MonthFigures>;

function MonthlyFigures() {
  const s = useSession();
  const months = recentMonths(12);
  const [month, setMonth] = useState(months[0]!);
  const { useCases, loading: loadingUseCases } = useAllUseCases();
  const recorded = useAsync(() => api.data<ActivityRecord[]>(`/api/v1/activity${qs({ month })}`), [month]);
  const rows = useMemo(() => useCases.filter((u) => u.state !== 'retired' && s.canFor('activity.write', u)), [useCases, s]);
  const [grid, setGrid] = useState<Grid>({});
  const [dirty, setDirty] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<unknown>();
  const [saved, setSaved] = useState<string>();
  const byUseCase = useMemo(() => new Map((recorded.data ?? []).map((r) => [r.useCaseId, r])), [recorded.data]);
  // Rows the person has not touched follow what is recorded; rows being typed in are left alone.
  useEffect(() => {
    setGrid((g) => Object.fromEntries(rows.map((u) => [u.useCaseId, dirty.has(u.useCaseId) && g[u.useCaseId] ? g[u.useCaseId]! : figuresOf(byUseCase.get(u.useCaseId))])));
  }, [rows, byUseCase]);
  const change = (id: string, field: keyof MonthFigures, value: string) => {
    setGrid((g) => ({ ...g, [id]: { ...(g[id] ?? figuresOf(undefined)), [field]: value } }));
    setDirty((d) => new Set(d).add(id));
    setSaved(undefined);
  };
  const pick = (m: string) => {
    setDirty(new Set());
    setSaved(undefined);
    setProblem(undefined);
    setMonth(m);
  };
  const save = async (e: FormEvent) => {
    e.preventDefault();
    const todo: Array<{ u: UseCaseSummary; body: unknown }> = [];
    for (const u of rows.filter((x) => dirty.has(x.useCaseId))) {
      const r = monthBody(grid[u.useCaseId]!);
      if ('problem' in r) return setProblem(new Error(`${u.name}: ${r.problem}`));
      todo.push({ u, body: r.body });
    }
    setBusy(true);
    setProblem(undefined);
    const left = new Set(dirty);
    try {
      for (const { u, body } of todo) {
        await api.put(`/api/v1/use-cases/${encodeURIComponent(u.useCaseId)}/activity/${month}`, body);
        left.delete(u.useCaseId);
      }
      setSaved(`Saved ${todo.length === 1 ? '1 use case' : `${todo.length} use cases`} for ${monthLabel(month)}.`);
    } catch (err) {
      setProblem(err);
    } finally {
      setDirty(left);
      setBusy(false);
      recorded.reload();
    }
  };
  const sym = currencySymbol(s.currency).trim();
  return (
    <form className="acp-stack" onSubmit={(e) => void save(e)} data-testid="monthly-figures">
      <div className="toolbar">
        <label className="inline-field">
          Month
          <select className="acp-select" value={month} onChange={(e) => pick(e.target.value)} data-testid="figures-month">
            {months.map((m) => (
              <option key={m} value={m}>
                {monthLabel(m)}
              </option>
            ))}
          </select>
        </label>
        <p className="acp-muted acp-small">Type each use case’s figures from the provider’s invoice or usage report. Saving a month again replaces what was there.</p>
      </div>
      {(loadingUseCases || (recorded.loading && !recorded.data)) && rows.length === 0 ? <Spinner label="Loading" /> : null}
      {recorded.error ? <LoadProblem error={recorded.error} onRetry={recorded.reload} /> : null}
      {!loadingUseCases && rows.length === 0 ? <EmptyState title="No use cases to record figures for">Usage and cost are recorded by the Finance lead, the IT lead, and owners for their own use cases.</EmptyState> : null}
      {rows.length ? (
        <div className="acp-table-wrap">
          <table className="acp-table figures-grid">
            <caption>Usage and cost for {monthLabel(month)}</caption>
            <thead>
              <tr>
                <th scope="col">Use case</th>
                <th scope="col">Times used</th>
                <th scope="col">People using it</th>
                <th scope="col">Cost ({sym})</th>
                <th scope="col">Where the figures came from</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((u) => {
                const f = grid[u.useCaseId] ?? figuresOf(undefined);
                const cell = (field: keyof MonthFigures, label: string, mode: 'numeric' | 'decimal' | 'text') => (
                  <td>
                    <input className="acp-input" aria-label={`${label} for ${u.name}`} inputMode={mode} value={f[field]} maxLength={field === 'note' ? 300 : 20} onChange={(e) => change(u.useCaseId, field, e.target.value)} data-testid={`${field}-${u.useCaseId}`} />
                  </td>
                );
                return (
                  <tr key={u.useCaseId} className={dirty.has(u.useCaseId) ? 'figures-grid__changed' : undefined}>
                    <th scope="row">
                      <Link to={`/use-cases/${encodeURIComponent(u.useCaseId)}?tab=cost`}>{u.name}</Link>
                      <span className="acp-muted acp-small cell-sub">{u.provider}</span>
                    </th>
                    {cell('uses', 'Times used', 'numeric')}
                    {cell('activeUsers', 'People using it', 'numeric')}
                    {cell('cost', 'Cost', 'decimal')}
                    {cell('note', 'Where the figures came from', 'text')}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : null}
      <Problem error={problem} />
      {rows.length ? (
        <div className="acp-row">
          <Button type="submit" variant="primary" disabled={busy || dirty.size === 0} data-testid="save-figures">
            Save {monthLabel(month)}
          </Button>
          {saved ? (
            <span role="status" className="acp-muted" data-testid="figures-saved">
              {saved}
            </span>
          ) : dirty.size ? (
            <span className="acp-muted">
              {dirty.size} {dirty.size === 1 ? 'row' : 'rows'} changed, not saved yet.
            </span>
          ) : null}
        </div>
      ) : null}
    </form>
  );
}

function Benefits() {
  const s = useSession();
  const finance = s.can('benefits.validate');
  const { data, error, loading, reload } = useAsync(async () => (finance ? api.data<BenefitRecord[]>('/api/v1/benefits') : []), [finance]);
  const { useCases } = useAllUseCases();
  const { personName } = usePeople();
  const names = useMemo(() => new Map(useCases.map((u) => [u.useCaseId, u.name])), [useCases]);
  const mine = useCases.filter((u) => u.state !== 'retired' && s.canFor('benefits.write', u));
  const all = (data ?? []).filter((b) => b.state !== 'superseded');
  const waiting = all.filter((b) => b.state === 'claimed');
  const validated = all.filter((b) => b.state === 'validated');
  const rest = all.filter((b) => b.state !== 'claimed' && b.state !== 'validated');
  const list = (items: BenefitRecord[]) => (
    <div className="acp-stack">
      {items.map((b) => (
        <BenefitRow key={`${b.benefitId}-${b.version}`} benefit={b} useCaseName={names.get(b.useCaseId) ?? 'A use case'} personName={personName} onChanged={reload} />
      ))}
    </div>
  );
  return (
    <div className="acp-stack" data-testid="benefits">
      <Alert tone="info">
        <p>Owners enter what a use case has achieved, with their evidence. Finance validates each entry, and only validated benefit counts in the figures. “Realised” means Finance has confirmed it actually showed up.</p>
      </Alert>
      {mine.length ? (
        <section className="acp-card" aria-labelledby="enter-benefit">
          <h2 id="enter-benefit">Enter a benefit</h2>
          <p className="acp-muted">Benefits are entered on the use case’s own page.</p>
          <ul className="link-list">
            {mine.map((u) => (
              <li key={u.useCaseId}>
                <Link to={`/use-cases/${encodeURIComponent(u.useCaseId)}?tab=benefits`}>{u.name}</Link>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {finance ? (
        <>
          {loading && !data ? <Spinner label="Loading benefits" /> : null}
          {error ? <LoadProblem error={error} onRetry={reload} /> : null}
          <section aria-labelledby="ben-waiting" data-testid="benefits-waiting">
            <h2 id="ben-waiting">
              Waiting for Finance <span className="count-pill">{waiting.length}</span>
            </h2>
            {waiting.length ? list(waiting) : <EmptyState title="Nothing is waiting to be validated" />}
          </section>
          {validated.length ? (
            <section aria-labelledby="ben-validated" data-testid="benefits-validated">
              <h2 id="ben-validated">Validated, not yet marked realised</h2>
              {list(validated)}
            </section>
          ) : null}
          {rest.length ? (
            <details className="notice">
              <summary>Everything else ({rest.length})</summary>
              <div className="earlier-requests">{list(rest)}</div>
            </details>
          ) : null}
        </>
      ) : null}
    </div>
  );
}

export function CostValuePage() {
  const s = useSession();
  const [params, setParams] = useSearchParams();
  const tabs = [
    { id: 'budgets', label: 'Budgets' },
    ...(s.can('activity.write') ? [{ id: 'figures', label: 'Monthly figures' }] : []),
    ...(s.canAny('benefits.validate', 'benefits.write') ? [{ id: 'benefits', label: 'Benefits' }] : []),
  ];
  const tab = tabs.some((t) => t.id === params.get('tab')) ? params.get('tab')! : 'budgets';
  return (
    <div>
      <div className="page-head">
        <div>
          <h1>Cost and value</h1>
          <p className="acp-muted">What AI costs and what it is worth, as recorded by your own people.</p>
        </div>
        {tabs.length > 1 ? <Tabs label="Cost and value" tabs={tabs} active={tab} onChange={(t) => setParams(t === 'budgets' ? {} : { tab: t }, { replace: true })} /> : null}
      </div>
      <div role="tabpanel" id={`panel-${tab}`} aria-labelledby={tabs.length > 1 ? `tab-${tab}` : undefined} aria-label={tabs.length > 1 ? undefined : 'Budgets'}>
        {tab === 'figures' ? <MonthlyFigures /> : tab === 'benefits' ? <Benefits /> : <Budgets />}
      </div>
    </div>
  );
}
