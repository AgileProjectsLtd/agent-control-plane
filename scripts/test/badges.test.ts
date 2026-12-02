import { describe, expect, it } from 'vitest';
// @ts-expect-error plain ESM script without type declarations
import { badgeSvg, colourFor } from '../badges/coverage-badge.mjs';

describe('self-hosted coverage badge', () => {
  it('uses accessible colour bands', () => {
    expect(colourFor(95)).toBe('#1d6b3c');
    expect(colourFor(85)).toBe('#3b7d23');
    expect(colourFor(75)).toBe('#7a5300');
    expect(colourFor(40)).toBe('#a3262a');
  });
  it('renders an accessible, escaped SVG', () => {
    const svg = badgeSvg('coverage', '87.6%', '#3b7d23') as string;
    expect(svg).toMatch(/role="img" aria-label="coverage: 87.6%"/);
    expect(svg).toContain('<title>coverage: 87.6%</title>');
    expect(badgeSvg('a<b', 'x&y', '#000')).not.toMatch(/a<b|x&y/);
  });
});
