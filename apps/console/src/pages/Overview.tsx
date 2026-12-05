// SPDX-License-Identifier: Apache-2.0
// Overview: the executive views a person may see, one per tab, each answering one question. Administrators
// also see the setup checklist until it is complete.
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { DASHBOARD_ROLES, DATE_PRESETS, METRIC_DEFINITIONS, type DashboardResponse, type DashboardWidgetData, type Permission, type SetupStep, type UseCaseSummary, type WorkspaceView } from '@acp/contracts';
import { Alert, BarChart, Button, EmptyState, Icon, Kpi, LineChart, Spinner, Table, Tabs, useAsync, type IconName, type KpiAccent } from '@acp/ui';
import { api, download, qs } from '../api';
import { LoadProblem, Problem } from '../errors';
import { chartValue, currencySymbol, headline, metric, monthLabel } from '../format';
import { useSession } from '../session';
import { PERIOD_LABEL, SETUP_LABEL, STATE_LABEL, VIEW_LABEL } from '../words';

const metricLabel = (id: string) => METRIC_DEFINITIONS.find((m) => m.id === id)?.label ?? id;

const KPI_ICONS: Record<string, IconName> = {
  registered_use_cases: 'rows',
  live_use_cases: 'check',
  pipeline_use_cases: 'flask',
  paused_use_cases: 'pause',
  use_cases_missing_owner: 'users',
  live_without_approval: 'alert',
  awaiting_approval: 'approve',
  high_risk_use_cases: 'alert',
  sensitive_data_use_cases: 'lock',
  flagged_use_cases: 'shield',
  review_due_use_cases: 'clock',
  connected_coverage: 'plug',
  uses: 'activity',
  active_users: 'users',
  ai_cost: 'wallet',
  cost_per_use: 'dollar',
  budget_utilisation: 'gauge',
  use_cases_over_budget: 'alert',
  claimed_benefit: 'dollar',
  validated_benefit: 'trend',
  realised_benefit: 'trend',
  capacity_released_hours: 'clock',
  net_benefit: 'dollar',
  return_on_cost: 'trend',
};
const KPI_ACCENTS: KpiAccent[] = ['hero', 'sky', 'violet', 'ok', 'amber', 'cobalt'];
const TABLE_PREVIEW_ROWS = 5;
const GROUP_HEADER: Record<string, string> = { month: 'Month', use_case: 'Use case', business_unit: 'Business unit', provider: 'Provider', type: 'Kind', risk: 'Risk' };
const AXIS_SUFFIX: Record<string, string> = { percent: '%', hours: ' h' };

function drillLink(groupBy: string | undefined, key: string): string | null {
  if (groupBy === 'use_case') return `/use-cases/${encodeURIComponent(key)}`;
  if (groupBy === 'business_unit') return `/use-cases?businessUnitId=${encodeURIComponent(key)}`;
  if (groupBy === 'provider') return `/use-cases?provider=${encodeURIComponent(key)}`;
  if (groupBy === 'type') return `/use-cases?type=${encodeURIComponent(key)}`;
  if (groupBy === 'risk') return `/use-cases?risk=${encodeURIComponent(key)}`;
  return null;
}

type Series = NonNullable<DashboardWidgetData['series']>[number];

function Widget({ w, index, wide, currency, monthInProgress }: { w: DashboardWidgetData; index: number; wide?: boolean; currency: string; monthInProgress?: string }) {
  const [asTable, setAsTable] = useState(false);
  const [showAll, setShowAll] = useState(false);
  if (w.type === 'kpi') {
    const v = w.values?.[0];
    return <Kpi label={w.title} value={headline(v, currency)} note={v?.note ?? (v && !v.complete ? 'Not every figure has been recorded' : undefined)} icon={KPI_ICONS[w.metrics[0] ?? ''] ?? 'chart'} accent={KPI_ACCENTS[index % KPI_ACCENTS.length]} />;
  }
  const series = w.series ?? [];
  if (series.length === 0)
    return (
      <section className={`acp-card widget${wide ? ' widget--wide' : ''}`} aria-label={w.title}>
        <h3>{w.title}</h3>
        <EmptyState title="Nothing recorded for this period">{w.alternativeText}</EmptyState>
      </section>
    );
  const name = (s: Series) => (w.groupBy === 'month' ? monthLabel(s.label) : s.label);
  const isTable = w.type === 'table' || asTable;
  const long = isTable && series.length > TABLE_PREVIEW_ROWS;
  const table = (
    <Table
      caption={w.type === 'table' ? undefined : `${w.title} (figures)`}
      columns={[
        {
          key: 'group',
          header: GROUP_HEADER[w.groupBy ?? ''] ?? 'Group',
          sortValue: (s: Series) => (w.groupBy === 'month' ? s.key : s.label),
          render: (s: Series) => {
            const href = drillLink(w.groupBy, s.key);
            return href ? <Link to={href}>{name(s)}</Link> : name(s);
          },
        },
        ...w.metrics.map((m, mi) => ({ key: m, header: metricLabel(m), numeric: true, sortValue: (s: Series) => s.values[mi]?.value, render: (s: Series) => metric(s.values[mi], currency) })),
      ]}
      rows={long && !showAll ? series.slice(0, TABLE_PREVIEW_ROWS) : series}
      rowKey={(s) => s.key}
    />
  );
  const chartSeries = w.metrics.map((m, mi) => ({ label: metricLabel(m), values: series.map((s) => chartValue(s.values[mi])) }));
  // Charts plot whole currency units for money (see chartValue); tooltips and labels read exactly as the tables do.
  const unit = series[0]?.values[0]?.unit;
  const fmt = (n: number) => metric({ ...series[0]!.values[0]!, value: unit === 'money' ? Math.round(n * 1_000_000) : n }, currency);
  const chart = {
    title: w.title,
    description: w.alternativeText,
    categories: series.map(name),
    series: chartSeries,
    format: fmt,
    axisPrefix: unit === 'money' ? currencySymbol(currency) : undefined,
    axisSuffix: unit ? AXIS_SUFFIX[unit] : undefined,
  };
  const partialLast = Boolean(monthInProgress) && series[series.length - 1]?.key === monthInProgress;
  return (
    <section className={`acp-card widget${wide ? ' widget--wide' : ''}`} aria-label={w.title}>
      <div className="section-title">
        <h3>{w.title}</h3>
        {w.type !== 'table' ? (
          <Button size="small" variant="ghost" className="acp-btn--icon" onClick={() => setAsTable((t) => !t)} aria-pressed={asTable} aria-label={asTable ? 'Show chart' : 'Show figures as a table'} title={asTable ? 'Show chart' : 'Show figures as a table'}>
            <Icon name={asTable ? 'chart' : 'rows'} size={16} />
          </Button>
        ) : null}
      </div>
      {isTable ? table : w.type === 'line' ? <LineChart {...chart} categories={series.map((x) => x.label)} partialLast={partialLast} /> : <BarChart {...chart} />}
      {long ? (
        <p className="widget-more">
          <Button size="small" variant="ghost" onClick={() => setShowAll((x) => !x)} aria-expanded={showAll}>
            {showAll ? 'Show fewer' : `Show all ${series.length}`}
          </Button>
        </p>
      ) : null}
    </section>
  );
}

/**
 * Widgets that take the full row: tables with three or more value columns, and, when an odd number of
 * half-width widgets would leave a hole in the grid, a time series (which reads best wide) or else the last.
 */
export function wideWidgets(panels: Array<Pick<DashboardWidgetData, 'type' | 'title' | 'metrics' | 'series'>>): Set<string> {
  const wide = new Set(panels.filter((w) => w.type === 'table' && w.metrics.length >= 3).map((w) => w.title));
  const halves = panels.filter((w) => !wide.has(w.title));
  if (halves.length % 2 === 1) {
    const trend = halves.find((w) => w.type === 'line' && (w.series?.length ?? 0) >= 8);
    wide.add((trend ?? halves[halves.length - 1]!).title);
  }
  return wide;
}

function Dashboard({ role }: { role: string }) {
  const [period, setPeriod] = useState('');
  const query = qs({ period });
  const { data, error, loading, reload } = useAsync(() => api.data<DashboardResponse>(`/api/v1/dashboards/${role}${query}`), [role, query]);
  const [exportError, setExportError] = useState<unknown>();
  const panels = (data?.widgets ?? []).filter((w) => w.type !== 'kpi');
  const wideTitles = wideWidgets(panels);
  // The last month of a period that runs to the current month is still in progress.
  const monthInProgress = data && data.period.preset !== 'last_month' ? data.period.to : undefined;
  return (
    <div className="acp-stack">
      <div className="toolbar">
        {data ? (
          <div>
            <p className="dashboard-question" data-testid="dashboard-question">
              {data.question}
            </p>
            <p className="meta-line">
              <span>{data.title}</span>
              <span>{data.period.from === data.period.to ? monthLabel(data.period.from) : `${monthLabel(data.period.from)} to ${monthLabel(data.period.to)}`}</span>
            </p>
          </div>
        ) : null}
        <div className="toolbar__end">
          <label className="inline-field">
            Period
            <select className="acp-select" value={period || data?.period.preset || ''} onChange={(e) => setPeriod(e.target.value)} data-testid="period">
              {DATE_PRESETS.map((p) => (
                <option key={p} value={p}>
                  {PERIOD_LABEL[p]}
                </option>
              ))}
            </select>
          </label>
          <Button onClick={() => download(`/api/v1/metrics-export${qs({ dashboard: role, period })}`, `ai-register-${role}.csv`).catch(setExportError)}>
            <Icon name="download" size={16} />
            Download as a spreadsheet
          </Button>
        </div>
      </div>
      <Problem error={exportError} />
      {loading && !data ? <Spinner label="Loading" /> : null}
      {error ? <LoadProblem error={error} onRetry={reload} /> : null}
      {data ? (
        <>
          {data.notices?.length ? (
            <div className="acp-stack" data-testid="dashboard-notices">
              {data.notices.map((n) => (
                <Alert key={n.code} tone={n.code === 'aws_switch_problems' ? 'danger' : 'warn'} role="status">
                  <p data-testid={`notice-${n.code}`}>
                    {n.message} <Link to={n.href}>Open AWS agents</Link>
                  </p>
                </Alert>
              ))}
            </div>
          ) : null}
          <div className="acp-grid acp-grid--fit">
            {data.widgets
              .filter((w) => w.type === 'kpi')
              .map((w, i) => (
                <Widget key={w.title} w={w} index={i} currency={data.currency} />
              ))}
          </div>
          <div className="widget-grid">
            {panels.map((w) => (
              <Widget key={w.title} w={w} index={0} wide={wideTitles.has(w.title)} currency={data.currency} monthInProgress={monthInProgress} />
            ))}
          </div>
          <div className="notice" data-testid="dashboard-notes">
            <strong>About these figures</strong>
            <ul>
              {data.completeness.notes.map((n) => (
                <li key={n}>{n}</li>
              ))}
              <li>Figures are as recorded in this register by your own people. The one exception is how often a use case linked to an AWS agent was used, which is read from AWS where nobody has entered a figure. Cost is never read from a tool.</li>
              <li>Unknown values are shown as N/A, never as zero.</li>
            </ul>
          </div>
        </>
      ) : null}
    </div>
  );
}

/** First steps for a new workspace. Shown to administrators until every step is done. */
function SetupChecklist() {
  const s = useSession();
  const { data, reload } = useAsync(() => api.data<WorkspaceView>('/api/v1/workspace'), []);
  const [error, setError] = useState<unknown>();
  const [busy, setBusy] = useState<string>();
  if (!data || data.setup.complete) return null;
  const done = data.setup.steps.filter((x) => x.completed).length;
  const mark = async (step: SetupStep) => {
    setBusy(step);
    setError(undefined);
    try {
      const r = await api.post<WorkspaceView['setup']>(`/api/v1/setup/steps/${step}`);
      reload();
      if (r.data.complete) s.refresh();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(undefined);
    }
  };
  return (
    <section className="acp-card setup" aria-labelledby="setup-title" data-testid="setup-checklist">
      <div className="section-title">
        <h2 id="setup-title">Getting started</h2>
        <span className="acp-muted acp-small">
          {done} of {data.setup.steps.length} done
        </span>
      </div>
      <Problem error={error} />
      <ol className="setup__steps">
        {data.setup.steps.map((step) => {
          const words = SETUP_LABEL[step.id];
          return (
            <li key={step.id} className={step.completed ? 'setup__step setup__step--done' : 'setup__step'} data-testid={`setup-${step.id}`} data-done={step.completed}>
              <span className="setup__mark" aria-hidden="true">
                {step.completed ? <Icon name="check" size={15} /> : null}
              </span>
              <span className="setup__text">
                <strong>{words.title}</strong>
                <span className="acp-visually-hidden">{step.completed ? ' (done)' : ' (to do)'}</span>
                <span className="acp-muted acp-small">{words.help}</span>
              </span>
              {step.completed ? null : (
                <span className="acp-row">
                  <Link className="acp-btn acp-btn--small" to={words.to}>
                    {words.action}
                  </Link>
                  <Button size="small" variant="ghost" disabled={busy === step.id} onClick={() => void mark(step.id)} data-testid={`setup-done-${step.id}`}>
                    Mark as done
                  </Button>
                </span>
              )}
            </li>
          );
        })}
      </ol>
    </section>
  );
}

/** For people with no executive view: what is in the register and what is theirs to look after. */
function RegisterSummary() {
  const s = useSession();
  const { data, error, loading, reload } = useAsync(() => api.all<UseCaseSummary>('/api/v1/use-cases?limit=200'), []);
  if (loading && !data) return <Spinner label="Loading" />;
  if (error) return <LoadProblem error={error} onRetry={reload} />;
  const all = data?.data ?? [];
  const email = s.me.email?.toLowerCase();
  const mine = all.filter((u) => email && u.ownerEmail?.toLowerCase() === email);
  const live = all.filter((u) => u.state === 'live').length;
  const attention = mine.filter((u) => u.reviewDue || u.flags.some((f) => !f.exception));
  const open = all.filter((u) => u.state !== 'retired').length;
  return (
    <div className="acp-stack" data-testid="register-summary">
      <div className="acp-grid acp-grid--fit">
        <Kpi label="Use cases" value={String(open)} note={all.length > open ? `plus ${all.length - open} retired; ${all.length} in the register` : undefined} icon="rows" accent="hero" />
        <Kpi label="Live" value={String(live)} icon="check" accent="ok" />
        <Kpi label="Use cases you own" value={String(mine.length)} icon="users" accent="sky" />
        <Kpi label="Of yours, needing attention" value={String(attention.length)} icon="alert" accent="amber" />
      </div>
      {mine.length ? (
        <section className="acp-card" aria-label="Use cases you own">
          <h2>Use cases you own</h2>
          <Table
            columns={[
              { key: 'name', header: 'Use case', render: (u: UseCaseSummary) => <Link to={`/use-cases/${encodeURIComponent(u.useCaseId)}`}>{u.name}</Link> },
              { key: 'state', header: 'Stage', render: (u: UseCaseSummary) => STATE_LABEL[u.state] },
              { key: 'todo', header: 'To do', render: (u: UseCaseSummary) => (u.flags.some((f) => !f.exception) ? 'Flagged by a rule' : u.reviewDue ? 'Confirm it is still accurate' : '—') },
            ]}
            rows={mine}
            rowKey={(u) => u.useCaseId}
          />
        </section>
      ) : (
        <EmptyState title="Nothing is in your name yet" action={<Link to="/use-cases">See the register</Link>}>
          Use cases that name you as their owner will be listed here.
        </EmptyState>
      )}
    </div>
  );
}

export function OverviewPage() {
  const s = useSession();
  const views = DASHBOARD_ROLES.filter((r) => s.can(`dashboards.${r}` as Permission));
  const [active, setActive] = useState<string>(views[0] ?? '');
  return (
    <div>
      <div className="page-head">
        <h1>Overview</h1>
        {views.length > 1 ? <Tabs label="Views" tabs={views.map((r) => ({ id: r, label: VIEW_LABEL[r] ?? r }))} active={active} onChange={setActive} /> : null}
      </div>
      <div className="acp-stack">
        {s.can('workspace.admin') && !s.workspace.setupComplete && !s.demo ? <SetupChecklist /> : null}
        {views.length ? (
          <div role="tabpanel" id={`panel-${active}`} aria-labelledby={views.length > 1 ? `tab-${active}` : undefined} aria-label={views.length > 1 ? undefined : (VIEW_LABEL[active] ?? active)}>
            <Dashboard role={active} key={active} />
          </div>
        ) : (
          <RegisterSummary />
        )}
      </div>
    </div>
  );
}
