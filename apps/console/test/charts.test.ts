// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { chartDate, monotonePath, niceScale, wrapToWidth } from '@acp/ui';

describe('chart helpers', () => {
  it('scales the value axis from zero in clean steps that the largest value nearly fills', () => {
    expect(niceScale(13_775)).toEqual({ top: 15_000, ticks: [0, 5_000, 10_000, 15_000] });
    expect(niceScale(45)).toEqual({ top: 50, ticks: [0, 10, 20, 30, 40, 50] });
    expect(niceScale(12.4)).toEqual({ top: 12.5, ticks: [0, 2.5, 5, 7.5, 10, 12.5] });
    expect(niceScale(0.3)).toEqual({ top: 0.3, ticks: [0, 0.1, 0.2, 0.3] });
    // Counts never get fractional ticks.
    expect(niceScale(3, true)).toEqual({ top: 3, ticks: [0, 1, 2, 3] });
    expect(niceScale(12, true).ticks.every(Number.isInteger)).toBe(true);
    // Nothing to plot still gives a usable axis.
    expect(niceScale(0)).toEqual({ top: 1, ticks: [0, 1] });
    expect(niceScale(Number.NaN)).toEqual({ top: 1, ticks: [0, 1] });
    for (const max of [1, 7, 99, 389, 1_499, 10_560, 3_012.62]) {
      const { top, ticks } = niceScale(max);
      expect(top).toBeGreaterThanOrEqual(max);
      expect(ticks.length).toBeLessThanOrEqual(6);
      expect(ticks[0]).toBe(0);
      expect(ticks.at(-1)).toBe(top);
    }
  });

  it('names ISO days and months and leaves other categories alone', () => {
    expect(chartDate('2026-11-24')).toEqual({ short: 'Nov 24', full: 'Nov 24, 2026' });
    expect(chartDate('2026-11-05').short).toBe('Nov 5');
    expect(chartDate('2026-11')).toEqual({ short: 'Nov 2026', full: 'Nov 2026' });
    expect(chartDate('aurora-large')).toEqual({ short: 'aurora-large', full: 'aurora-large' });
    expect(chartDate('2026-13-01').short).toBe('2026-13-01');
  });

  it('draws a smooth line through every point without overshooting them', () => {
    expect(monotonePath([])).toBe('');
    expect(monotonePath([{ x: 0, y: 5 }])).toBe('M0,5');
    expect(monotonePath([{ x: 0, y: 5 }, { x: 10, y: 9 }])).toBe('M0,5 L10,9');
    const pts = [{ x: 0, y: 10 }, { x: 10, y: 0 }, { x: 20, y: 0 }, { x: 30, y: 8 }, { x: 40, y: 2 }];
    const path = monotonePath(pts);
    for (const p of pts.slice(1)) expect(path).toContain(` ${p.x},${p.y}`);
    // Every control point stays within the value range of its segment, so the curve cannot dip below zero.
    const segments = [...path.matchAll(/C([-\d.]+),([-\d.]+) ([-\d.]+),([-\d.]+) ([-\d.]+),([-\d.]+)/g)];
    expect(segments).toHaveLength(pts.length - 1);
    segments.forEach((m, i) => {
      const lo = Math.min(pts[i]!.y, pts[i + 1]!.y) - 1e-9;
      const hi = Math.max(pts[i]!.y, pts[i + 1]!.y) + 1e-9;
      for (const cy of [Number(m[2]), Number(m[4])]) {
        expect(cy).toBeGreaterThanOrEqual(lo);
        expect(cy).toBeLessThanOrEqual(hi);
      }
    });
  });

  it('fits a category label on one or two lines, or reports that it cannot', () => {
    const width = (t: string) => t.length * 6;
    expect(wrapToWidth('Sales', 60, width)).toEqual(['Sales']);
    expect(wrapToWidth('Customer service', 60, width)).toEqual(['Customer', 'service']);
    expect(wrapToWidth('aurora-large', 45, width)).toEqual(['aurora-', 'large']);
    expect(wrapToWidth('Model not granted', 60, width)).toEqual(['Model not', 'granted']);
    // Never cuts a word, and never needs a third line: the caller changes the chart's form instead.
    expect(wrapToWidth('Technology', 40, width)).toBeNull();
    expect(wrapToWidth('Human intervention rate', 60, width)).toBeNull();
  });
});
