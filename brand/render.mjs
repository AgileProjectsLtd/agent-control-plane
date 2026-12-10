// SPDX-License-Identifier: Apache-2.0
// Renders the PNG and ICO assets from the SVG sources (SVG is the single source of truth).
// Usage: node brand/render.mjs   (requires Playwright with Chromium, as used by the e2e tests)
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const here = dirname(fileURLToPath(import.meta.url));
let chromium;
try { ({ chromium } = require('playwright')); } catch { ({ chromium } = require('@playwright/test')); }
const out = join(here, 'png');
mkdirSync(out, { recursive: true });
const tmp = mkdtempSync(join(tmpdir(), 'acp-favicon-')); // the 16/32/48 PNGs only feed favicon.ico
const svg = (f) => readFileSync(join(here, f), 'utf8');
const jobs = [
  { file: 'favicon-16.png', src: 'favicon.svg', size: 16, bg: null, dir: tmp },
  { file: 'favicon-32.png', src: 'favicon.svg', size: 32, bg: null, dir: tmp },
  { file: 'favicon-48.png', src: 'favicon.svg', size: 48, bg: null, dir: tmp },
  { file: 'apple-touch-icon.png', src: 'logo-mark.svg', size: 180, bg: '#ffffff' },
  { file: 'icon-192.png', src: 'logo-mark.svg', size: 192, bg: '#ffffff' },
  { file: 'icon-512.png', src: 'logo-mark.svg', size: 512, bg: '#ffffff' },
];
const browser = await chromium.launch();
const page = await browser.newPage({ deviceScaleFactor: 1 });
for (const j of jobs) {
  await page.setViewportSize({ width: j.size, height: j.size });
  await page.setContent(`<html><body style="margin:0;background:${j.bg ?? 'transparent'}"><div style="width:${j.size}px;height:${j.size}px">${svg(j.src).replace('<svg ', `<svg width="${j.size}" height="${j.size}" `)}</div></body></html>`);
  await page.screenshot({ path: join(j.dir ?? out, j.file), omitBackground: j.bg === null });
}
// Social preview (GitHub repository / Open Graph), 1280x640.
await page.setViewportSize({ width: 1280, height: 640 });
await page.setContent(`<html><body style="margin:0;background:#f5f7fd;display:flex;align-items:center;justify-content:center;width:1280px;height:640px;font-family:Inter,'Segoe UI',Helvetica,Arial,sans-serif">
  <div style="text-align:center">${svg('logo-mark.svg').replace('<svg ', '<svg width="300" height="300" ')}
  <div style="font-size:64px;font-weight:650;color:#0b1538;margin-top:8px">Agent Control Plane</div>
  <div style="font-size:30px;color:#2459f5;margin-top:14px">Know every agent. Control what it can do. Measure what it delivers.</div></div></body></html>`);
await page.screenshot({ path: join(out, 'social-preview.png') });
await browser.close();
// favicon.ico containing PNG images (16, 32, 48).
const sizes = [16, 32, 48];
const pngs = sizes.map((s) => readFileSync(join(tmp, `favicon-${s}.png`)));
const header = Buffer.alloc(6 + 16 * pngs.length);
header.writeUInt16LE(0, 0); header.writeUInt16LE(1, 2); header.writeUInt16LE(pngs.length, 4);
let offset = header.length;
pngs.forEach((p, i) => {
  const e = 6 + 16 * i;
  header.writeUInt8(sizes[i] % 256, e); header.writeUInt8(sizes[i] % 256, e + 1);
  header.writeUInt8(0, e + 2); header.writeUInt8(0, e + 3);
  header.writeUInt16LE(1, e + 4); header.writeUInt16LE(32, e + 6);
  header.writeUInt32LE(p.length, e + 8); header.writeUInt32LE(offset, e + 12);
  offset += p.length;
});
writeFileSync(join(here, 'favicon.ico'), Buffer.concat([header, ...pngs]));
rmSync(tmp, { recursive: true, force: true });
console.log('rendered', jobs.length + 1, 'PNGs and favicon.ico');
