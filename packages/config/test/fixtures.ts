// SPDX-License-Identifier: Apache-2.0
// Loads front matter from the shipped demo content (config/example) so tests start from valid documents.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseMarkdownDocument, toMarkdown } from '../src/index';

export const ROOT = join(__dirname, '../../..');

/** Returns a fresh deep copy of a shipped document's front matter (path relative to the repository root). */
export function frontMatterOf(path: string): Record<string, any> {
  return structuredClone(parseMarkdownDocument(readFileSync(join(ROOT, path))).frontMatter) as Record<string, any>;
}

export const md = (fm: Record<string, unknown>, body = '# Doc\n') => toMarkdown(fm, body);
