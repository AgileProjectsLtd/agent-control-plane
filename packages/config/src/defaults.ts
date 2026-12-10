// SPDX-License-Identifier: Apache-2.0
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { validateMarkdown, type ValidatedDocument } from './validate';
import type { ValidationIssue } from '@acp/contracts';

export interface LoadedDirectory {
  documents: Map<string, ValidatedDocument>;
  templates: Map<string, ValidatedDocument>;
  /** Original file text by docId (seeding stores exactly what the operator wrote). */
  sources: Map<string, string>;
  errors: Array<{ file: string; issues: ValidationIssue[] }>;
}

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir).sort()) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...walk(p));
    else if (name.endsWith('.md')) out.push(p);
  }
  return out;
}

/**
 * Loads every Markdown document under a directory. Use-case card documents are
 * returned as templates (they are registered per use case, not activated globally).
 */
export function loadConfigDirectory(dir: string): LoadedDirectory {
  const documents = new Map<string, ValidatedDocument>();
  const templates = new Map<string, ValidatedDocument>();
  const sources = new Map<string, string>();
  const errors: LoadedDirectory['errors'] = [];
  for (const file of walk(dir)) {
    const rel = relative(dir, file);
    if (rel.toLowerCase() === 'readme.md') continue;
    const text = readFileSync(file, 'utf8');
    const result = validateMarkdown(text);
    if (!result.valid || !result.document) {
      errors.push({ file: rel, issues: result.issues });
      continue;
    }
    const doc = result.document;
    const target = doc.kind === 'UseCaseCard' ? templates : documents;
    if (target.has(doc.docId)) {
      errors.push({ file: rel, issues: [{ path: '/', message: `duplicate document id ${doc.docId}`, severity: 'error' }] });
      continue;
    }
    target.set(doc.docId, doc);
    sources.set(doc.docId, text);
  }
  return { documents, templates, sources, errors };
}
