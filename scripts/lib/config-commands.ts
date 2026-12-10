// SPDX-License-Identifier: Apache-2.0
// Offline check of a directory of content files (such as config/example). Nothing is uploaded: a workspace's
// organisation, limits, rules and use cases are edited in the console.
import { existsSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { loadConfigDirectory, validateSnapshot, type ValidatedDocument } from '@acp/config';
import type { UseCaseCardDocument, ValidationIssue } from '@acp/contracts';
import { loadDemoContent } from '@acp/example';
import type { ParsedCommand } from './args';
import { CliError } from './io';
import type { Deps } from './context';

/** The files that turn a content directory into demo content. */
const DEMO_FILES = ['people.json', 'seed.json'] as const;

export interface ValidateReport {
  ok: boolean;
  /** Organisation, limits and rules. */
  documents: number;
  useCaseCards: number;
  scenarioProfiles: number;
  /** True when the directory also holds the demo's people and seed plan, and they were checked. */
  demo: boolean;
  fileErrors: Array<{ file: string; issues: ValidationIssue[] }>;
  snapshotIssues: ValidationIssue[];
  /** Problems across files: scenario profiles without a card and, for demo content, people and seed plan. */
  contentProblems: string[];
  warnings: number;
}

export function validateDirectory(dir: string): ValidateReport {
  if (!existsSync(dir) || !statSync(dir).isDirectory()) throw new CliError(`${dir} is not a directory`);
  const loaded = loadConfigDirectory(dir);
  const workspace = new Map<string, ValidatedDocument>();
  const profiles: ValidatedDocument[] = [];
  for (const [docId, doc] of loaded.documents) {
    if (doc.kind === 'ScenarioProfile') profiles.push(doc);
    else workspace.set(docId, doc);
  }
  const cards = [...loaded.templates.values()].map((d) => d.data as unknown as UseCaseCardDocument);
  const snapshotIssues = validateSnapshot(workspace, cards);
  const contentProblems: string[] = [];
  const cardIds = new Set(cards.map((c) => c.id));
  for (const p of profiles) {
    const useCaseId = (p.data as { useCaseId: string }).useCaseId;
    if (!cardIds.has(useCaseId)) contentProblems.push(`${p.docId}: there is no use-case card "${useCaseId}"`);
  }
  const present = DEMO_FILES.filter((f) => existsSync(join(dir, f)));
  const demo = present.length > 0;
  if (demo && present.length < DEMO_FILES.length) {
    contentProblems.push(`demo content needs both ${DEMO_FILES.join(' and ')}; ${DEMO_FILES.find((f) => !present.includes(f))} is missing`);
  } else if (demo && loaded.errors.length === 0 && !snapshotIssues.some((i) => i.severity === 'error') && contentProblems.length === 0) {
    // The same loader the demo uses: it cross-checks people, owners, timelines, sign-offs and benefits.
    try {
      loadDemoContent(dir);
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      contentProblems.push(...message.replace(/^invalid demo content: /, '').split(' | '));
    }
  }
  const warnings = [...loaded.documents.values(), ...loaded.templates.values()].reduce((a, d) => a + d.issues.filter((i) => i.severity === 'warning').length, 0);
  return {
    ok: loaded.errors.length === 0 && !snapshotIssues.some((i) => i.severity === 'error') && contentProblems.length === 0,
    documents: workspace.size,
    useCaseCards: cards.length,
    scenarioProfiles: profiles.length,
    demo,
    fileErrors: loaded.errors,
    snapshotIssues,
    contentProblems,
    warnings,
  };
}

export async function runValidate(deps: Deps, p: ParsedCommand): Promise<boolean> {
  const dir = resolve(p.positionals[0] ?? join(deps.repoRoot, 'config', 'example'));
  const r = validateDirectory(dir);
  for (const f of r.fileErrors) for (const i of f.issues) deps.io.log(`ERROR ${f.file} ${i.path}: ${i.message}`);
  for (const i of r.snapshotIssues) deps.io.log(`${i.severity === 'error' ? 'ERROR' : 'WARN '} ${i.path}: ${i.message}`);
  for (const m of r.contentProblems) deps.io.log(`ERROR ${m}`);
  const counts = `${r.documents} documents, ${r.useCaseCards} use-case cards, ${r.scenarioProfiles} scenario profiles${r.demo ? ', people and seed plan' : ''}, ${r.warnings} warnings`;
  deps.io.log(`${r.ok ? 'valid' : 'INVALID'}: ${counts} (${dir})`);
  return r.ok;
}
