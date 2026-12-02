// SPDX-License-Identifier: Apache-2.0
// Default Markdown documents embedded at build time (dist/lambdas/<fn>/defaults.json).
import { readFileSync } from 'node:fs';

export interface DefaultDocument {
  docId: string;
  markdown: string;
}

export function loadBundledDefaults(): DefaultDocument[] {
  const url = new URL('./defaults.json', import.meta.url);
  const parsed = JSON.parse(readFileSync(url, 'utf8')) as { documents: DefaultDocument[] };
  if (!Array.isArray(parsed.documents)) throw new Error('bundled defaults are malformed');
  return parsed.documents;
}
