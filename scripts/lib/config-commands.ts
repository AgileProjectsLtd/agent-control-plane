// SPDX-License-Identifier: Apache-2.0
// Offline validation plus export/import of Markdown configuration via the ops Lambda.
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { loadConfigDirectory, validateSnapshot } from '@acp/config';
import type { AgentCardDocument, ValidationIssue } from '@acp/contracts';
import { requireOption, requireRegion, type ParsedCommand } from './args';
import { callerIdentity, invokeOps } from './aws';
import { CliError, confirm } from './io';
import type { Deps } from './context';

export interface ValidateReport {
  ok: boolean;
  documents: number;
  templates: number;
  fileErrors: Array<{ file: string; issues: ValidationIssue[] }>;
  snapshotIssues: ValidationIssue[];
  warnings: number;
}

export function validateDirectory(dir: string): ValidateReport {
  if (!existsSync(dir) || !statSync(dir).isDirectory()) throw new CliError(`${dir} is not a directory`);
  const loaded = loadConfigDirectory(dir);
  const cards = [...loaded.templates.values()].map((d) => d.data as unknown as AgentCardDocument);
  const snapshotIssues = validateSnapshot(loaded.documents, cards);
  const warnings = [...loaded.documents.values(), ...loaded.templates.values()].reduce((a, d) => a + d.issues.filter((i) => i.severity === 'warning').length, 0);
  return {
    ok: loaded.errors.length === 0 && !snapshotIssues.some((i) => i.severity === 'error'),
    documents: loaded.documents.size,
    templates: loaded.templates.size,
    fileErrors: loaded.errors,
    snapshotIssues,
    warnings,
  };
}

export async function runValidate(deps: Deps, p: ParsedCommand): Promise<boolean> {
  const dir = resolve(p.positionals[0] ?? join(deps.repoRoot, 'config', 'defaults'));
  const r = validateDirectory(dir);
  for (const f of r.fileErrors) for (const i of f.issues) deps.io.log(`ERROR ${f.file} ${i.path}: ${i.message}`);
  for (const i of r.snapshotIssues) deps.io.log(`${i.severity === 'error' ? 'ERROR' : 'WARN '} ${i.path}: ${i.message}`);
  deps.io.log(`${r.ok ? 'valid' : 'INVALID'}: ${r.documents} documents, ${r.templates} Agent Card templates, ${r.warnings} warnings (${dir})`);
  return r.ok;
}

export async function runExport(deps: Deps, p: ParsedCommand): Promise<void> {
  const out = resolve(requireOption(p, 'out', 'destination directory'));
  const aws = deps.aws(requireRegion(p), p.common.profile);
  const r = await invokeOps<{ documents: Array<{ docId: string; revision: number; hash: string; markdown: string }> }>(aws, p.common.name, { action: 'export-config' });
  mkdirSync(out, { recursive: true });
  for (const d of r.documents ?? []) {
    if (!/^[a-z][a-z0-9.-]{0,120}$/.test(d.docId)) throw new CliError(`unexpected document id ${d.docId}`);
    writeFileSync(join(out, `${d.docId}.md`), d.markdown);
  }
  deps.io.log(`Exported ${r.documents?.length ?? 0} active documents to ${out}`);
}

export async function runImport(deps: Deps, p: ParsedCommand): Promise<void> {
  const dir = resolve(p.positionals[0] ?? requireOption(p, 'from', 'directory of Markdown documents'));
  const report = validateDirectory(dir);
  if (!report.ok) {
    for (const f of report.fileErrors) for (const i of f.issues) deps.io.log(`ERROR ${f.file} ${i.path}: ${i.message}`);
    for (const i of report.snapshotIssues.filter((x) => x.severity === 'error')) deps.io.log(`ERROR ${i.path}: ${i.message}`);
    throw new CliError('import aborted: documents failed offline validation');
  }
  const files = readdirSync(dir, { recursive: true }).map(String).filter((f) => f.endsWith('.md'));
  const documents = files.map((f) => ({ markdown: readFileSync(join(dir, f), 'utf8') }));
  const activate = p.values.activate === true;
  const aws = deps.aws(requireRegion(p), p.common.profile);
  const id = await callerIdentity(aws);
  if (!(await confirm(deps.io, `Upload ${documents.length} documents as draft revisions${activate ? ' and ACTIVATE them' : ''} in "${p.common.name}"?`, p.common.yes))) throw new CliError('import cancelled', 2);
  const r = await invokeOps<{ uploaded: number; activated: boolean; manifestRevision?: number }>(aws, p.common.name, { action: 'import-config', documents, activate, actor: id.arn });
  deps.io.log(`Uploaded ${r.uploaded} revisions${r.activated ? `; activated manifest revision ${r.manifestRevision}` : ' as drafts (activate from the console after review)'}.`);
}
