// SPDX-License-Identifier: Apache-2.0
// Shared accessible UI primitives for the Agent Control Plane console.
import { useCallback, useEffect, useId, useRef, useState, type ButtonHTMLAttributes, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';

export type Tone = 'neutral' | 'ok' | 'warn' | 'danger' | 'info';

export function Button({
  variant = 'default',
  size,
  className,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'default' | 'primary' | 'danger' | 'ghost'; size?: 'small' }) {
  const cls = ['acp-btn', variant !== 'default' ? `acp-btn--${variant}` : '', size === 'small' ? 'acp-btn--small' : '', className ?? ''].filter(Boolean).join(' ');
  return <button type="button" {...rest} className={cls} />;
}

export function Badge({ tone = 'neutral', children, title }: { tone?: Tone; children: ReactNode; title?: string }) {
  return (
    <span className={`acp-badge${tone === 'neutral' ? '' : ` acp-badge--${tone}`}`} title={title}>
      {children}
    </span>
  );
}

const STATUS_TONES: Record<string, Tone> = {
  production_active: 'ok',
  active: 'ok',
  succeeded: 'ok',
  managed: 'ok',
  approved: 'ok',
  validated: 'ok',
  dispatched: 'ok',
  in_sync: 'ok',
  allowed: 'ok',
  passed: 'ok',
  tested: 'info',
  submitted: 'info',
  in_review: 'info',
  sandbox_ready: 'info',
  integrated: 'info',
  running: 'info',
  pending: 'warn',
  waiting_approval: 'warn',
  observed: 'warn',
  draft: 'neutral',
  claimed: 'warn',
  correction_requested: 'warn',
  pending_verification: 'warn',
  unverified: 'warn',
  unknown: 'warn',
  outcome_unknown: 'danger',
  dispatching: 'info',
  suspended: 'danger',
  failed: 'danger',
  denied: 'danger',
  rejected: 'danger',
  drifted: 'danger',
  revoked: 'danger',
  expired: 'neutral',
  cancelled: 'neutral',
  superseded: 'neutral',
  withdrawn: 'neutral',
  retired: 'neutral',
  blocked: 'danger',
};

export function StatusPill({ status }: { status: string | undefined | null }) {
  const s = status ?? 'unknown';
  return <Badge tone={STATUS_TONES[s] ?? 'neutral'}>{s.replace(/_/g, ' ')}</Badge>;
}

export function Spinner({ label = 'Loading' }: { label?: string }) {
  return (
    <span role="status" aria-live="polite">
      <span className="acp-spinner" aria-hidden="true" /> <span className="acp-muted">{label}…</span>
    </span>
  );
}

export function EmptyState({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="acp-empty">
      <h3>{title}</h3>
      {children ? <div>{children}</div> : null}
      {action ? <div style={{ marginTop: 12 }}>{action}</div> : null}
    </div>
  );
}

export function ErrorState({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  const e = error as { code?: string; message?: string; requestId?: string } | undefined;
  return (
    <div className="acp-alert acp-alert--danger" role="alert">
      <p>
        <strong>{e?.code ?? 'error'}</strong>: {e?.message ?? String(error)}
        {e?.requestId ? <span className="acp-small"> (request {e.requestId})</span> : null}
      </p>
      {onRetry ? (
        <p style={{ marginTop: 8 }}>
          <Button size="small" onClick={onRetry}>
            Retry
          </Button>
        </p>
      ) : null}
    </div>
  );
}

export function Alert({ tone = 'info', children, role }: { tone?: Exclude<Tone, 'neutral'>; children: ReactNode; role?: 'alert' | 'status' }) {
  return (
    <div className={`acp-alert acp-alert--${tone}`} role={role}>
      {children}
    </div>
  );
}

export function Field({ label, hint, error, children, htmlFor }: { label: string; hint?: string; error?: string; children: ReactNode; htmlFor?: string }) {
  return (
    <div className="acp-field">
      <label htmlFor={htmlFor}>{label}</label>
      {children}
      {hint ? <span className="acp-hint">{hint}</span> : null}
      {error ? (
        <span className="acp-error" role="alert">
          {error}
        </span>
      ) : null}
    </div>
  );
}

export interface Column<T> {
  key: string;
  header: ReactNode;
  render: (row: T) => ReactNode;
  numeric?: boolean;
}

export function Table<T>({ caption, columns, rows, rowKey, empty }: { caption?: string; columns: Column<T>[]; rows: T[]; rowKey: (r: T, i: number) => string; empty?: ReactNode }) {
  if (rows.length === 0 && empty) return <>{empty}</>;
  return (
    <div className="acp-table-wrap">
      <table className="acp-table">
        {caption ? <caption>{caption}</caption> : null}
        <thead>
          <tr>
            {columns.map((c) => (
              <th key={c.key} scope="col" className={c.numeric ? 'num' : undefined}>
                {c.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={rowKey(r, i)}>
              {columns.map((c) => (
                <td key={c.key} className={c.numeric ? 'num' : undefined}>
                  {c.render(r)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function Tabs({ tabs, active, onChange, label }: { tabs: Array<{ id: string; label: string }>; active: string; onChange: (id: string) => void; label: string }) {
  const refs = useRef<Record<string, HTMLButtonElement | null>>({});
  const onKey = (e: ReactKeyboardEvent, idx: number) => {
    let next: number;
    if (e.key === 'ArrowRight') next = (idx + 1) % tabs.length;
    else if (e.key === 'ArrowLeft') next = (idx - 1 + tabs.length) % tabs.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = tabs.length - 1;
    else return;
    e.preventDefault();
    const t = tabs[next]!;
    onChange(t.id);
    refs.current[t.id]?.focus();
  };
  return (
    <div className="acp-tabs" role="tablist" aria-label={label}>
      {tabs.map((t, i) => (
        <button
          key={t.id}
          ref={(el) => {
            refs.current[t.id] = el;
          }}
          type="button"
          role="tab"
          id={`tab-${t.id}`}
          aria-selected={t.id === active}
          aria-controls={`panel-${t.id}`}
          tabIndex={t.id === active ? 0 : -1}
          className="acp-tab"
          onClick={() => onChange(t.id)}
          onKeyDown={(e) => onKey(e, i)}
        >
          {t.label}
        </button>
      ))}
    </div>
  );
}

export function TabPanel({ id, children }: { id: string; children: ReactNode }) {
  return (
    <div role="tabpanel" id={`panel-${id}`} aria-labelledby={`tab-${id}`} tabIndex={0}>
      {children}
    </div>
  );
}

/** Modal dialog with focus trap, Escape to close and focus restoration. */
export function Dialog({ open, title, onClose, children, actions }: { open: boolean; title: string; onClose: () => void; children: ReactNode; actions?: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const previous = useRef<Element | null>(null);
  useEffect(() => {
    if (!open) return;
    previous.current = document.activeElement;
    const el = ref.current;
    const focusables = () => Array.from(el?.querySelectorAll<HTMLElement>('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])') ?? []).filter((x) => !x.hasAttribute('disabled'));
    (focusables()[0] ?? el)?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      } else if (e.key === 'Tab') {
        const f = focusables();
        if (f.length === 0) return;
        const first = f[0]!;
        const last = f[f.length - 1]!;
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      (previous.current as HTMLElement | null)?.focus?.();
    };
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="acp-dialog-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="acp-dialog" role="dialog" aria-modal="true" aria-labelledby={titleId} ref={ref} tabIndex={-1}>
        <h2 id={titleId}>{title}</h2>
        <div>{children}</div>
        {actions ? <div className="acp-dialog__actions">{actions}</div> : null}
      </div>
    </div>
  );
}

export function Kpi({ label, value, note, tone }: { label: string; value: ReactNode; note?: ReactNode; tone?: Tone }) {
  return (
    <div className="acp-card acp-kpi">
      <span className="acp-kpi__label">{label}</span>
      <span className="acp-kpi__value" style={tone === 'danger' ? { color: 'var(--acp-danger)' } : undefined}>
        {value}
      </span>
      {note ? <span className="acp-kpi__note">{note}</span> : null}
    </div>
  );
}

export interface ChartSeries {
  label: string;
  values: Array<number | null>;
}

const CHART_COLORS = ['var(--acp-chart-1)', 'var(--acp-chart-2)', 'var(--acp-chart-3)', 'var(--acp-chart-4)'];

function niceMax(v: number): number {
  if (v <= 0) return 1;
  const p = Math.pow(10, Math.floor(Math.log10(v)));
  const n = v / p;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * p;
}

/** Grouped horizontal-axis bar chart. `description` must be a full text alternative. */
export function BarChart({ title, description, categories, series, format = String }: { title: string; description: string; categories: string[]; series: ChartSeries[]; format?: (v: number) => string }) {
  const id = useId();
  const w = 640;
  const h = 220;
  const pad = { l: 56, r: 8, t: 8, b: 44 };
  const max = niceMax(Math.max(0, ...series.flatMap((s) => s.values.map((v) => v ?? 0))));
  const groupW = (w - pad.l - pad.r) / Math.max(1, categories.length);
  const barW = Math.max(2, (groupW * 0.8) / Math.max(1, series.length));
  return (
    <figure style={{ margin: 0 }}>
      <svg className="acp-chart" viewBox={`0 0 ${w} ${h}`} role="img" aria-labelledby={`${id}-t ${id}-d`}>
        <title id={`${id}-t`}>{title}</title>
        <desc id={`${id}-d`}>{description}</desc>
        <line className="axis" x1={pad.l} x2={w - pad.r} y1={h - pad.b} y2={h - pad.b} />
        <text x={pad.l - 6} y={pad.t + 10} textAnchor="end">
          {format(max)}
        </text>
        <text x={pad.l - 6} y={h - pad.b} textAnchor="end">
          0
        </text>
        {categories.map((c, ci) => (
          <g key={c}>
            {series.map((s, si) => {
              const v = s.values[ci] ?? 0;
              const bh = ((h - pad.t - pad.b) * v) / max;
              return <rect key={si} x={pad.l + ci * groupW + groupW * 0.1 + si * barW} y={h - pad.b - bh} width={barW - 1} height={Math.max(0, bh)} fill={CHART_COLORS[si % CHART_COLORS.length]} />;
            })}
            <text x={pad.l + ci * groupW + groupW / 2} y={h - pad.b + 14} textAnchor="middle">
              {c.length > 14 ? `${c.slice(0, 13)}…` : c}
            </text>
          </g>
        ))}
      </svg>
      {series.length > 1 ? (
        <figcaption className="acp-legend">
          {series.map((s, i) => (
            <span key={s.label} style={{ ['--swatch' as string]: CHART_COLORS[i % CHART_COLORS.length] }}>
              {s.label}
            </span>
          ))}
        </figcaption>
      ) : null}
    </figure>
  );
}

export function LineChart({ title, description, categories, series, format = String }: { title: string; description: string; categories: string[]; series: ChartSeries[]; format?: (v: number) => string }) {
  const id = useId();
  const w = 640;
  const h = 220;
  const pad = { l: 56, r: 8, t: 8, b: 44 };
  const max = niceMax(Math.max(0, ...series.flatMap((s) => s.values.map((v) => v ?? 0))));
  const x = (i: number) => pad.l + (categories.length <= 1 ? (w - pad.l - pad.r) / 2 : (i * (w - pad.l - pad.r)) / (categories.length - 1));
  const y = (v: number) => h - pad.b - ((h - pad.t - pad.b) * v) / max;
  const step = Math.max(1, Math.ceil(categories.length / 8));
  return (
    <figure style={{ margin: 0 }}>
      <svg className="acp-chart" viewBox={`0 0 ${w} ${h}`} role="img" aria-labelledby={`${id}-t ${id}-d`}>
        <title id={`${id}-t`}>{title}</title>
        <desc id={`${id}-d`}>{description}</desc>
        <line className="axis" x1={pad.l} x2={w - pad.r} y1={h - pad.b} y2={h - pad.b} />
        <text x={pad.l - 6} y={pad.t + 10} textAnchor="end">
          {format(max)}
        </text>
        <text x={pad.l - 6} y={h - pad.b} textAnchor="end">
          0
        </text>
        {series.map((s, si) => {
          const pts = s.values.map((v, i) => (v === null ? null : `${x(i)},${y(v)}`)).filter(Boolean);
          return (
            <g key={s.label}>
              <polyline fill="none" stroke={CHART_COLORS[si % CHART_COLORS.length]} strokeWidth={2} points={pts.join(' ')} />
              {s.values.map((v, i) => (v === null ? null : <circle key={i} cx={x(i)} cy={y(v)} r={3} fill={CHART_COLORS[si % CHART_COLORS.length]} />))}
            </g>
          );
        })}
        {categories.map((c, i) =>
          i % step === 0 ? (
            <text key={c} x={x(i)} y={h - pad.b + 14} textAnchor="middle">
              {c}
            </text>
          ) : null,
        )}
      </svg>
      <figcaption className="acp-legend">
        {series.map((s, i) => (
          <span key={s.label} style={{ ['--swatch' as string]: CHART_COLORS[i % CHART_COLORS.length] }}>
            {s.label}
          </span>
        ))}
      </figcaption>
    </figure>
  );
}

/** Simple async state hook. */
/**
 * Background data refresh signal. Emitting asks every mounted `useAsync` to refetch quietly
 * (keeping current data on screen). Used by the interactive demo after simulation ticks.
 * Refreshes are skipped while the user is typing in a form field so edits are never lost.
 */
const refreshListeners = new Set<() => void>();
export const dataRefresh = {
  emit(): void {
    const el = typeof document !== 'undefined' ? document.activeElement : null;
    if (el && (el.tagName === 'TEXTAREA' || (el.tagName === 'INPUT' && (el as HTMLInputElement).type !== 'checkbox'))) return;
    refreshListeners.forEach((l) => l());
  },
  subscribe(l: () => void): () => void {
    refreshListeners.add(l);
    return () => refreshListeners.delete(l);
  },
};

export function useAsync<T>(fn: () => Promise<T>, deps: unknown[]): { data: T | undefined; error: unknown; loading: boolean; reload: () => void } {
  const [state, setState] = useState<{ data?: T; error?: unknown; loading: boolean }>({ loading: true });
  const [tick, setTick] = useState(0);
  const run = useCallback(fn, deps);
  useEffect(() => {
    let alive = true;
    setState((s) => ({ ...s, loading: true, error: undefined }));
    run().then(
      (data) => alive && setState({ data, loading: false }),
      (error: unknown) => alive && setState({ error, loading: false }),
    );
    return () => {
      alive = false;
    };
  }, [run, tick]);
  useEffect(() => {
    let alive = true;
    const unsubscribe = dataRefresh.subscribe(() => {
      run().then(
        (data) => alive && setState({ data, loading: false }),
        () => undefined, // keep showing the last good data on a failed background refresh
      );
    });
    return () => {
      alive = false;
      unsubscribe();
    };
  }, [run]);
  const reload = useCallback(() => setTick((t) => t + 1), []);
  return { data: state.data, error: state.error, loading: state.loading, reload };
}
