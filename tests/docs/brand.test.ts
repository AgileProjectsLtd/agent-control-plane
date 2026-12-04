// SPDX-License-Identifier: Apache-2.0
// Brand assets: SVG sources are canonical; console copies must match them byte for byte.
import { describe, expect, it } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT } from '../../scripts/local/harness';

const brand = (f: string) => join(REPO_ROOT, 'brand', f);
const pub = (f: string) => join(REPO_ROOT, 'apps/console/public', f);

describe('brand assets', () => {
  it('console icons are identical to the brand sources', () => {
    for (const [src, dst] of [['favicon.svg', 'favicon.svg'], ['favicon.ico', 'favicon.ico'], ['logo-mark.svg', 'logo-mark.svg'], ['logo-mark-dark.svg', 'logo-mark-dark.svg'], ['png/apple-touch-icon.png', 'apple-touch-icon.png'], ['png/icon-192.png', 'icon-192.png'], ['png/icon-512.png', 'icon-512.png']]) {
      expect(readFileSync(pub(dst)).equals(readFileSync(brand(src))), `${dst} differs from brand/${src}; run node brand/render.mjs and copy`).toBe(true);
    }
  });
  it('SVG sources are self-contained (no scripts, external references or embedded rasters)', () => {
    for (const f of ['logo-mark.svg', 'logo-mark-dark.svg', 'logo-horizontal.svg', 'logo-horizontal-dark.svg', 'favicon.svg']) {
      const s = readFileSync(brand(f), 'utf8');
      expect(s).not.toMatch(/<script|href=|xlink:|data:image|<image/i);
      expect(s).toMatch(/^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
    }
  });
  it('console tokens use the brand palette', () => {
    const palette = JSON.parse(readFileSync(brand('palette.json'), 'utf8'));
    const css = readFileSync(join(REPO_ROOT, 'packages/ui/src/styles.css'), 'utf8');
    expect(css).toContain(`--acp-accent: ${palette.light.primary}`);
    expect(css).toContain(`--acp-text: ${palette.light.text}`);
    expect(css).toContain(`--acp-accent: ${palette.dark.primary}`);
    expect(existsSync(pub('site.webmanifest'))).toBe(true);
  });
});
