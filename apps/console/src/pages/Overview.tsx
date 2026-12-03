// SPDX-License-Identifier: Apache-2.0
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { METRIC_DEFINITIONS, type DashboardResponse, type DashboardWidgetData } from '@acp/contracts';
import { Alert, BarChart, Button, EmptyState, ErrorState, Icon, Kpi, LineChart, Spinner, Table, Tabs, useAsync, type IconName, type KpiAccent } from '@acp/ui';
import { api, download, qs } from '../api';
import { useAgentNames } from '../components/agentNames';
import { useDemo } from '../demo';
import { chartValue, dateTime, metric, title } from '../format';
import { useSession } from '../session';

const ROLES = [
  { id: 'ceo', label: 'CEO' },
  { id: 'cfo', label: 'CFO' },
  { id: 'cto', label: 'CTO' },
  { id: 'compliance', label: 'Compliance' },
] as const;

const PRESETS = [
  { id: '', label: 'Default period' },
  { id: 'last_7_days', label: 'Last 7 days' },
  { id: 'last_30_days', label: 'Last 30 days' },
  { id: 'last_90_days', label: 'Last 90 days' },
  { id: 'month_to_date', label: 'Month to date' },
  { id: 'previous_month', label: 'Previous month' },
];

const metricLabel = (id: string) => METRIC_DEFINITIONS.find((m) => m.id === id)?.label ?? id;

const KPI_ICONS: Record<string, IconName> = {
  registered_agents: 'bot',
  draft_agents: 'flask',
  active_production_agents: 'check',
  suspended_agents: 'alert',
  agents_missing_owners: 'users',
  run_count: 'activity',
  technical_success_rate: 'check',
  functional_success_rate: 'check',
  business_success_rate: 'trend',
  business_outcome_coverage: 'gauge',
  human_intervention_rate: 'approve',
  model_cost_usd: 'wallet',
  cost_per_run: 'dollar',
  cost_per_success: 'dollar',
  budget_utilisation: 'gauge',
  budget_reserved_usd: 'lock',
  policy_blocks: 'shield',
  approvals_requested: 'approve',
  approvals_pending: 'approve',
  approvals_expired: 'clock',
  latency_p95_ms: 'clock',
  gateway_failures: 'alert',
  compliance_coverage: 'shield',
  claimed_benefit_usd: 'dollar',
  verified_gross_benefit_usd: 'trend',
  realised_benefit_usd: 'trend',
  net_operating_benefit_usd: 'dollar',
  operating_roi: 'trend',
};
const KPI_ACCENTS: KpiAccent[] = ['hero', 'sky', 'violet', 'ok', 'amber', 'cobalt'];
const TABLE_PREVIEW_ROWS = 5;

function drillLink(groupBy: string | undefined, key: string): string | null {
  if (groupBy === 'agent') return `/agents/${encodeURIComponent(key)}`;
  if (groupBy === 'business_unit') return `/agents?businessUnitId=${encodeURIComponent(key)}`;
  if (groupBy === 'model') return `/agents?model=${encodeURIComponent(key)}`;
  return null;
}

/** Groupings whose labels are already display text or identifiers that must stay exact. */
const VERBATIM_GROUPS = new Set(['model', 'day', 'week', 'month']);
const AXIS_SUFFIX: Record<string, string> = { percent: '%', ms: ' ms', hours: ' h' };

type AgentNames = ReadonlyMap<string, string>;
type Series = NonNullable<DashboardWidgetData['series']>[number];

function Widget({ w, index, names, wide, computedAt }: { w: DashboardWidgetData; index: number; names: AgentNames; wide?: boolean; computedAt?: string }) {
  const [asTable, setAsTable] = useState(false);
  const [showAll, setShowAll] = useState(false);
  if (w.type === 'kpi') {
    const v = w.values?.[0];
    return <Kpi label={w.title} value={metric(v)} note={v?.note ?? (v && !v.complete ? 'incomplete' : undefined)} icon={KPI_ICONS[w.metrics[0] ?? ''] ?? 'chart'} accent={KPI_ACCENTS[index % KPI_ACCENTS.length]} />;
  }
  const series = w.series ?? [];
  if (series.length === 0)
    return (
      <section className="acp-card" aria-label={w.title}>
        <h3>{w.title}</h3>
        <EmptyState title="No data for this period">{w.alternativeText}</EmptyState>
      </section>
    );
  const name = (s: Series) => (w.groupBy === 'agent' ? (names.get(s.key) ?? s.label) : VERBATIM_GROUPS.has(w.groupBy ?? '') ? s.label : title(s.label));
  const isTable = w.type === 'table' || asTable;
  const long = isTable && series.length > TABLE_PREVIEW_ROWS;
  const table = (
    <Table
      caption={w.type === 'table' ? undefined : `${w.title} (data)`}
      columns={[
        {
          key: 'group',
          header: title(w.groupBy ?? 'group'),
          sortValue: name,
          render: (s: Series) => {
            const href = drillLink(w.groupBy, s.key);
            return href ? <Link to={href}>{name(s)}</Link> : name(s);
          },
        },
        ...w.metrics.map((m, mi) => ({ key: m, header: metricLabel(m), numeric: true, sortValue: (s: Series) => s.values[mi]?.value, render: (s: Series) => metric(s.values[mi]) })),
      ]}
      rows={long && !showAll ? series.slice(0, TABLE_PREVIEW_ROWS) : series}
      rowKey={(s) => s.key}
    />
  );
  const chartSeries = w.metrics.map((m, mi) => ({ label: metricLabel(m), values: series.map((s) => chartValue(s.values[mi])) }));
  // Charts plot dollars for money metrics (see chartValue); tooltips and labels read exactly as the tables do.
  const unit = series[0]?.values[0]?.unit;
  const fmt = (n: number) => metric({ ...series[0]!.values[0]!, value: unit === 'micro_usd' ? Math.round(n * 1_000_000) : n });
  const chart = {
    title: w.title,
    description: w.alternativeText,
    categories: series.map(name),
    series: chartSeries,
    format: fmt,
    axisPrefix: unit === 'micro_usd' ? '$' : undefined,
    axisSuffix: unit ? AXIS_SUFFIX[unit] : undefined,
  };
  // A day or month that contains the time the figures were computed is still in progress.
  const lastKey = series[series.length - 1]?.label ?? '';
  const partialLast = Boolean(computedAt) && /^\d{4}-\d{2}(-\d{2})?$/.test(lastKey) && computedAt!.startsWith(lastKey);
  return (
    <section className={`acp-card widget${wide ? ' widget--wide' : ''}`} aria-label={w.title}>
      <div className="section-title">
        <h3>{w.title}</h3>
        {w.type !== 'table' ? (
          <Button size="small" variant="ghost" className="acp-btn--icon" onClick={() => setAsTable((t) => !t)} aria-pressed={asTable} aria-label={asTable ? 'Show chart' : 'Show data table'} title={asTable ? 'Show chart' : 'Show data table'}>
            <Icon name={asTable ? 'chart' : 'rows'} size={16} />
          </Button>
        ) : null}
      </div>
      {isTable ? (
        table
      ) : w.type === 'line' ? (
        <LineChart {...chart} categories={series.map((x) => x.label)} partialLast={partialLast} />
      ) : (
        <BarChart {...chart} />
      )}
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
function wideWidgets(panels: DashboardWidgetData[]): Set<string> {
  const wide = new Set(panels.filter((w) => w.type === 'table' && w.metrics.length >= 3).map((w) => w.title));
  const halves = panels.filter((w) => !wide.has(w.title));
  if (halves.length % 2 === 1) {
    const trend = halves.find((w) => w.type === 'line' && (w.series?.length ?? 0) >= 8);
    wide.add((trend ?? halves[halves.length - 1]!).title);
  }
  return wide;
}

function Dashboard({ role }: { role: string }) {
  const [preset, setPreset] = useState('');
  const [stage, setStage] = useState('');
  const query = qs({ preset, stage });
  const { data, error, loading, reload } = useAsync(() => api.data<DashboardResponse>(`/api/v1/dashboards/${role}${query}`), [role, query]);
  const names = useAgentNames();
  const [exportError, setExportError] = useState<unknown>();
  const panels = (data?.widgets ?? []).filter((w) => w.type !== 'kpi');
  const wideTitles = wideWidgets(panels);
  return (
    <div className="acp-stack">
      <div className="toolbar">
        {data ? (
          <p className="meta-line">
            <span>{data.title}</span>
            <span>
              {data.period.from} → {data.period.to}
            </span>
            <span>Updated {data.freshness.computedAt ? dateTime(data.freshness.computedAt) : 'never'}</span>
          </p>
        ) : null}
        <div className="toolbar__end">
          <select className="acp-select" aria-label="Period" value={preset} onChange={(e) => setPreset(e.target.value)}>
            {PRESETS.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </select>
          <select className="acp-select" aria-label="Stage" value={stage} onChange={(e) => setStage(e.target.value)}>
            <option value="">Default stage</option>
            <option value="production">Production</option>
            <option value="sandbox">Sandbox</option>
            <option value="combined">Combined</option>
          </select>
          <Button onClick={() => download(`/api/v1/metrics-export${qs({ dashboard: role, preset, stage })}`, `acp-${role}.csv`).catch(setExportError)}>
            <Icon name="download" size={16} />
            Export CSV
          </Button>
        </div>
      </div>
      {exportError ? <ErrorState error={exportError} /> : null}
      {loading && !data ? <Spinner label="Loading dashboard" /> : null}
      {error ? <ErrorState error={error} onRetry={reload} /> : null}
      {data ? (
        <>
          {data.freshness.stale ? (
            <Alert tone="warn" role="status">
              <p>Figures may be out of date (last computed {data.freshness.computedAt ? dateTime(data.freshness.computedAt) : 'never'}). Enforcement is unaffected.</p>
            </Alert>
          ) : null}
          <div className="acp-grid acp-grid--fit">
            {data.widgets
              .filter((w) => w.type === 'kpi')
              .map((w, i) => (
                <Widget key={w.title} w={w} index={i} names={names} />
              ))}
          </div>
          <div className="widget-grid">
            {panels.map((w) => (
              <Widget key={w.title} w={w} index={0} names={names} wide={wideTitles.has(w.title)} computedAt={data.freshness.computedAt} />
            ))}
          </div>
          <details className="notice">
            <summary>Data completeness and definitions</summary>
            <ul>
              {data.completeness.notes.map((n) => (
                <li key={n}>{n}</li>
              ))}
              <li>Unknown values are shown as N/A, never as zero. Ratios are computed from summed numerators and denominators.</li>
            </ul>
          </details>
        </>
      ) : null}
    </div>
  );
}

export function OverviewPage({ hasDashboards }: { hasDashboards: boolean }) {
  const s = useSession();
  const demo = useDemo();
  const roles = ROLES.filter((r) => s.can(`dashboards.${r.id}` as never));
  const [active, setActive] = useState<string>(roles[0]?.id ?? '');
  const inst = s.me.installation;
  const dashboards = hasDashboards && roles.length > 0;
  return (
    <div>
      <div className="page-head">
        <h1>Overview</h1>
        {dashboards ? <Tabs label="Dashboards" tabs={roles.map((r) => ({ id: r.id, label: `${r.label} dashboard` }))} active={active} onChange={setActive} /> : null}
      </div>
      <div className="acp-stack">
        {inst.degraded.length && !demo ? (
          <details className="notice">
            <summary>
              {inst.degraded.length} degraded feature{inst.degraded.length > 1 ? 's' : ''}
            </summary>
            <ul>
              {inst.degraded.map((d) => (
                <li key={d.feature}>
                  {d.feature}: {d.reason}
                </li>
              ))}
            </ul>
          </details>
        ) : null}
        {!inst.setupComplete && s.can('setup.admin') ? (
          <Alert tone="info">
            <p>
              Setup is not complete. <Link to="/settings">Continue the setup wizard</Link>.
            </p>
          </Alert>
        ) : null}
        {dashboards ? (
          <div role="tabpanel" id={`panel-${active}`} aria-labelledby={`tab-${active}`}>
            <Dashboard role={active} key={active} />
          </div>
        ) : (
          <EmptyState title="No dashboard assigned">Your roles ({s.me.roles.join(', ') || 'none'}) do not include a dashboard.</EmptyState>
        )}
      </div>
    </div>
  );
}
