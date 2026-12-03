// SPDX-License-Identifier: Apache-2.0
// Writes every docs diagram, light and dark, to docs/images. `pnpm diagrams` writes them;
// `pnpm diagrams --check` fails if a committed file differs from what the source would produce.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DARK, LIGHT, render, type Diagram } from './kit';
import { controlLayers, howAcpFits, requestFlow } from './website';
import { demoArchitecture, fleetTest, whatsInside } from './docs';

export const DIAGRAMS: Diagram[] = [howAcpFits, requestFlow, controlLayers, whatsInside, demoArchitecture, fleetTest];

export const IMAGES_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'docs', 'images');

/** File name → content for every diagram and theme. */
export function renderAll(): Map<string, string> {
  const files = new Map<string, string>();
  for (const d of DIAGRAMS) {
    files.set(`${d.name}.svg`, render(d, LIGHT));
    files.set(`${d.name}-dark.svg`, render(d, DARK));
  }
  return files;
}

function main(): void {
  const check = process.argv.includes('--check');
  const stale: string[] = [];
  for (const [file, svg] of renderAll()) {
    const path = join(IMAGES_DIR, file);
    const current = existsSync(path) ? readFileSync(path, 'utf8') : '';
    if (current === svg) continue;
    if (check) stale.push(file);
    else writeFileSync(path, svg);
  }
  if (stale.length) {
    console.error(`Out of date: ${stale.join(', ')}. Run "pnpm diagrams".`);
    process.exit(1);
  }
  console.log(check ? 'Diagrams are up to date.' : `Wrote ${DIAGRAMS.length * 2} diagrams to docs/images.`);
}

if (process.argv[1] && /build\.ts$/.test(process.argv[1])) main();
