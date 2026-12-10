#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Licence policy for SHIPPED (production) dependencies. Input: `pnpm licenses list --prod --json`.
// Permissive licences pass; anything else must be reviewed and added as an exception in this
// script before release. Each release candidate carries dependency-licences.json. Exit 1 on unreviewed licences.
import { readFileSync } from 'node:fs';

const ALLOWED = new Set(['MIT', 'Apache-2.0', 'BSD-2-Clause', 'BSD-3-Clause', 'ISC', '0BSD', 'BlueOak-1.0.0', 'CC0-1.0', 'Unlicense', 'Python-2.0', 'CC-BY-4.0']);
// Reviewed exceptions: "name@version": "reason". Keep empty unless approved by maintainers.
const EXCEPTIONS = {};

const file = process.argv[2];
if (!file) {
  console.error('usage: licence-check.mjs <pnpm-licences.json>');
  process.exit(2);
}
const data = JSON.parse(readFileSync(file, 'utf8'));
const problems = [];
let total = 0;
for (const [licence, pkgs] of Object.entries(data)) {
  for (const p of pkgs) {
    for (const v of p.versions) {
      total++;
      const id = `${p.name}@${v}`;
      const ok = licence.split(/\s+OR\s+/).some((l) => ALLOWED.has(l.replace(/[()]/g, '')));
      if (!ok && !EXCEPTIONS[id]) problems.push(`${id}: ${licence}`);
    }
  }
}
console.log(`${total} production packages checked; ${problems.length} require review`);
for (const p of problems) console.log(`  REVIEW ${p}`);
process.exit(problems.length ? 1 : 0);
