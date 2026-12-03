// SPDX-License-Identifier: Apache-2.0
// The one diagram style for the repository's docs. Every SVG in docs/images is drawn with these primitives,
// whose colours, radii, type and icons mirror the project website (agentcontrolplane.app), so a diagram in
// the docs looks like the same diagram on the site. Change the style here, then run `pnpm diagrams`.
import { ICONS, type IconName } from './icons';

export interface Theme {
  name: 'light' | 'dark';
  bg: string;
  surface: string;
  surface2: string;
  text: string;
  muted: string;
  border: string;
  borderStrong: string;
  accent: string;
  accentSoft: string;
  ok: string;
  okSoft: string;
  warn: string;
  warnSoft: string;
  danger: string;
  dangerSoft: string;
}

// Website tokens (public/styles.css :root and its prefers-color-scheme: dark block).
export const LIGHT: Theme = {
  name: 'light',
  bg: '#f5f7fd',
  surface: '#ffffff',
  surface2: '#edf1fc',
  text: '#0b1538',
  muted: '#47547a',
  border: '#d9e0f2',
  borderStrong: '#b9c4e4',
  accent: '#2459f5',
  accentSoft: '#e8eeff',
  ok: '#17663a',
  okSoft: '#e2f5e9',
  warn: '#8a5a00',
  warnSoft: '#fff4d6',
  danger: '#a3262a',
  dangerSoft: '#fde7e7',
};
export const DARK: Theme = {
  name: 'dark',
  bg: '#050a1f',
  surface: '#0b1330',
  surface2: '#111c44',
  text: '#e8edff',
  muted: '#a3afd6',
  border: '#202d5c',
  borderStrong: '#33437c',
  accent: '#7da7ff',
  accentSoft: '#14224f',
  ok: '#7fe0a8',
  okSoft: '#10301f',
  warn: '#ffd27a',
  warnSoft: '#3a2c0c',
  danger: '#ff9a9d',
  dangerSoft: '#3d171a',
};
/** The "night" palette of the site's hero, used in both themes. */
export const NIGHT = { text: '#ffffff', muted: '#c3cdf0', line: 'rgba(255,255,255,0.16)', ink: '#0b1538' };

export const FONT = "Inter, system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif";
export const MONO = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';

/** Icon-tile tones, in the order the site uses them: cobalt (default), violet (decide), sky (record), amber (stop). */
export type Tone = 'cobalt' | 'violet' | 'sky' | 'amber';

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const n = (v: number) => String(Math.round(v * 100) / 100);

// ---------- Text measurement (approximate, for a sans-serif system font) ----------

function charEm(c: string): number {
  if (c === ' ') return 0.28;
  if ("il.,:;|!'’".includes(c)) return 0.26;
  if ('fjtr()[]/-*'.includes(c)) return 0.37;
  if ('mwMW'.includes(c)) return 0.86;
  if ('—'.includes(c)) return 0.9;
  if (/[A-Z]/.test(c)) return 0.68;
  if (/[0-9]/.test(c)) return 0.58;
  return 0.55;
}
export interface Font {
  size: number;
  weight?: number;
  spacing?: number;
  mono?: boolean;
}
export function textWidth(s: string, f: Font): number {
  const chars = [...s];
  const em = f.mono ? chars.length * 0.6 : chars.reduce((w, c) => w + charEm(c), 0) * ((f.weight ?? 400) >= 600 ? 1.06 : 1);
  // 4% headroom: viewers may fall back to a slightly wider system font than Inter.
  return em * f.size * (f.mono ? 1 : 1.04) + (f.spacing ?? 0) * chars.length;
}
/** Greedy word wrap. Throws if a single word cannot fit, so a layout never silently overflows. */
export function wrap(s: string, f: Font, max: number): string[] {
  const lines: string[] = [];
  let line = '';
  for (const word of s.split(' ')) {
    const next = line ? `${line} ${word}` : word;
    if (textWidth(next, f) <= max) line = next;
    else {
      if (!line) throw new Error(`diagram text "${word}" is wider than ${max}px`);
      lines.push(line);
      line = word;
    }
  }
  if (line) lines.push(line);
  return lines;
}
/** Fails the build when text would not fit its box. */
export function fits(s: string, f: Font, max: number): void {
  const w = textWidth(s, f);
  if (w > max) throw new Error(`diagram text "${s}" is ${Math.round(w)}px wide; only ${Math.round(max)}px available`);
}

// ---------- Primitives ----------

export interface TextOpts extends Font {
  fill: string;
  anchor?: 'start' | 'middle' | 'end';
  upper?: boolean;
  italic?: boolean;
}
export function text(x: number, y: number, s: string, o: TextOpts): string {
  const attrs = [`x="${n(x)}"`, `y="${n(y)}"`, `font-size="${o.size}"`, `font-weight="${o.weight ?? 400}"`, `fill="${o.fill}"`];
  if (o.anchor && o.anchor !== 'start') attrs.push(`text-anchor="${o.anchor}"`);
  if (o.spacing) attrs.push(`letter-spacing="${o.spacing}"`);
  if (o.mono) attrs.push(`font-family="${MONO}"`);
  if (o.italic) attrs.push('font-style="italic"');
  return `<text ${attrs.join(' ')}>${esc(o.upper ? s.toUpperCase() : s)}</text>`;
}
/** Several lines starting at baseline y. */
export function lines(x: number, y: number, ls: string[], lh: number, o: TextOpts): string {
  return ls.map((l, i) => text(x, y + i * lh, l, o)).join('');
}
/** One line made of differently styled runs, placed with tspans. */
export function runs(x: number, y: number, parts: Array<{ s: string; fill: string; weight?: number }>, o: { size: number; anchor?: 'start' | 'middle' | 'end' }): string {
  const anchor = o.anchor && o.anchor !== 'start' ? ` text-anchor="${o.anchor}"` : '';
  const spans = parts.map((p) => `<tspan fill="${p.fill}" font-weight="${p.weight ?? 400}">${esc(p.s)}</tspan>`).join('');
  return `<text x="${n(x)}" y="${n(y)}" font-size="${o.size}"${anchor}>${spans}</text>`;
}
export function runsWidth(parts: Array<{ s: string; weight?: number }>, size: number): number {
  return parts.reduce((w, p) => w + textWidth(p.s, { size, weight: p.weight }), 0);
}

export interface RectOpts {
  fill: string;
  stroke?: string;
  strokeWidth?: number;
  dash?: boolean;
  shadow?: boolean;
}
export function rect(x: number, y: number, w: number, h: number, r: number, o: RectOpts): string {
  const a = [`x="${n(x)}"`, `y="${n(y)}"`, `width="${n(w)}"`, `height="${n(h)}"`, `rx="${r}"`, `fill="${o.fill}"`];
  if (o.stroke) a.push(`stroke="${o.stroke}"`, `stroke-width="${o.strokeWidth ?? 1}"`);
  if (o.dash) a.push('stroke-dasharray="5 4"');
  if (o.shadow) a.push('filter="url(#shadow)"');
  return `<rect ${a.join(' ')}/>`;
}

/** A website icon (24px grid, stroked) at x,y and the given size. */
export function icon(name: IconName, x: number, y: number, size: number, color: string): string {
  const s = size / 24;
  const body = ICONS[name].replace(/currentColor/g, color);
  return `<g transform="translate(${n(x)} ${n(y)}) scale(${n(s)})" fill="none" stroke="${color}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${body}</g>`;
}

/** The site's gradient icon tile (.flow-icon / .layer-icon). */
export function iconTile(name: IconName, x: number, y: number, size: number, tone: Tone = 'cobalt'): string {
  const r = Math.round(size * 0.29);
  const glyph = Math.round(size * 0.52);
  const ink = tone === 'amber' ? NIGHT.ink : '#ffffff';
  return rect(x, y, size, size, r, { fill: `url(#tile-${tone})` }) + icon(name, x + (size - glyph) / 2, y + (size - glyph) / 2, glyph, ink);
}

/** The site's raised card (.flow-checks li / .layers li). */
export function card(t: Theme, x: number, y: number, w: number, h: number, r = 14): string {
  return rect(x, y, w, h, r, { fill: t.surface, stroke: t.border, shadow: true });
}
/** The site's tinted group panel (.flow-checks). */
export function tintPanel(t: Theme, x: number, y: number, w: number, h: number): string {
  return rect(x, y, w, h, 20, { fill: 'url(#tint)', stroke: t.border });
}
/** The site's dashed note bar (.flow-audit). */
export function noteBar(t: Theme, x: number, y: number, w: number, h: number): string {
  return rect(x, y, w, h, 12, { fill: t.surface, stroke: t.borderStrong, dash: true });
}
/** Small uppercase label (.kicker / .layer-when). */
export function kicker(t: Theme, x: number, y: number, s: string, fill = t.accent, anchor: 'start' | 'end' = 'start'): string {
  return text(x, y, s, { size: 12, weight: 750, spacing: 0.96, fill, upper: true, anchor });
}
/** Step number badge (.flow-num). */
export function numBadge(t: Theme, cx: number, cy: number, num: number): string {
  return `<circle cx="${n(cx)}" cy="${n(cy)}" r="12" fill="${t.accentSoft}"/>` + text(cx, cy + 4.5, String(num), { size: 12.5, weight: 750, fill: t.accent, anchor: 'middle' });
}
/** Outcome pill (.flow-outcomes li). */
export function pill(t: Theme, kind: 'ok' | 'warn' | 'danger', x: number, y: number, w: number, h: number, label: string, ic: IconName): string {
  const fg = t[kind];
  const bg = t[`${kind}Soft` as const];
  fits(label, { size: 15, weight: 700 }, w - 48);
  return rect(x, y, w, h, 12, { fill: bg }) + icon(ic, x + 14, y + (h - 18) / 2, 18, fg) + text(x + 40, y + h / 2 + 5.5, label, { size: 15, weight: 700, fill: fg });
}
/** Connector with the site's arrowhead, straight lines only. */
export function arrow(t: Theme, x1: number, y1: number, x2: number, y2: number): string {
  const ang = Math.atan2(y2 - y1, x2 - x1);
  const hx = (a: number) => n(x2 - 7 * Math.cos(ang + a));
  const hy = (a: number) => n(y2 - 7 * Math.sin(ang + a));
  return (
    `<path d="M${n(x1)} ${n(y1)}L${n(x2)} ${n(y2)}M${hx(0.75)} ${hy(0.75)}L${n(x2)} ${n(y2)}L${hx(-0.75)} ${hy(-0.75)}" ` +
    `fill="none" stroke="${t.accent}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>`
  );
}
/** The site's flow arrow (an arrow icon between columns). */
export function flowArrow(t: Theme, cx: number, cy: number): string {
  return icon('arrow', cx - 11, cy - 11, 22, t.accent);
}

// ---------- Document ----------

function defs(t: Theme): string {
  const lin = (id: string, stops: Array<[number, string]>, x2 = 1, y2 = 1) =>
    `<linearGradient id="${id}" x1="0" y1="0" x2="${x2}" y2="${y2}">${stops.map(([o, c]) => `<stop offset="${o}" stop-color="${c}"/>`).join('')}</linearGradient>`;
  const shadow =
    t.name === 'light'
      ? '<feDropShadow dx="0" dy="1" stdDeviation="1" flood-color="#0b1538" flood-opacity="0.06"/><feDropShadow dx="0" dy="4" stdDeviation="7" flood-color="#0b1538" flood-opacity="0.06"/>'
      : '<feDropShadow dx="0" dy="1" stdDeviation="1" flood-color="#000000" flood-opacity="0.4"/>';
  return [
    `<filter id="shadow" x="-10%" y="-10%" width="120%" height="140%">${shadow}</filter>`,
    lin('tile-cobalt', [[0, '#2459f5'], [1, '#2fa8f5']]),
    lin('tile-violet', [[0, '#5b4bf0'], [1, '#8f6bff']]),
    lin('tile-sky', [[0, '#0e86d4'], [1, '#3ec5ff']]),
    lin('tile-amber', [[0, '#ffb224'], [1, '#ffd166']]),
    lin('tint', [[0, 'rgba(36,89,245,0.14)'], [1, 'rgba(62,197,255,0.14)']], 1, 0.2),
    lin('night', [[0, '#0a1647'], [1, '#101f66']], 0.4, 1),
    '<radialGradient id="night-glow" cx="0" cy="0" r="1"><stop offset="0" stop-color="rgba(124,92,255,0.55)"/><stop offset="1" stop-color="rgba(124,92,255,0)"/></radialGradient>',
  ].join('');
}

export interface Diagram {
  /** File name without extension under docs/images; a `-dark` sibling is written too. */
  name: string;
  title: string;
  desc: string;
  width: number;
  height: number;
  /** Extra <defs> content. */
  defs?: (t: Theme) => string;
  /** Draw the canvas yourself (the hero diagram uses the night background in both themes). */
  ownBackground?: boolean;
  body: (t: Theme) => string;
}

export const GENERATED_MARK = '<!-- Generated by scripts/diagrams (pnpm diagrams). Edit the source there, not this file. -->';

export function render(d: Diagram, t: Theme): string {
  const bg = d.ownBackground ? '' : rect(0, 0, d.width, d.height, 16, { fill: t.bg });
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${d.width} ${d.height}" width="${d.width}" height="${d.height}" role="img" aria-labelledby="t d" font-family="${FONT}">` +
    `${GENERATED_MARK}<title id="t">${esc(d.title)}</title><desc id="d">${esc(d.desc)}</desc>` +
    `<defs>${defs(t)}${d.defs?.(t) ?? ''}</defs>${bg}${d.body(t)}</svg>\n`
  );
}
