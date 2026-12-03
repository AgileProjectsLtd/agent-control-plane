// SPDX-License-Identifier: Apache-2.0
// Shared accessible UI primitives for the Agent Control Plane console.
import { useCallback, useEffect, useId, useRef, useState, type ButtonHTMLAttributes, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';

export type Tone = 'neutral' | 'ok' | 'warn' | 'danger' | 'info';

/**
 * Small inline icon set (24px grid, stroked with currentColor). Inline SVG keeps the console free of icon
 * fonts and third-party requests. Icons are decorative: pair them with visible or accessible text.
 */
const ICONS = {
  grid: (
    <>
      <rect x="3.5" y="3.5" width="7" height="7" rx="1.8" />
      <rect x="13.5" y="3.5" width="7" height="7" rx="1.8" />
      <rect x="3.5" y="13.5" width="7" height="7" rx="1.8" />
      <rect x="13.5" y="13.5" width="7" height="7" rx="1.8" />
    </>
  ),
  rows: <path d="M4 6.5h16M4 12h16M4 17.5h16" />,
  bot: (
    <>
      <rect x="5" y="8" width="14" height="11" rx="3" />
      <path d="M12 8V5.2" />
      <circle cx="12" cy="4" r="1.2" />
      <path d="M9.5 12.8v1.7M14.5 12.8v1.7M2.8 12.5v3M21.2 12.5v3" />
    </>
  ),
  flask: (
    <>
      <path d="M9.5 3h5M10.5 3v5.5L5.3 17.6A2.2 2.2 0 0 0 7.2 21h9.6a2.2 2.2 0 0 0 1.9-3.4L13.5 8.5V3" />
      <path d="M7.8 14.5h8.4" />
    </>
  ),
  approve: (
    <>
      <circle cx="9.5" cy="8" r="3.5" />
      <path d="M3.5 19.5c.8-3.2 3.1-5 6-5 1.2 0 2.3.3 3.2.9" />
      <path d="M15 17.5l2 2 3.5-4" />
    </>
  ),
  cpu: (
    <>
      <rect x="6.5" y="6.5" width="11" height="11" rx="2.2" />
      <path d="M10 3.5v3M14 3.5v3M10 17.5v3M14 17.5v3M3.5 10h3M3.5 14h3M17.5 10h3M17.5 14h3" />
    </>
  ),
  plug: <path d="M9 3.5v4M15 3.5v4M6.5 7.5h11v4a5.5 5.5 0 0 1-11 0v-4zM12 17v3.5" />,
  shield: (
    <>
      <path d="M12 3l7 2.7v5.5c0 4.3-2.8 7.9-7 9.8-4.2-1.9-7-5.5-7-9.8V5.7L12 3z" />
      <path d="M9 12l2.2 2.2L15.2 10" />
    </>
  ),
  wallet: (
    <>
      <path d="M4 7.5A2.5 2.5 0 0 1 6.5 5H17v3" />
      <rect x="4" y="8" width="16" height="11" rx="2.5" />
      <path d="M16 13.5h.01" />
    </>
  ),
  list: (
    <>
      <path d="M8.5 7h11M8.5 12h11M8.5 17h7" />
      <path d="M4.5 7h.01M4.5 12h.01M4.5 17h.01" />
    </>
  ),
  sliders: (
    <>
      <path d="M4 7h9M17 7h3M4 12h3M11 12h9M4 17h11M19 17h1" />
      <circle cx="15" cy="7" r="2" />
      <circle cx="9" cy="12" r="2" />
      <circle cx="17" cy="17" r="2" />
    </>
  ),
  gauge: (
    <>
      <path d="M4.6 17.5a8 8 0 1 1 14.8 0" />
      <path d="M12 14.5l3.6-4.7" />
      <circle cx="12" cy="14.5" r="1.3" />
      <path d="M4 21h16" />
    </>
  ),
  chart: (
    <>
      <path d="M3.5 20.5h17" />
      <rect x="5" y="13" width="3.5" height="7.5" rx="1" />
      <rect x="10.25" y="6.5" width="3.5" height="14" rx="1" />
      <rect x="15.5" y="10" width="3.5" height="10.5" rx="1" />
    </>
  ),
  trend: (
    <>
      <path d="M3.5 17 9 11.5l4 4L20.5 8" />
      <path d="M15 8h5.5v5.5" />
    </>
  ),
  users: (
    <>
      <circle cx="9" cy="8.5" r="3.2" />
      <path d="M3 19c.7-3 3-4.7 6-4.7s5.3 1.7 6 4.7" />
      <path d="M16 5.6a3.2 3.2 0 0 1 0 5.8M18 14.7c1.6.7 2.6 2.2 3 4.3" />
    </>
  ),
  dollar: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M14.8 9.4c-.5-.9-1.5-1.5-2.8-1.5-1.6 0-2.8.8-2.8 2.1 0 3 5.8 1.3 5.8 4.3 0 1.3-1.3 2.1-3 2.1-1.4 0-2.5-.6-3-1.6M12 6.2v1.7M12 16.4v1.4" />
    </>
  ),
  clock: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7.5V12l3 2" />
    </>
  ),
  alert: (
    <>
      <path d="M12 4 2.8 19.5h18.4L12 4z" />
      <path d="M12 10v4.5M12 17.2h.01" />
    </>
  ),
  lock: (
    <>
      <rect x="5" y="11" width="14" height="9" rx="2.5" />
      <path d="M8 11V8a4 4 0 0 1 8 0v3" />
    </>
  ),
  check: <path d="M5 12.5 9.5 17 19 7.5" />,
  x: <path d="M6.5 6.5l11 11M17.5 6.5l-11 11" />,
  plus: <path d="M12 5v14M5 12h14" />,
  arrow: <path d="M5 12h14M13 6l6 6-6 6" />,
  search: (
    <>
      <circle cx="11" cy="11" r="6.5" />
      <path d="M16 16l4.5 4.5" />
    </>
  ),
  download: <path d="M12 4v11M7.5 10.5 12 15l4.5-4.5M5 19.5h14" />,
  edit: (
    <>
      <path d="M4 20h4l10.5-10.5-4-4L4 16v4z" />
      <path d="M13 7l4 4" />
    </>
  ),
  activity: <path d="M3 12h4l2.5-6.5 5 13L17 12h4" />,
  compass: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M15.2 8.8l-1.7 4.7-4.7 1.7 1.7-4.7 4.7-1.7z" />
    </>
  ),
  reset: (
    <>
      <path d="M4.5 12a7.5 7.5 0 1 0 2.4-5.5" />
      <path d="M4.5 4.5v4.2h4.2" />
    </>
  ),
  logout: <path d="M9.5 4.5H6A1.5 1.5 0 0 0 4.5 6v12A1.5 1.5 0 0 0 6 19.5h3.5M15 8l4 4-4 4M19 12H9" />,
  play: <path d="M8 5.2v13.6a.6.6 0 0 0 .9.5l11-6.8a.6.6 0 0 0 0-1L8.9 4.7a.6.6 0 0 0-.9.5z" fill="currentColor" stroke="none" />,
  pause: (
    <>
      <rect x="6.5" y="5" width="3.8" height="14" rx="1.2" fill="currentColor" stroke="none" />
      <rect x="13.7" y="5" width="3.8" height="14" rx="1.2" fill="currentColor" stroke="none" />
    </>
  ),
  step: (
    <>
      <path d="M6 5.6v12.8a.6.6 0 0 0 .9.5l9-6.4a.6.6 0 0 0 0-1l-9-6.4a.6.6 0 0 0-.9.5z" fill="currentColor" stroke="none" />
      <path d="M18.5 5.5v13" />
    </>
  ),
} as const;

export type IconName = keyof typeof ICONS;

export function Icon({ name, size = 18, className }: { name: IconName; size?: number; className?: string }) {
  return (
    <svg
      className={`acp-icon${className ? ` ${className}` : ''}`}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {ICONS[name]}
    </svg>
  );
}

/** Initials for a person or id: "Lena Brandt" and "lena.brandt" both give "LB". */
export function initials(name: string): string {
  // An email address contributes its local part only.
  const parts = (name.split('@')[0] ?? name).split(/[\s._-]+/).filter(Boolean);
  const first = parts[0]?.[0] ?? '?';
  const last = parts.length > 1 ? (parts[parts.length - 1]?.[0] ?? '') : '';
  return (first + last).toUpperCase();
}

export function Avatar({ name, tone = 'sky', size }: { name: string; tone?: 'sky' | 'violet'; size?: 'small' }) {
  return (
    <span className={`acp-avatar${tone === 'violet' ? ' acp-avatar--violet' : ''}${size === 'small' ? ' acp-avatar--small' : ''}`} aria-hidden="true">
      {initials(name)}
    </span>
  );
}

export function Chip({ tone = 'neutral', children, title }: { tone?: 'neutral' | 'warn' | 'accent'; children: ReactNode; title?: string }) {
  return (
    <span className={`acp-chip${tone === 'neutral' ? '' : ` acp-chip--${tone}`}`} title={title}>
      {children}
    </span>
  );
}

/** Progress meter for a 0–100 percentage; `label` is the full text alternative. */
export function Meter({ percent, label, tone = 'neutral' }: { percent: number; label: string; tone?: 'neutral' | 'warn' | 'danger' }) {
  const clamped = Math.max(0, Math.min(100, percent));
  return (
    <div className={`acp-meter${tone === 'neutral' ? '' : ` acp-meter--${tone}`}`} role="img" aria-label={label}>
      <span style={{ width: `${clamped}%` }} />
    </div>
  );
}

/** Segmented control for switching between a few views; each option is a toggle button. */
export function Segmented<T extends string>({ label, options, value, onChange }: { label: string; options: Array<{ id: T; label: string; icon?: IconName }>; value: T; onChange: (id: T) => void }) {
  return (
    <div className="acp-seg" role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o.id} type="button" aria-pressed={o.id === value} onClick={() => onChange(o.id)}>
          {o.icon ? <Icon name={o.icon} size={15} /> : null}
          {o.label}
        </button>
      ))}
    </div>
  );
}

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
      {action ? <div className="acp-empty__action">{action}</div> : null}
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

export type SortValue = string | number | null | undefined;
export type SortDir = 'asc' | 'desc';

export interface Column<T> {
  key: string;
  header: ReactNode;
  render: (row: T) => ReactNode;
  numeric?: boolean;
  /** Makes the column sortable by clicking its header. Missing values always sort last. */
  sortValue?: (row: T) => SortValue;
}

export function compareSortValues(a: SortValue, b: SortValue, dir: SortDir): number {
  const am = a === null || a === undefined || a === '';
  const bm = b === null || b === undefined || b === '';
  if (am || bm) return am && bm ? 0 : am ? 1 : -1;
  const c = typeof a === 'number' && typeof b === 'number' ? a - b : String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: 'base' });
  return dir === 'asc' ? c : -c;
}

export function Table<T>({
  caption,
  columns,
  rows,
  rowKey,
  empty,
  defaultSort,
  nowrap,
}: {
  caption?: string;
  columns: Column<T>[];
  rows: T[];
  rowKey: (r: T, i: number) => string;
  empty?: ReactNode;
  defaultSort?: { key: string; dir: SortDir };
  /** Keep every cell on one line; the table scrolls sideways when it does not fit. */
  nowrap?: boolean;
}) {
  const [sort, setSort] = useState<{ key: string; dir: SortDir } | undefined>(defaultSort);
  const sortBy = sort ? columns.find((c) => c.key === sort.key)?.sortValue : undefined;
  const sorted =
    sort && sortBy
      ? rows
          .map((r, i) => ({ r, i }))
          .sort((a, b) => compareSortValues(sortBy(a.r), sortBy(b.r), sort.dir) || a.i - b.i)
          .map((x) => x.r)
      : rows;
  if (rows.length === 0 && empty) return <>{empty}</>;
  const toggle = (c: Column<T>) =>
    setSort((cur) => (cur?.key === c.key ? { key: c.key, dir: cur.dir === 'asc' ? 'desc' : 'asc' } : { key: c.key, dir: c.numeric ? 'desc' : 'asc' }));
  return (
    <div className="acp-table-wrap">
      <table className={`acp-table${nowrap ? ' acp-table--nowrap' : ''}`}>
        {caption ? <caption>{caption}</caption> : null}
        <thead>
          <tr>
            {columns.map((c) => {
              const active = sort?.key === c.key;
              return (
                <th key={c.key} scope="col" className={c.numeric ? 'num' : undefined} aria-sort={c.sortValue ? (active ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none') : undefined}>
                  {c.sortValue ? (
                    <button type="button" className="acp-th-sort" onClick={() => toggle(c)}>
                      {c.header}
                      <span className="acp-th-sort__arrow" aria-hidden="true">
                        {active && sort.dir === 'desc' ? '▼' : '▲'}
                      </span>
                    </button>
                  ) : (
                    c.header
                  )}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {sorted.map((r, i) => (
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
export function Dialog({ open, title, onClose, children, actions, wide }: { open: boolean; title: string; onClose: () => void; children: ReactNode; actions?: ReactNode; wide?: boolean }) {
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
      <div className={`acp-dialog${wide ? ' acp-dialog--wide' : ''}`} role="dialog" aria-modal="true" aria-labelledby={titleId} ref={ref} tabIndex={-1}>
        <h2 id={titleId}>{title}</h2>
        <div>{children}</div>
        {actions ? <div className="acp-dialog__actions">{actions}</div> : null}
      </div>
    </div>
  );
}

export type KpiAccent = 'hero' | 'cobalt' | 'sky' | 'violet' | 'ok' | 'amber';

export function Kpi({ label, value, note, tone, icon, accent = 'cobalt' }: { label: string; value: ReactNode; note?: ReactNode; tone?: Tone; icon?: IconName; accent?: KpiAccent }) {
  return (
    <div className={`acp-card acp-kpi${accent === 'cobalt' ? '' : ` acp-kpi--${accent}`}`}>
      {icon ? (
        <span className="acp-kpi__icon">
          <Icon name={icon} size={19} />
        </span>
      ) : null}
      <span className="acp-kpi__label">{label}</span>
      <span className={`acp-kpi__value${tone === 'danger' ? ' acp-kpi__value--danger' : ''}`}>{value}</span>
      {note ? <span className="acp-kpi__note">{note}</span> : null}
    </div>
  );
}

export interface ChartSeries {
  label: string;
  values: Array<number | null>;
}

const CHART_COLORS = ['var(--acp-chart-1)', 'var(--acp-chart-2)', 'var(--acp-chart-3)', 'var(--acp-chart-4)'];
const GRID_STEPS = [0.25, 0.5, 0.75, 1];

function niceMax(v: number): number {
  if (v <= 0) return 1;
  const p = Math.pow(10, Math.floor(Math.log10(v)));
  const n = v / p;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * p;
}

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, Math.max(1, max - 1))}…` : text);

function Legend({ series }: { series: ChartSeries[] }) {
  return (
    <figcaption className="acp-legend">
      {series.map((s, i) => (
        <span key={s.label} style={{ ['--swatch' as string]: CHART_COLORS[i % CHART_COLORS.length] }}>
          {s.label}
        </span>
      ))}
    </figcaption>
  );
}

/**
 * Grouped bar chart. Up to eight categories are drawn as columns; longer lists become horizontal bars so
 * every category label stays readable. `description` must be a full text alternative.
 */
export interface ChartProps {
  title: string;
  description: string;
  categories: string[];
  series: ChartSeries[];
  format?: (v: number) => string;
  /** Draw for a full-width card (twice the usual drawing width at the same height). */
  wide?: boolean;
}

export function BarChart({ title, description, categories, series, format = String, wide }: ChartProps) {
  const id = useId();
  const max = niceMax(Math.max(0, ...series.flatMap((s) => s.values.map((v) => v ?? 0))));
  const w = wide ? 1280 : 640;
  const horizontal = categories.length > 8;
  if (horizontal) {
    const rowH = Math.max(22, 12 * series.length + 10);
    const pad = { l: 168, r: 64, t: 6, b: 6 };
    const h = pad.t + pad.b + rowH * categories.length;
    const barH = Math.min(12, (rowH - 8) / Math.max(1, series.length));
    const span = w - pad.l - pad.r;
    return (
      <figure className="acp-figure">
        <svg className="acp-chart" viewBox={`0 0 ${w} ${h}`} role="img" aria-labelledby={`${id}-t ${id}-d`}>
          <title id={`${id}-t`}>{title}</title>
          <desc id={`${id}-d`}>{description}</desc>
          {categories.map((c, ci) => {
            const top = pad.t + ci * rowH;
            return (
              <g key={c}>
                <text x={pad.l - 10} y={top + rowH / 2 + 4} textAnchor="end">
                  {clip(c, 26)}
                </text>
                {series.map((s, si) => {
                  const v = s.values[ci];
                  const bw = v === null || v === undefined ? 0 : (span * v) / max;
                  const y = top + (rowH - barH * series.length) / 2 + si * barH;
                  return (
                    <g key={si}>
                      <rect x={pad.l} y={y} width={Math.max(v ? 2 : 0, bw)} height={barH - 2} rx={Math.min(4, (barH - 2) / 2)} fill={CHART_COLORS[si % CHART_COLORS.length]} />
                      {series.length === 1 ? (
                        <text x={pad.l + Math.max(v ? 2 : 0, bw) + 6} y={y + barH / 2 + 3}>
                          {v === null || v === undefined ? 'N/A' : format(v)}
                        </text>
                      ) : null}
                    </g>
                  );
                })}
              </g>
            );
          })}
        </svg>
        {series.length > 1 ? <Legend series={series} /> : null}
      </figure>
    );
  }
  const h = 300;
  const pad = { l: 60, r: 8, t: 12, b: 34 };
  const plotH = h - pad.t - pad.b;
  const groupW = (w - pad.l - pad.r) / Math.max(1, categories.length);
  const barW = Math.min(56, Math.max(2, (groupW * 0.72) / Math.max(1, series.length)));
  const groupPad = (groupW - barW * series.length) / 2;
  return (
    <figure className="acp-figure">
      <svg className="acp-chart" viewBox={`0 0 ${w} ${h}`} role="img" aria-labelledby={`${id}-t ${id}-d`}>
        <title id={`${id}-t`}>{title}</title>
        <desc id={`${id}-d`}>{description}</desc>
        <defs>
          {CHART_COLORS.map((c, i) => (
            <linearGradient key={c} id={`${id}-g${i}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor={c} />
              <stop offset="1" stopColor={c} stopOpacity={0.62} />
            </linearGradient>
          ))}
        </defs>
        {GRID_STEPS.map((g) => (
          <g key={g}>
            <line className="grid" x1={pad.l} x2={w - pad.r} y1={pad.t + plotH * (1 - g)} y2={pad.t + plotH * (1 - g)} />
            <text x={pad.l - 8} y={pad.t + plotH * (1 - g) + 4} textAnchor="end">
              {format(max * g)}
            </text>
          </g>
        ))}
        <line className="axis" x1={pad.l} x2={w - pad.r} y1={h - pad.b} y2={h - pad.b} />
        {categories.map((c, ci) => (
          <g key={c}>
            {series.map((s, si) => {
              const v = s.values[ci] ?? 0;
              const bh = (plotH * v) / max;
              return <rect key={si} x={pad.l + ci * groupW + groupPad + si * barW} y={h - pad.b - bh} width={Math.max(1, barW - 2)} height={Math.max(0, bh)} rx={Math.min(5, bh / 2, barW / 2)} fill={`url(#${id}-g${si % CHART_COLORS.length})`} />;
            })}
            <text x={pad.l + ci * groupW + groupW / 2} y={h - pad.b + 16} textAnchor="middle">
              {clip(c, Math.max(4, Math.floor(groupW / 6.4)))}
            </text>
          </g>
        ))}
      </svg>
      {series.length > 1 ? <Legend series={series} /> : null}
    </figure>
  );
}

export function LineChart(props: ChartProps) {
  // One period has no trend to draw: show the values as bars instead of isolated dots.
  return props.categories.length === 1 ? <BarChart {...props} /> : <TrendChart {...props} />;
}

function TrendChart({ title, description, categories, series, format = String, wide }: ChartProps) {
  const id = useId();
  const w = wide ? 1280 : 640;
  const h = 300;
  const pad = { l: 60, r: 12, t: 12, b: 34 };
  const plotH = h - pad.t - pad.b;
  const max = niceMax(Math.max(0, ...series.flatMap((s) => s.values.map((v) => v ?? 0))));
  const x = (i: number) => pad.l + (categories.length <= 1 ? (w - pad.l - pad.r) / 2 : (i * (w - pad.l - pad.r)) / (categories.length - 1));
  const y = (v: number) => h - pad.b - (plotH * v) / max;
  const step = Math.max(1, Math.ceil(categories.length / (wide ? 14 : 7)));
  const dense = categories.length > 16;
  return (
    <figure className="acp-figure">
      <svg className="acp-chart" viewBox={`0 0 ${w} ${h}`} role="img" aria-labelledby={`${id}-t ${id}-d`}>
        <title id={`${id}-t`}>{title}</title>
        <desc id={`${id}-d`}>{description}</desc>
        <defs>
          {CHART_COLORS.map((c, i) => (
            <linearGradient key={c} id={`${id}-a${i}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor={c} stopOpacity={0.28} />
              <stop offset="1" stopColor={c} stopOpacity={0} />
            </linearGradient>
          ))}
        </defs>
        {GRID_STEPS.map((g) => (
          <g key={g}>
            <line className="grid" x1={pad.l} x2={w - pad.r} y1={pad.t + plotH * (1 - g)} y2={pad.t + plotH * (1 - g)} />
            <text x={pad.l - 8} y={pad.t + plotH * (1 - g) + 4} textAnchor="end">
              {format(max * g)}
            </text>
          </g>
        ))}
        <line className="axis" x1={pad.l} x2={w - pad.r} y1={h - pad.b} y2={h - pad.b} />
        {series.map((s, si) => {
          const known = s.values.map((v, i) => (v === null ? null : { x: x(i), y: y(v) })).filter((p): p is { x: number; y: number } => p !== null);
          const pts = known.map((p) => `${p.x},${p.y}`).join(' ');
          const colour = CHART_COLORS[si % CHART_COLORS.length];
          const first = known[0];
          const last = known[known.length - 1];
          return (
            <g key={s.label}>
              {series.length === 1 && first && last && known.length > 1 ? <polygon fill={`url(#${id}-a${si % CHART_COLORS.length})`} points={`${first.x},${h - pad.b} ${pts} ${last.x},${h - pad.b}`} /> : null}
              <polyline fill="none" stroke={colour} strokeWidth={2.4} strokeLinejoin="round" strokeLinecap="round" points={pts} />
              {dense ? (last ? <circle cx={last.x} cy={last.y} r={3.5} fill={colour} /> : null) : known.map((p, i) => <circle key={i} cx={p.x} cy={p.y} r={3} fill={colour} />)}
            </g>
          );
        })}
        {categories.map((c, i) =>
          i % step === 0 ? (
            <text key={c} x={x(i)} y={h - pad.b + 16} textAnchor={i === 0 ? 'start' : i === categories.length - 1 ? 'end' : 'middle'}>
              {/^\d{4}-\d{2}-\d{2}$/.test(c) ? c.slice(5) : c}
            </text>
          ) : null,
        )}
      </svg>
      {series.length > 1 ? <Legend series={series} /> : null}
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
