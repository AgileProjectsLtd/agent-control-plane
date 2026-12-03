// SPDX-License-Identifier: Apache-2.0
// Dashboard charts. A chart is drawn at the measured pixel size of its container, so its text keeps one size
// at every width and the plot fills the card it sits in. Each chart carries a text alternative
// (`description`); callers also offer the same data as a table.
import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode, type RefObject } from 'react';

export interface ChartSeries {
  label: string;
  values: Array<number | null>;
}

export interface ChartProps {
  title: string;
  /** Full text alternative for the chart. */
  description: string;
  categories: string[];
  series: ChartSeries[];
  /** Exact value, for tooltips and direct labels. */
  format?: (v: number) => string;
  /** Unit written on axis ticks: a prefix such as "$" and a suffix such as "%". */
  axisPrefix?: string;
  axisSuffix?: string;
  /** The last category is still in progress (today, this month): drawn as a dashed tail and labelled "so far". */
  partialLast?: boolean;
}

/** Categorical series colours in fixed order (validated for colour-vision deficiency in light and dark). */
const SERIES = ['var(--acp-chart-1)', 'var(--acp-chart-2)', 'var(--acp-chart-3)', 'var(--acp-chart-4)'];
/** A series past the validated slots takes a neutral rather than a repeated hue. */
const colour = (i: number) => SERIES[i] ?? 'var(--acp-chart-rest)';

/** Chart text sizes in pixels. Category labels may step down once to fit before the chart changes form. */
const FONT = 12;
const FONT_MIN = 11;
/** Advance of one tabular digit at the chart font size, for sizing the value-axis gutter. */
const DIGIT = 7.2;
const RIGHT = 8;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Short and full display forms of an ISO day ("2026-11-24") or month ("2026-11"); other text is unchanged. */
export function chartDate(category: string): { short: string; full: string } {
  const m = /^(\d{4})-(\d{2})(?:-(\d{2}))?$/.exec(category);
  const month = m ? MONTHS[Number(m[2]) - 1] : undefined;
  if (!m || !month) return { short: category, full: category };
  if (!m[3]) return { short: `${month} ${m[1]}`, full: `${month} ${m[1]}` };
  const day = Number(m[3]);
  return { short: `${month} ${day}`, full: `${month} ${day}, ${m[1]}` };
}

/**
 * A value axis from zero: the smallest clean step (1, 2, 2.5 or 5 times a power of ten) that covers the
 * largest value in at most five intervals, so the tallest mark reaches most of the plot.
 */
export function niceScale(maxValue: number, wholeNumbers = false): { top: number; ticks: number[] } {
  if (!(maxValue > 0) || !Number.isFinite(maxValue)) return { top: 1, ticks: [0, 1] };
  const exponent = Math.floor(Math.log10(maxValue));
  for (const e of [exponent - 1, exponent, exponent + 1]) {
    for (const mult of [1, 2, 2.5, 5]) {
      const step = mult * Math.pow(10, e);
      if (wholeNumbers && !Number.isInteger(step)) continue;
      const count = Math.ceil(maxValue / step - 1e-9);
      if (count > 5) continue;
      // Rounded to drop binary floating-point noise (0.1 * 3), so ticks print and compare cleanly.
      const ticks = Array.from({ length: count + 1 }, (_, i) => Number((step * i).toPrecision(12)));
      return { top: ticks[count] ?? step * count, ticks };
    }
  }
  return { top: maxValue, ticks: [0, maxValue] };
}

/** Axis tick text: whole values below 10,000, compact (10K, 1.5M) on an axis that reaches it. */
function axisFormat(top: number, prefix = '', suffix = ''): (v: number) => string {
  const compact = top >= 10_000;
  const nf = new Intl.NumberFormat('en-US', compact ? { notation: 'compact', maximumFractionDigits: 1 } : { maximumFractionDigits: 2 });
  return (v) => `${prefix}${nf.format(v)}${suffix}`;
}

/** A smooth line through the points that never overshoots them (monotone cubic interpolation). */
export function monotonePath(pts: Array<{ x: number; y: number }>): string {
  const n = pts.length;
  const first = pts[0];
  if (!first) return '';
  if (n < 3) return pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x},${p.y}`).join(' ');
  const dx: number[] = [];
  const slope: number[] = [];
  for (let i = 0; i < n - 1; i++) {
    const a = pts[i]!;
    const b = pts[i + 1]!;
    dx.push(b.x - a.x);
    slope.push((b.y - a.y) / (b.x - a.x || 1));
  }
  const m: number[] = [slope[0]!];
  for (let i = 1; i < n - 1; i++) m.push(slope[i - 1]! * slope[i]! <= 0 ? 0 : (slope[i - 1]! + slope[i]!) / 2);
  m.push(slope[n - 2]!);
  for (let i = 0; i < n - 1; i++) {
    const s = slope[i]!;
    if (s === 0) {
      m[i] = 0;
      m[i + 1] = 0;
      continue;
    }
    const a = m[i]! / s;
    const b = m[i + 1]! / s;
    const d = a * a + b * b;
    if (d > 9) {
      const t = 3 / Math.sqrt(d);
      m[i] = t * a * s;
      m[i + 1] = t * b * s;
    }
  }
  let d = `M${first.x},${first.y}`;
  for (let i = 0; i < n - 1; i++) {
    const a = pts[i]!;
    const b = pts[i + 1]!;
    const h = dx[i]! / 3;
    d += ` C${a.x + h},${a.y + m[i]! * h} ${b.x - h},${b.y - m[i + 1]! * h} ${b.x},${b.y}`;
  }
  return d;
}

let ruler: CanvasRenderingContext2D | null | undefined;
/** Rendered width of text in the chart font. Estimated where there is no canvas (tests, server rendering). */
function textWidth(text: string, size: number, weight: number, family: string): number {
  if (ruler === undefined) ruler = typeof document === 'undefined' ? null : document.createElement('canvas').getContext('2d');
  if (!ruler) return text.length * size * 0.56;
  ruler.font = `${weight} ${size}px ${family || 'sans-serif'}`;
  return ruler.measureText(text).width;
}

/**
 * Category text on one line, or two broken at a space or hyphen, each no wider than `room` as measured by
 * `width`. Returns null when it cannot fit without cutting a word: the caller then changes form instead of
 * clipping the label.
 */
export function wrapToWidth(text: string, room: number, width: (t: string) => number): string[] | null {
  if (width(text) <= room) return [text];
  const tokens = text.match(/[^\s-]+-?\s*/g) ?? [text];
  let first = '';
  let i = 0;
  while (i < tokens.length && width((first + tokens[i]).trimEnd()) <= room) first += tokens[i++];
  const rest = tokens.slice(i).join('').trimEnd();
  if (!first || !rest) return null;
  return width(rest) <= room ? [first.trimEnd(), rest] : null;
}

interface LabelFit {
  lines: string[][];
  size: number;
}

/** Category labels for columns `slot` pixels apart, at the largest allowed text size at which all of them fit. */
function fitLabels(categories: string[], slot: number, family: string): LabelFit | null {
  for (const size of [FONT, FONT_MIN]) {
    // Neighbouring labels keep a clear gap: 8px at full size, 5px at the smaller one.
    const room = slot - (size === FONT ? 8 : 5);
    const lines = categories.map((c) => wrapToWidth(c, room, (t) => textWidth(t, size, 500, family)));
    if (lines.every((l): l is string[] => l !== null)) return { lines, size };
  }
  return null;
}

interface Box {
  w: number;
  h: number;
  /** The element's computed font family, for measuring chart text. */
  font: string;
}

/** The rendered size of an element, tracked as it changes. Zero until the element has been measured. */
function useBox<T extends HTMLElement>(): [RefObject<T | null>, Box] {
  const ref = useRef<T | null>(null);
  const [box, setBox] = useState<Box>({ w: 0, h: 0, font: '' });
  // Measured before paint, so a chart never shows at a stale size.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      const r = el.getBoundingClientRect();
      const next = { w: Math.round(r.width), h: Math.round(r.height), font: getComputedStyle(el).fontFamily };
      setBox((prev) => (prev.w === next.w && prev.h === next.h && prev.font === next.font ? prev : next));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return [ref, box];
}

/** Which category the pointer or keyboard is reading. Arrow keys move it; Escape or leaving clears it. */
function useActive(count: number, indexAt: (px: number) => number) {
  const [active, setActive] = useState<number | null>(null);
  const clamp = (i: number) => Math.max(0, Math.min(count - 1, i));
  return {
    active: active !== null && active < count ? active : null,
    bind: {
      tabIndex: 0,
      onPointerMove: (e: PointerEvent<HTMLDivElement>) => setActive(clamp(indexAt(e.clientX - e.currentTarget.getBoundingClientRect().left))),
      onPointerLeave: () => setActive(null),
      onBlur: () => setActive(null),
      onKeyDown: (e: KeyboardEvent<HTMLDivElement>) => {
        if (e.key === 'Escape') return setActive(null);
        const next = e.key === 'ArrowRight' ? clamp((active ?? -1) + 1) : e.key === 'ArrowLeft' ? clamp((active ?? count) - 1) : e.key === 'Home' ? 0 : e.key === 'End' ? count - 1 : null;
        if (next === null) return;
        e.preventDefault();
        setActive(next);
      },
    },
  };
}

interface TipRow {
  label: string;
  value: string;
  colour: string;
}

/** Hover and keyboard readout: the value leads, the series name follows. */
function Tip({ x, y, left, heading, rows }: { x: number; y: number; left: boolean; heading: string; rows: TipRow[] }) {
  return (
    <div className={`acp-tip${left ? ' acp-tip--left' : ''}`} style={{ left: x, top: y }} role="status">
      <div className="acp-tip__head">{heading}</div>
      {rows.map((r) => (
        <div className="acp-tip__row" key={r.label}>
          <span className="acp-tip__key" style={{ background: r.colour }} />
          <strong>{r.value}</strong>
          <span>{r.label}</span>
        </div>
      ))}
    </div>
  );
}

function Legend({ series, line, note }: { series: ChartSeries[]; line?: boolean; note?: ReactNode }) {
  if (series.length < 2 && !note) return null;
  return (
    <figcaption className={`acp-legend${line ? ' acp-legend--line' : ''}`}>
      {series.length > 1
        ? series.map((s, i) => (
            <span key={s.label} style={{ ['--swatch' as string]: colour(i) }}>
              {s.label}
            </span>
          ))
        : null}
      {note ? <span className="acp-legend__note">{note}</span> : null}
    </figcaption>
  );
}

/** Tooltip rows for one category: every series, with N/A where a value is unknown. */
function readout(series: ChartSeries[], index: number, format: (v: number) => string): TipRow[] {
  return series.map((s, si) => {
    const v = s.values[index];
    return { label: s.label, value: v === null || v === undefined ? 'N/A' : format(v), colour: colour(si) };
  });
}

const known = (values: Array<number | null>) => values.filter((v): v is number => v !== null && Number.isFinite(v));

/** The value axis for a set of series: scale, tick text and the width its labels need. */
function valueAxis(series: ChartSeries[], prefix?: string, suffix?: string) {
  const values = series.flatMap((s) => known(s.values));
  const { top, ticks } = niceScale(Math.max(0, ...values), values.every(Number.isInteger));
  const tick = axisFormat(top, prefix, suffix);
  const gutter = Math.ceil(Math.max(...ticks.map((t) => tick(t).length)) * DIGIT) + 14;
  return { top, ticks, tick, gutter };
}

function Axis({ ticks, tick, y, x1, x2 }: { ticks: number[]; tick: (v: number) => string; y: (v: number) => number; x1: number; x2: number }) {
  return (
    <g aria-hidden="true">
      {ticks.map((t) => (
        <g key={t}>
          <line className={t === 0 ? 'axis' : 'grid'} x1={x1} x2={x2} y1={Math.round(y(t)) + 0.5} y2={Math.round(y(t)) + 0.5} />
          <text className="tick" x={x1 - 10} y={y(t) + 4} textAnchor="end">
            {tick(t)}
          </text>
        </g>
      ))}
    </g>
  );
}

/** One value: the number is the chart. */
function Figure({ title, description, value, label }: { title: string; description: string; value: string; label: string }) {
  return (
    <figure className="acp-figure">
      <div className="acp-chart-single" role="img" aria-label={`${title}. ${description}`}>
        <strong>{value}</strong>
        <span>{label}</span>
      </div>
    </figure>
  );
}

interface Row {
  label: string;
  bars: Array<{ value: number | null; colour: string }>;
}

/** Ranked horizontal bars with the value at each tip. Text is laid out by the browser, so labels never clip. */
function Rows({ title, description, rows, format, legend }: { title: string; description: string; rows: Row[]; format: (v: number) => string; legend?: ChartSeries[] }) {
  const max = Math.max(0, ...rows.flatMap((r) => known(r.bars.map((b) => b.value))));
  const text = (v: number | null) => (v === null ? 'N/A' : format(v));
  const valueWidth = Math.max(3, ...rows.flatMap((r) => r.bars.map((b) => text(b.value).length)));
  return (
    <figure className="acp-figure">
      <div className="acp-hbars" role="img" aria-label={`${title}. ${description}`} style={{ ['--vw' as string]: `${valueWidth}ch` }}>
        {rows.map((r) => (
          <div className="acp-hbar" key={r.label}>
            <span className="acp-hbar__label">{r.label}</span>
            <span className="acp-hbar__lines">
              {r.bars.map((b, i) => (
                <span className="acp-hbar__line" key={i}>
                  <span className="acp-hbar__plot">{b.value ? <span className="acp-hbar__fill" style={{ width: `${max > 0 ? Math.max(0.5, (100 * b.value) / max) : 0}%`, ['--c' as string]: b.colour }} /> : null}</span>
                  <span className="acp-hbar__value">{text(b.value)}</span>
                </span>
              ))}
            </span>
          </div>
        ))}
      </div>
      {legend ? <Legend series={legend} /> : null}
    </figure>
  );
}

/** Each series of a single period as a headline figure over a bar in proportion to the largest. */
function Figures({ title, description, caption, items }: { title: string; description: string; caption: string; items: Array<{ label: string; value: number | null; text: string; colour: string }> }) {
  const max = Math.max(0, ...known(items.map((i) => i.value)));
  return (
    <figure className="acp-figure">
      <div className="acp-figures" role="img" aria-label={`${title}. ${description}`}>
        <p className="acp-hbars__caption">{caption}</p>
        {items.map((i) => (
          <div className="acp-figures__item" key={i.label}>
            <span className="acp-figures__label">{i.label}</span>
            <strong>{i.text}</strong>
            <span className="acp-hbar__plot">{i.value ? <span className="acp-hbar__fill" style={{ width: `${max > 0 ? Math.max(0.5, (100 * i.value) / max) : 0}%`, ['--c' as string]: i.colour }} /> : null}</span>
          </div>
        ))}
      </div>
    </figure>
  );
}

function Columns({ title, description, categories, series, format = String, axisPrefix, axisSuffix, labels }: ChartProps & { labels: LabelFit }) {
  const id = useId();
  const [ref, { w, h, font }] = useBox<HTMLDivElement>();
  const { top, ticks, tick, gutter } = valueAxis(series, axisPrefix, axisSuffix);
  const n = categories.length;
  const k = series.length;
  const slot = Math.max(1, (w - gutter - RIGHT) / n);
  const lineHeight = labels.size + 3;
  const pad = { l: gutter, r: RIGHT, t: 26, b: 14 + lineHeight * Math.max(...labels.lines.map((l) => l.length)) };
  const base = h - pad.b;
  const plotH = Math.max(1, base - pad.t);
  const y = (v: number) => base - (plotH * v) / top;
  const gap = 2;
  const barW = k === 1 ? Math.min(36, Math.max(12, slot * 0.32)) : Math.min(24, Math.max(6, (slot * 0.64 - gap * (k - 1)) / k));
  const groupW = barW * k + gap * (k - 1);
  const { active, bind } = useActive(n, (px) => Math.floor((px - pad.l) / slot));
  const centre = (ci: number) => pad.l + slot * (ci + 0.5);
  const column = (x: number, v: number) => {
    const yTop = y(v);
    const r = Math.min(4, barW / 2, base - yTop);
    return `M${x},${base} V${yTop + r} Q${x},${yTop} ${x + r},${yTop} H${x + barW - r} Q${x + barW},${yTop} ${x + barW},${yTop + r} V${base} Z`;
  };
  return (
    <figure className="acp-figure">
      <div className="acp-chart-box" ref={ref} role="group" aria-label={`${title}. Use the arrow keys to read each value.`} {...bind}>
        {w > 0 && h > 0 ? (
          <svg className="acp-chart" width={w} height={h} role="img" aria-labelledby={`${id}-t ${id}-d`}>
            <title id={`${id}-t`}>{title}</title>
            <desc id={`${id}-d`}>{description}</desc>
            <defs>
              {series.map((_, si) => (
                <linearGradient key={si} id={`${id}-g${si}`} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0" stopColor={colour(si)} />
                  <stop offset="1" stopColor={colour(si)} stopOpacity={0.55} />
                </linearGradient>
              ))}
            </defs>
            <Axis ticks={ticks} tick={tick} y={y} x1={pad.l} x2={w - pad.r} />
            {active !== null ? <rect className="band" x={pad.l + slot * active + 3} y={pad.t - 16} width={Math.max(0, slot - 6)} height={plotH + 16} rx={8} /> : null}
            {categories.map((c, ci) => {
              const x0 = centre(ci) - groupW / 2;
              const single = k === 1 ? (series[0]?.values[ci] ?? null) : null;
              const cap = single === null ? null : format(single);
              return (
                <g key={c}>
                  {series.map((s, si) => {
                    const v = s.values[ci];
                    return v ? <path key={si} className={`col${active !== null && active !== ci ? ' col--dim' : ''}`} d={column(x0 + si * (barW + gap), v)} fill={`url(#${id}-g${si})`} /> : null;
                  })}
                  {cap !== null && single !== null && textWidth(cap, FONT, 650, font) <= slot - 4 ? (
                    <text className="cap" x={centre(ci)} y={y(single) - 8} textAnchor="middle">
                      {cap}
                    </text>
                  ) : null}
                  <text className="cat" x={centre(ci)} y={base + 6 + labels.size} textAnchor="middle" style={{ fontSize: labels.size }}>
                    {labels.lines[ci]?.map((line, li) => (
                      <tspan key={li} x={centre(ci)} dy={li === 0 ? 0 : lineHeight}>
                        {line}
                      </tspan>
                    ))}
                  </text>
                </g>
              );
            })}
          </svg>
        ) : null}
        {active !== null && w > 0 ? (
          <Tip
            x={centre(active) + (centre(active) > w * 0.6 ? -slot / 2 + 4 : slot / 2 - 4)}
            y={pad.t - 16}
            left={centre(active) > w * 0.6}
            heading={categories[active] ?? ''}
            rows={readout(series, active, format)}
          />
        ) : null}
      </div>
      <Legend series={series} />
    </figure>
  );
}

/**
 * Bar chart of categories. Up to eight categories whose labels fit are columns with the value on each cap;
 * longer lists, long labels and narrow containers become ranked horizontal bars; a single value is shown as
 * a figure.
 */
export function BarChart(props: ChartProps) {
  const { title, description, categories, series, format = String, axisPrefix, axisSuffix } = props;
  const [ref, { w, font }] = useBox<HTMLDivElement>();
  const n = categories.length;
  const only = series.length === 1 && n === 1 ? (series[0]?.values[0] ?? null) : undefined;
  let body: ReactNode = null;
  if (only !== undefined) {
    body = <Figure title={title} description={description} value={only === null ? 'N/A' : format(only)} label={`${categories[0]} · ${series[0]?.label ?? ''}`} />;
  } else if (w > 0) {
    const slot = (w - valueAxis(series, axisPrefix, axisSuffix).gutter - RIGHT) / n;
    const labels = n <= 8 && series.length <= 3 && slot >= 44 ? fitLabels(categories, slot, font) : null;
    body = labels ? (
      <Columns {...props} labels={labels} />
    ) : (
      <Rows
        title={title}
        description={description}
        format={format}
        rows={categories.map((c, ci) => ({ label: c, bars: series.map((s, si) => ({ value: s.values[ci] ?? null, colour: colour(si) })) }))}
        legend={series.length > 1 ? series : undefined}
      />
    );
  }
  return (
    <div className="acp-chart-fit" ref={ref}>
      {body}
    </div>
  );
}

function Trend({ title, description, categories, series, format = String, axisPrefix, axisSuffix, partialLast }: ChartProps) {
  const id = useId();
  const [ref, { w, h }] = useBox<HTMLDivElement>();
  const { top, ticks, tick, gutter } = valueAxis(series, axisPrefix, axisSuffix);
  const n = categories.length;
  const pad = { l: gutter, r: 16, t: 14, b: 30 };
  const base = h - pad.b;
  const plotW = Math.max(1, w - pad.l - pad.r);
  const plotH = Math.max(1, base - pad.t);
  const x = (i: number) => pad.l + (plotW * i) / Math.max(1, n - 1);
  const y = (v: number) => base - (plotH * v) / top;
  const { active, bind } = useActive(n, (px) => Math.round(((px - pad.l) / plotW) * (n - 1)));
  const partial = Boolean(partialLast) && n > 2;
  const solidEnd = partial ? n - 2 : n - 1;
  const dates = categories.map(chartDate);
  // Label every nth date, counted back from the latest so the most recent one is always named.
  const every = Math.max(1, Math.ceil(n / Math.max(2, Math.floor(plotW / 76))));
  return (
    <figure className="acp-figure">
      <div className="acp-chart-box" ref={ref} role="group" aria-label={`${title}. Use the arrow keys to read each value.`} {...bind}>
        {w > 0 && h > 0 ? (
          <svg className="acp-chart" width={w} height={h} role="img" aria-labelledby={`${id}-t ${id}-d`}>
            <title id={`${id}-t`}>{title}</title>
            <desc id={`${id}-d`}>{description}</desc>
            <defs>
              {series.map((_, si) => (
                <linearGradient key={si} id={`${id}-a${si}`} gradientUnits="userSpaceOnUse" x1="0" y1={pad.t} x2="0" y2={base}>
                  <stop offset="0" stopColor={colour(si)} stopOpacity={0.24} />
                  <stop offset="1" stopColor={colour(si)} stopOpacity={0} />
                </linearGradient>
              ))}
            </defs>
            <Axis ticks={ticks} tick={tick} y={y} x1={pad.l} x2={w - pad.r} />
            {categories.map((c, i) =>
              (n - 1 - i) % every === 0 ? (
                <text key={c} className="cat" x={x(i)} y={base + 6 + FONT} textAnchor={i === n - 1 ? 'end' : 'middle'} dx={i === n - 1 ? 8 : 0}>
                  {dates[i]?.short}
                </text>
              ) : null,
            )}
            {active !== null ? <line className="cross" x1={Math.round(x(active)) + 0.5} x2={Math.round(x(active)) + 0.5} y1={pad.t} y2={base} /> : null}
            {series.map((s, si) => {
              const point = (i: number) => {
                const v = s.values[i];
                return v === null || v === undefined ? null : { x: x(i), y: y(v) };
              };
              // Consecutive known points draw as one line; a gap in the data is a gap in the line.
              const runs: Array<Array<{ x: number; y: number }>> = [];
              let run: Array<{ x: number; y: number }> = [];
              for (let i = 0; i <= solidEnd; i++) {
                const p = point(i);
                if (p) run.push(p);
                else if (run.length) {
                  runs.push(run);
                  run = [];
                }
              }
              if (run.length) runs.push(run);
              const tailFrom = partial ? point(n - 2) : null;
              const tailTo = partial ? point(n - 1) : null;
              const end = point(solidEnd);
              const hover = active === null ? null : point(active);
              return (
                <g key={s.label}>
                  {si < 2
                    ? runs.map((r, ri) => (r.length > 1 ? <path key={ri} d={`${monotonePath(r)} L${r[r.length - 1]!.x},${base} L${r[0]!.x},${base} Z`} fill={`url(#${id}-a${si})`} /> : null))
                    : null}
                  {runs.map((r, ri) => (
                    <path key={ri} className="line" d={monotonePath(r)} stroke={colour(si)} />
                  ))}
                  {tailFrom && tailTo ? <line className="line line--partial" x1={tailFrom.x} y1={tailFrom.y} x2={tailTo.x} y2={tailTo.y} stroke={colour(si)} /> : null}
                  {n <= 12
                    ? s.values.map((_, i) => {
                        const p = point(i);
                        return p && i <= solidEnd ? <circle key={i} className="ring" cx={p.x} cy={p.y} r={4} fill={colour(si)} /> : null;
                      })
                    : end
                      ? <circle className="ring" cx={end.x} cy={end.y} r={4.5} fill={colour(si)} />
                      : null}
                  {tailTo ? <circle className="hollow" cx={tailTo.x} cy={tailTo.y} r={3.5} stroke={colour(si)} /> : null}
                  {hover ? <circle className="ring" cx={hover.x} cy={hover.y} r={5} fill={colour(si)} /> : null}
                </g>
              );
            })}
          </svg>
        ) : null}
        {active !== null && w > 0 ? (
          <Tip
            x={x(active)}
            y={pad.t}
            left={x(active) > w * 0.6}
            heading={`${dates[active]?.full ?? ''}${partial && active === n - 1 ? ' · so far' : ''}`}
            rows={readout(series, active, format)}
          />
        ) : null}
      </div>
      <Legend series={series} line note={partial ? `Dashed: ${dates[n - 1]?.short} so far` : undefined} />
    </figure>
  );
}

/**
 * Change over time. Two or more periods draw as smooth lines over a soft area; a single period has no trend,
 * so its values are shown as labelled bars instead of isolated dots.
 */
export function LineChart(props: ChartProps) {
  const { title, description, categories, series, format = String, partialLast } = props;
  if (categories.length > 1) return <Trend {...props} />;
  const period = chartDate(categories[0] ?? '').full;
  return (
    <Figures
      title={title}
      description={description}
      caption={partialLast ? `${period}, so far` : period}
      items={series.map((s, si) => {
        const value = s.values[0] ?? null;
        return { label: s.label, value, text: value === null ? 'N/A' : format(value), colour: colour(si) };
      })}
    />
  );
}
