#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Self-hosted coverage badge: turns Vitest's json-summary into an SVG badge and a
// shields-compatible JSON endpoint. No third-party coverage service is used.
// Usage: node scripts/badges/coverage-badge.mjs coverage/coverage-summary.json dist/badges
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export function colourFor(pct) {
  if (pct >= 90) return '#1d6b3c';
  if (pct >= 80) return '#3b7d23';
  if (pct >= 70) return '#7a5300';
  return '#a3262a';
}

// Approximate Verdana 11px glyph widths (sufficient for digits, letters and %).
const width = (s) => Math.round([...s].reduce((w, c) => w + (/[0-9]/.test(c) ? 7 : /[il.:]/.test(c) ? 3.5 : /[m%]/.test(c) ? 10 : 6.5), 0) + 10);

export function badgeSvg(label, message, colour) {
  const lw = width(label);
  const mw = width(message);
  const esc = (s) => s.replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c]);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${lw + mw}" height="20" role="img" aria-label="${esc(label)}: ${esc(message)}"><title>${esc(label)}: ${esc(message)}</title><linearGradient id="s" x2="0" y2="100%"><stop offset="0" stop-color="#bbb" stop-opacity=".1"/><stop offset="1" stop-opacity=".1"/></linearGradient><clipPath id="r"><rect width="${lw + mw}" height="20" rx="3" fill="#fff"/></clipPath><g clip-path="url(#r)"><rect width="${lw}" height="20" fill="#072b45"/><rect x="${lw}" width="${mw}" height="20" fill="${colour}"/><rect width="${lw + mw}" height="20" fill="url(#s)"/></g><g fill="#fff" text-anchor="middle" font-family="Verdana,Geneva,DejaVu Sans,sans-serif" font-size="11"><text x="${lw / 2}" y="14">${esc(label)}</text><text x="${lw + mw / 2}" y="14">${esc(message)}</text></g></svg>\n`;
}

if (process.argv[1] && process.argv[1].endsWith('coverage-badge.mjs')) {
  const [summaryPath, outDir] = process.argv.slice(2);
  if (!summaryPath || !outDir) {
    console.error('usage: coverage-badge.mjs <coverage-summary.json> <out-dir>');
    process.exit(2);
  }
  const total = JSON.parse(readFileSync(summaryPath, 'utf8')).total;
  const pct = Math.floor(total.lines.pct * 10) / 10;
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, 'coverage.svg'), badgeSvg('coverage', `${pct}%`, colourFor(pct)));
  writeFileSync(join(outDir, 'coverage.json'), JSON.stringify({ schemaVersion: 1, label: 'coverage', message: `${pct}%`, color: colourFor(pct).slice(1), lines: total.lines.pct, statements: total.statements.pct, branches: total.branches.pct, functions: total.functions.pct, generatedAt: new Date().toISOString() }, null, 2) + '\n');
  console.log(`coverage badge: ${pct}% (lines)`);
}
