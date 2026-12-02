// SPDX-License-Identifier: Apache-2.0
// Markdown configuration store: immutable revisions in blob storage, a single
// conditionally-updated active manifest pointer, validation, activation and export.
import {
  type AgentCardDocument,
  type BudgetsDocument,
  type ConfigDocumentMeta,
  type ConfigManifest,
  type DashboardDocument,
  type DeploymentSettingsDocument,
  type EvaluationTemplateDocument,
  type ModelCatalogueDocument,
  type OrganisationDocument,
  type PermissionsBoundaryDocument,
  type PolicySetDocument,
  type RolesDocument,
  type ToolCatalogueDocument,
  type AgentPermissionsDocument,
  type ValidationIssue,
  type ConfigKind,
} from '@acp/contracts';
import { validateMarkdown, validateSnapshot, type ValidatedDocument, kindForDocId } from '@acp/config';
import type { AppContext } from '../ports';
import { AcpError, ConditionFailedError, StoreUnavailableError, conflict, invalid, notFound } from '../errors';
import { pad } from '../ids';
import { notExists, queryAll, revisionIs } from '../store';
import { audit } from './audit';

/** Immutable documents cached only by content hash. */
const docCache = new Map<string, ValidatedDocument>();
const MAX_CACHE = 500;

export interface ActiveConfig {
  revision: number;
  manifest: ConfigManifest;
  documents: Map<string, ValidatedDocument>;
  organisation: OrganisationDocument;
  models: ModelCatalogueDocument;
  tools: ToolCatalogueDocument;
  budgets: BudgetsDocument;
  roles: RolesDocument;
  deployment: DeploymentSettingsDocument;
  boundary: PermissionsBoundaryDocument;
  policies: PolicySetDocument[];
  permissions(id: string): AgentPermissionsDocument | undefined;
  evaluation(id: string): EvaluationTemplateDocument | undefined;
  dashboard(id: string): DashboardDocument | undefined;
}

const blobKey = (docId: string, revision: number, hash: string) => `config/${docId}/${pad(revision)}-${hash}.md`;

export function toMeta(item: Record<string, unknown>): ConfigDocumentMeta {
  return {
    docId: item.docId as string,
    kind: item.kind as string,
    schemaVersion: item.schemaVersion as number,
    revision: item.revision as number,
    hash: item.hash as string,
    author: item.author as string,
    createdAt: item.createdAt as string,
    status: (item.status as ConfigDocumentMeta['status']) ?? 'draft',
    sizeBytes: item.sizeBytes as number,
  };
}

export async function getManifest(ctx: AppContext): Promise<ConfigManifest | undefined> {
  const item = await ctx.store.get('config', 'MANIFEST', 'ACTIVE');
  if (!item) return undefined;
  return { revision: item.revision as number, activatedAt: item.activatedAt as string, activatedBy: item.activatedBy as string, documents: item.documents as ConfigManifest['documents'] };
}

/** Loads a document revision by docId/revision, verifying its content hash. */
export async function loadRevision(ctx: AppContext, docId: string, revision: number, expectedHash?: string): Promise<{ doc: ValidatedDocument; markdown: string; meta: ConfigDocumentMeta }> {
  const meta = await ctx.store.get('config', `DOC#${docId}`, `REV#${pad(revision)}`);
  if (!meta) throw notFound(`config revision ${docId}@${revision}`);
  const hash = meta.hash as string;
  if (expectedHash && expectedHash !== hash) throw new AcpError('config_invalid', `hash mismatch for ${docId}@${revision}`, { status: 503 });
  const cached = docCache.get(hash);
  const markdown = await ctx.blobs.get(meta.blobKey as string);
  if (markdown === undefined) throw new AcpError('config_unavailable', `content missing for ${docId}@${revision}`, { status: 503 });
  if (cached) return { doc: cached, markdown, meta: toMeta(meta) };
  const result = validateMarkdown(markdown);
  if (!result.valid || !result.document || result.document.hash !== hash) {
    throw new AcpError('config_invalid', `stored document ${docId}@${revision} failed verification`, { status: 503 });
  }
  if (docCache.size > MAX_CACHE) docCache.clear();
  docCache.set(hash, result.document);
  return { doc: result.document, markdown, meta: toMeta(meta) };
}

async function loadDocByHash(ctx: AppContext, docId: string, revision: number, hash: string): Promise<ValidatedDocument> {
  const cached = docCache.get(hash);
  if (cached) return cached;
  return (await loadRevision(ctx, docId, revision, hash)).doc;
}

function buildActive(manifest: ConfigManifest, documents: Map<string, ValidatedDocument>): ActiveConfig {
  const req = <T>(id: string): T => {
    const d = documents.get(id);
    if (!d) throw new AcpError('config_unavailable', `active configuration lacks ${id}`, { status: 503 });
    return d.data as T;
  };
  const policies = [...documents.values()].filter((d) => d.kind === 'PolicySet').map((d) => d.data as unknown as PolicySetDocument);
  return {
    revision: manifest.revision,
    manifest,
    documents,
    organisation: req('organisation'),
    models: req('models'),
    tools: req('tools'),
    budgets: req('budgets'),
    roles: req('roles'),
    deployment: req('deployment'),
    boundary: req('permissions-boundary'),
    policies,
    permissions: (id) => documents.get(`permissions.${id}`)?.data as AgentPermissionsDocument | undefined,
    evaluation: (id) => documents.get(`evaluation.${id}`)?.data as EvaluationTemplateDocument | undefined,
    dashboard: (id) => documents.get(`dashboard.${id}`)?.data as DashboardDocument | undefined,
  };
}

/**
 * Reads the active manifest from authoritative storage (strongly consistent) on every
 * call and resolves documents by immutable hash. Fails closed on any inconsistency.
 */
export async function loadActiveConfig(ctx: AppContext): Promise<ActiveConfig> {
  let manifest: ConfigManifest | undefined;
  try {
    manifest = await getManifest(ctx);
  } catch (e) {
    if (e instanceof StoreUnavailableError) throw new AcpError('config_unavailable', 'configuration store unavailable', { status: 503 });
    throw e;
  }
  if (!manifest) throw new AcpError('config_unavailable', 'no active configuration; run installation seeding', { status: 503 });
  const documents = new Map<string, ValidatedDocument>();
  try {
    await Promise.all(
      Object.entries(manifest.documents).map(async ([docId, ref]) => {
        documents.set(docId, await loadDocByHash(ctx, docId, ref.revision, ref.hash));
      }),
    );
  } catch (e) {
    if (e instanceof AcpError) throw e;
    throw new AcpError('config_unavailable', 'configuration could not be verified', { status: 503 });
  }
  return buildActive(manifest, documents);
}

/** Stores a new immutable draft revision of a document. */
export async function uploadRevision(
  ctx: AppContext,
  markdown: string,
  author: string,
  opts: { expectedDocId?: string; allowAgentCard?: boolean } = {},
): Promise<{ meta: ConfigDocumentMeta; doc: ValidatedDocument; issues: ValidationIssue[] }> {
  const result = validateMarkdown(markdown);
  if (!result.valid || !result.document) throw invalid('document failed validation', { issues: result.issues });
  const doc = result.document;
  if (opts.expectedDocId && doc.docId !== opts.expectedDocId) throw invalid(`document id ${doc.docId} does not match ${opts.expectedDocId}`);
  if (doc.kind === 'AgentCard' && !opts.allowAgentCard) throw invalid('Agent Cards are managed through the agent registry API');
  if (doc.kind === 'Release') throw invalid('Release documents are created through the release API');
  for (let attempt = 0; attempt < 5; attempt++) {
    const head = await ctx.store.get('config', `DOC#${doc.docId}`, 'HEAD');
    const latest = (head?.latestRevision as number | undefined) ?? 0;
    const revision = latest + 1;
    const key = blobKey(doc.docId, revision, doc.hash);
    const now = ctx.clock.now().toISOString();
    await ctx.blobs.putImmutable(key, markdown, 'text/markdown; charset=utf-8');
    try {
      await ctx.store.transact([
        {
          type: 'put',
          table: 'config',
          item: { pk: `DOC#${doc.docId}`, sk: 'HEAD', docId: doc.docId, kind: doc.kind, latestRevision: revision, revision },
          condition: revisionIs(head ? (head.revision as number) : 0),
        },
        {
          type: 'put',
          table: 'config',
          item: {
            pk: `DOC#${doc.docId}`,
            sk: `REV#${pad(revision)}`,
            docId: doc.docId,
            kind: doc.kind,
            schemaVersion: doc.schemaVersion,
            revision,
            hash: doc.hash,
            author,
            createdAt: now,
            status: 'draft',
            sizeBytes: doc.sizeBytes,
            blobKey: key,
            gsi1pk: 'DOCS',
            gsi1sk: doc.docId,
          },
          condition: notExists,
        },
      ]);
      docCache.set(doc.hash, doc);
      const meta = toMeta({ docId: doc.docId, kind: doc.kind, schemaVersion: 1, revision, hash: doc.hash, author, createdAt: now, status: 'draft', sizeBytes: doc.sizeBytes });
      return { meta, doc, issues: result.issues };
    } catch (e) {
      if (e instanceof ConditionFailedError) continue;
      throw e;
    }
  }
  throw new AcpError('conflict', 'concurrent revision upload; retry', { status: 409, retryable: true });
}

export async function listRevisions(ctx: AppContext, docId: string): Promise<ConfigDocumentMeta[]> {
  const items = await queryAll(ctx.store, 'config', { pk: `DOC#${docId}`, skPrefix: 'REV#', descending: true }, 1000);
  const manifest = await getManifest(ctx);
  const active = manifest?.documents[docId]?.revision;
  return items.map((i) => ({ ...toMeta(i), status: i.revision === active ? 'active' : (i.revision as number) < (active ?? 0) ? 'superseded' : 'draft' }));
}

export interface ActivationCandidate {
  docId: string;
  revision: number;
}

export interface ValidationReport {
  valid: boolean;
  issues: ValidationIssue[];
  impact: { affectedAgents: string[]; summary: string[] };
  diff: Array<{ docId: string; lines: DiffLine[] }>;
}
export interface DiffLine {
  op: ' ' | '+' | '-';
  text: string;
}

/** Minimal LCS line diff (bounded). */
export function lineDiff(a: string, b: string, max = 3000): DiffLine[] {
  const x = a.split('\n').slice(0, max);
  const y = b.split('\n').slice(0, max);
  const n = x.length;
  const m = y.length;
  const dp: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i]![j] = x[i] === y[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (x[i] === y[j]) {
      out.push({ op: ' ', text: x[i]! });
      i++;
      j++;
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) out.push({ op: '-', text: x[i++]! });
    else out.push({ op: '+', text: y[j++]! });
  }
  while (i < n) out.push({ op: '-', text: x[i++]! });
  while (j < m) out.push({ op: '+', text: y[j++]! });
  return out;
}

/** Loads current Agent Cards of all non-retired registered agents. */
async function registeredCards(ctx: AppContext): Promise<AgentCardDocument[]> {
  const agents = await queryAll(ctx.store, 'registry', { index: 'gsi1', pk: 'AGENTS' }, 5000);
  const cards: AgentCardDocument[] = [];
  for (const a of agents) {
    if (a.state === 'retired') continue;
    const { doc } = await loadRevision(ctx, `agent-card.${a.agentId as string}`, a.cardRevision as number, a.cardHash as string);
    cards.push(doc.data as unknown as AgentCardDocument);
  }
  return cards;
}

/** Validates a candidate snapshot (active documents with candidates substituted). */
export async function validateCandidates(ctx: AppContext, candidates: ActivationCandidate[]): Promise<ValidationReport> {
  const manifest = await getManifest(ctx);
  const documents = new Map<string, ValidatedDocument>();
  if (manifest) {
    for (const [docId, ref] of Object.entries(manifest.documents)) documents.set(docId, await loadDocByHash(ctx, docId, ref.revision, ref.hash));
  }
  const diff: ValidationReport['diff'] = [];
  const issues: ValidationIssue[] = [];
  const changedKinds = new Set<ConfigKind>();
  for (const c of candidates) {
    const { doc, markdown } = await loadRevision(ctx, c.docId, c.revision);
    if (doc.kind === 'AgentCard' || doc.kind === 'Release') {
      issues.push({ path: c.docId, message: `${doc.kind} documents are not activated through the configuration manifest`, severity: 'error' });
      continue;
    }
    const activeRef = manifest?.documents[c.docId];
    const before = activeRef ? (await loadRevision(ctx, c.docId, activeRef.revision)).markdown : '';
    diff.push({ docId: c.docId, lines: lineDiff(before, markdown) });
    documents.set(c.docId, doc);
    changedKinds.add(doc.kind);
    issues.push(...doc.issues.map((i) => ({ ...i, path: `${c.docId}${i.path === '/' ? '' : i.path}` })));
  }
  const cards = await registeredCards(ctx);
  issues.push(...validateSnapshot(documents, cards));
  const affected = new Set<string>();
  const summary: string[] = [];
  for (const kind of changedKinds) {
    if (kind === 'PolicySet' || kind === 'Budgets' || kind === 'Organisation' || kind === 'DeploymentSettings' || kind === 'PermissionsBoundary') {
      cards.forEach((c) => affected.add(c.id));
      summary.push(`${kind} change applies to all registered agents in scope; future coverage is not guaranteed by preview`);
    } else if (kind === 'ModelCatalogue' || kind === 'ToolCatalogue') {
      const field = kind === 'ModelCatalogue' ? 'modelRefs' : 'toolRefs';
      cards.forEach((c) => (c[field] as string[]).length && affected.add(c.id));
      summary.push(`${kind} change affects agents referencing catalogue entries`);
    } else if (kind === 'AgentPermissions') {
      cards.filter((c) => candidates.some((x) => x.docId === `permissions.${c.permissionsRef}`)).forEach((c) => affected.add(c.id));
      summary.push('Permissions change requires an explicit IAM apply per stage; reconciliation will report drift until applied');
    } else summary.push(`${kind} change`);
  }
  return { valid: !issues.some((i) => i.severity === 'error'), issues, impact: { affectedAgents: [...affected].sort(), summary }, diff };
}

/**
 * Activates candidate revisions by conditionally replacing the single manifest pointer.
 * `expectedManifestRevision` provides optimistic concurrency (409 on conflict).
 */
export async function activate(
  ctx: AppContext,
  candidates: ActivationCandidate[],
  expectedManifestRevision: number,
  actor: string,
  opts: { requestId?: string; reason?: string } = {},
): Promise<ConfigManifest> {
  const report = await validateCandidates(ctx, candidates);
  if (!report.valid) throw invalid('candidate configuration is invalid', { issues: report.issues });
  const current = await getManifest(ctx);
  const currentRevision = current?.revision ?? 0;
  if (currentRevision !== expectedManifestRevision) throw conflict(`manifest revision is ${currentRevision}, expected ${expectedManifestRevision}`, { currentRevision });
  const documents = { ...(current?.documents ?? {}) };
  const changes: Array<{ docId: string; beforeHash?: string; afterHash: string }> = [];
  for (const c of candidates) {
    const meta = await ctx.store.get('config', `DOC#${c.docId}`, `REV#${pad(c.revision)}`);
    if (!meta) throw notFound(`revision ${c.docId}@${c.revision}`);
    changes.push({ docId: c.docId, beforeHash: documents[c.docId]?.hash, afterHash: meta.hash as string });
    documents[c.docId] = { revision: c.revision, hash: meta.hash as string, kind: meta.kind as string, schemaVersion: meta.schemaVersion as number };
  }
  const now = ctx.clock.now().toISOString();
  const revision = currentRevision + 1;
  const manifest: ConfigManifest = { revision, activatedAt: now, activatedBy: actor, documents };
  try {
    await ctx.store.transact([
      { type: 'put', table: 'config', item: { pk: 'MANIFEST', sk: 'ACTIVE', ...manifest }, condition: revisionIs(currentRevision) },
      { type: 'put', table: 'config', item: { pk: 'MANIFEST', sk: `REV#${pad(revision)}`, ...manifest, changes }, condition: notExists },
    ]);
  } catch (e) {
    if (e instanceof ConditionFailedError) throw conflict('configuration was activated concurrently; reload and retry');
    throw e;
  }
  for (const ch of changes) {
    await audit(ctx, {
      actor: { type: actor === 'system' ? 'system' : 'human', id: actor },
      action: 'config.activate',
      target: { type: 'config', id: ch.docId },
      outcome: 'success',
      beforeHash: ch.beforeHash,
      afterHash: ch.afterHash,
      policyRevision: revision,
      requestId: opts.requestId,
      reason: opts.reason,
    });
  }
  return manifest;
}

/** Idempotent seeding: uploads and activates only documents missing from the manifest. */
export async function seedDefaults(ctx: AppContext, sources: Array<{ docId: string; markdown: string }>, actor = 'system'): Promise<{ seeded: string[]; skipped: string[] }> {
  const manifest = await getManifest(ctx);
  const missing = sources.filter((s) => !manifest?.documents[s.docId]);
  const skipped = sources.filter((s) => manifest?.documents[s.docId]).map((s) => s.docId);
  if (missing.length === 0) return { seeded: [], skipped };
  const candidates: ActivationCandidate[] = [];
  for (const s of missing) {
    // Reuse an existing identical draft revision if a previous seed attempt was interrupted.
    const revs = await listRevisions(ctx, s.docId);
    const parsed = validateMarkdown(s.markdown);
    if (!parsed.valid || !parsed.document) throw invalid(`default ${s.docId} is invalid`, { issues: parsed.issues });
    const existing = revs.find((r) => r.hash === parsed.document!.hash);
    const meta = existing ?? (await uploadRevision(ctx, s.markdown, actor, { expectedDocId: s.docId })).meta;
    candidates.push({ docId: s.docId, revision: meta.revision });
  }
  await activate(ctx, candidates, manifest?.revision ?? 0, actor, { reason: 'seed missing defaults' });
  return { seeded: missing.map((m) => m.docId), skipped };
}

/** Exports all active documents as Markdown. */
export async function exportActive(ctx: AppContext): Promise<Array<{ docId: string; revision: number; hash: string; markdown: string }>> {
  const manifest = await getManifest(ctx);
  if (!manifest) return [];
  const out = [];
  for (const [docId, ref] of Object.entries(manifest.documents).sort(([a], [b]) => a.localeCompare(b))) {
    const { markdown } = await loadRevision(ctx, docId, ref.revision, ref.hash);
    out.push({ docId, revision: ref.revision, hash: ref.hash, markdown });
  }
  return out;
}

export function activationPermissionFor(docId: string): 'config.activate.policy' | 'config.activate.budget' | 'config.activate.models' | null {
  const kind = kindForDocId(docId);
  if (kind === 'PolicySet') return 'config.activate.policy';
  if (kind === 'Budgets') return 'config.activate.budget';
  if (kind === 'ModelCatalogue') return 'config.activate.models';
  return null;
}
