// SPDX-License-Identifier: Apache-2.0
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { METRIC_DEFINITIONS, type DashboardResponse, type DashboardWidgetData } from '@acp/contracts';
import { Alert, BarChart, Button, EmptyState, ErrorState, Field, Kpi, LineChart, Spinner, Table, Tabs, useAsync } from '@acp/ui';
import { api, download, qs } from '../api';
import { chartValue, dateTime, metric } from '../format';
import { useSession } from '../session';

const ROLES = [
  { id: 'ceo', label: 'CEO' },
  { id: 'cfo', label: 'CFO' },
  { id: 'cto', label: 'CTO' },
  { id: 'compliance', label: 'Compliance' },
] as const;

const PRESETS = [
  { id: '', label: 'Dashboard default' },
  { id: 'last_7_days', label: 'Last 7 days' },
  { id: 'last_30_days', label: 'Last 30 days' },
  { id: 'last_90_days', label: 'Last 90 days' },
  { id: 'month_to_date', label: 'Month to date' },
  { id: 'previous_month', label: 'Previous month' },
];

const metricLabel = (id: string) => METRIC_DEFINITIONS.find((m) => m.id === id)?.label ?? id;

function drillLink(groupBy: string | undefined, key: string): string | null {
  if (groupBy === 'agent') return `/agents/${encodeURIComponent(key)}`;
  if (groupBy === 'business_unit') return `/agents?businessUnitId=${encodeURIComponent(key)}`;
  if (groupBy === 'model') return `/agents?model=${encodeURIComponent(key)}`;
  return null;
}

function Widget({ w }: { w: DashboardWidgetData }) {
  const [asTable, setAsTable] = useState(false);
  if (w.type === 'kpi') {
    const v = w.values?.[0];
    return <Kpi label={w.title} value={metric(v)} note={v?.note ?? (v && !v.complete ? 'incomplete' : undefined)} />;
  }
  const series = w.series ?? [];
  if (series.length === 0)
    return (
      <section className="acp-card" aria-label={w.title}>
        <h3>{w.title}</h3>
        <EmptyState title="No data for this period">{w.alternativeText}</EmptyState>
      </section>
    );
  const table = (
    <Table
      caption={w.type === 'table' ? undefined : `${w.title} (data)`}
      columns={[
        {
          key: 'group',
          header: w.groupBy ? w.groupBy.replace('_', ' ') : 'group',
          render: (s: (typeof series)[number]) => {
            const href = drillLink(w.groupBy, s.key);
            return href ? <Link to={href}>{s.label}</Link> : s.label;
          },
        },
        ...w.metrics.map((m, mi) => ({ key: m, header: metricLabel(m), numeric: true, render: (s: (typeof series)[number]) => metric(s.values[mi]) })),
      ]}
      rows={series}
      rowKey={(s) => s.key}
    />
  );
  const chartSeries = w.metrics.map((m, mi) => ({ label: metricLabel(m), values: series.map((s) => chartValue(s.values[mi])) }));
  const usdUnit = series[0]?.values[0]?.unit === 'micro_usd';
  const fmt = (n: number) => (usdUnit ? `$${n.toLocaleString('en-US', { maximumFractionDigits: 2 })}` : n.toLocaleString('en-US', { maximumFractionDigits: 1 }));
  return (
    <section className="acp-card" aria-label={w.title}>
      <div className="acp-row acp-row--between">
        <h3>{w.title}</h3>
        {w.type !== 'table' ? (
          <Button size="small" variant="ghost" onClick={() => setAsTable((t) => !t)} aria-pressed={asTable}>
            {asTable ? 'Show chart' : 'Show data table'}
          </Button>
        ) : null}
      </div>
      {w.type === 'table' || asTable ? (
        table
      ) : w.type === 'line' ? (
        <LineChart title={w.title} description={w.alternativeText} categories={series.map((s) => s.label)} series={chartSeries} format={fmt} />
      ) : (
        <BarChart title={w.title} description={w.alternativeText} categories={series.map((s) => s.label)} series={chartSeries} format={fmt} />
      )}
    </section>
  );
}

function Dashboard({ role }: { role: string }) {
  const [preset, setPreset] = useState('');
  const [stage, setStage] = useState('');
  const query = qs({ preset, stage });
  const { data, error, loading, reload } = useAsync(() => api.data<DashboardResponse>(`/api/v1/dashboards/${role}${query}`), [role, query]);
  const [exportError, setExportError] = useState<unknown>();
  return (
    <div className="acp-stack">
      <div className="filters">
        <Field label="Period" htmlFor="period">
          <select id="period" className="acp-select" value={preset} onChange={(e) => setPreset(e.target.value)}>
            {PRESETS.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Stage" htmlFor="stage">
          <select id="stage" className="acp-select" value={stage} onChange={(e) => setStage(e.target.value)}>
            <option value="">Dashboard default</option>
            <option value="production">Production</option>
            <option value="sandbox">Sandbox</option>
            <option value="combined">Combined</option>
          </select>
        </Field>
        <div>
          <Button
            onClick={() =>
              download(`/api/v1/metrics-export${qs({ dashboard: role, preset, stage })}`, `acp-${role}.csv`).catch(setExportError)
            }
          >
            Export CSV
          </Button>
        </div>
      </div>
      {exportError ? <ErrorState error={exportError} /> : null}
      {loading && !data ? <Spinner label="Loading dashboard" /> : null}
      {error ? <ErrorState error={error} onRetry={reload} /> : null}
      {data ? (
        <>
          <div className="acp-row acp-small acp-muted">
            <span>
              {data.title} · {data.stage} · {data.period.from} → {data.period.to}
            </span>
            <span>· Data computed {data.freshness.computedAt ? dateTime(data.freshness.computedAt) : 'never'}</span>
          </div>
          {data.freshness.stale ? (
            <Alert tone="warn" role="status">
              <p>Aggregates may be stale (last computed {data.freshness.computedAt ? dateTime(data.freshness.computedAt) : 'never'}). Enforcement is unaffected.</p>
            </Alert>
          ) : null}
          {data.demo ? (
            <Alert tone="warn">
              <p>Demo mode: this installation includes labelled synthetic demo records.</p>
            </Alert>
          ) : null}
          <div className="acp-grid">{data.widgets.filter((w) => w.type === 'kpi').map((w) => <Widget key={w.title} w={w} />)}</div>
          <div className="acp-grid acp-grid--wide">{data.widgets.filter((w) => w.type !== 'kpi').map((w) => <Widget key={w.title} w={w} />)}</div>
          <details>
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
  const roles = ROLES.filter((r) => s.can(`dashboards.${r.id}` as never));
  const [active, setActive] = useState<string>(roles[0]?.id ?? '');
  const inst = s.me.installation;
  return (
    <div className="acp-stack">
      <div className="page-head">
        <div>
          <h1>Overview</h1>
          <p className="acp-muted">Registered agents, enforcement coverage, cost and verified value.</p>
        </div>
      </div>
      {inst.degraded.length ? (
        <Alert tone="info">
          <p>
            <strong>Degraded features</strong>
          </p>
          <ul style={{ margin: '4px 0 0' }}>
            {inst.degraded.map((d) => (
              <li key={d.feature}>
                {d.feature}: {d.reason}
              </li>
            ))}
          </ul>
        </Alert>
      ) : null}
      {!inst.setupComplete && s.can('setup.admin') ? (
        <Alert tone="info">
          <p>
            Setup is not complete. <Link to="/settings">Continue the setup wizard</Link>.
          </p>
        </Alert>
      ) : null}
      {hasDashboards && roles.length ? (
        <>
          <Tabs label="Dashboards" tabs={roles.map((r) => ({ id: r.id, label: `${r.label} dashboard` }))} active={active} onChange={setActive} />
          <div role="tabpanel" id={`panel-${active}`} aria-labelledby={`tab-${active}`}>
            <Dashboard role={active} key={active} />
          </div>
        </>
      ) : (
        <EmptyState title="No executive dashboard assigned">
          Your roles ({s.me.roles.join(', ') || 'none'}) do not include a dashboard. Use the navigation to reach your areas.
        </EmptyState>
      )}
    </div>
  );
}
