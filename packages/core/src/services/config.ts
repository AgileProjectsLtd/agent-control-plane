// SPDX-License-Identifier: Apache-2.0
// Versioned Markdown documents: immutable revisions in blob storage and a single conditionally-updated
// manifest that names the current revision of each settings document. This is storage, not a user-facing
// feature: people change settings through forms, and every change is kept as a revision they can export.
import { type BudgetsDocument, type ConfigDocumentMeta, type ConfigManifest, type OrganisationDocument, type RulesDocument, type UseCaseCardDocument, type ValidationIssue } from '@acp/contracts';
import { validateMarkdown, validateSnapshot, type ValidatedDocument } from '@acp/config';
import type { AppContext } from '../ports';
import { AcpError, StoreUnavailableError, conflict, contention, invalid, notFound } from '../errors';
import { pad } from '../ids';
import { notExists, orConflict, queryAll, revisionIs, retryOnConflict } from '../store';
import { audit } from './audit';

/** Immutable documents cached only by content hash. */
const docCache = new Map<string, ValidatedDocument>();
const MAX_CACHE = 500;

export interface ActiveConfig {
  revision: number;
  manifest: ConfigManifest;
  documents: Map<string, ValidatedDocument>;
  organisation: OrganisationDocument;
  budgets: BudgetsDocument;
  rules: RulesDocument;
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
  if (!meta) throw notFound(`revision ${docId}@${revision}`);
  const hash = meta.hash as string;
  if (expectedHash && expectedHash !== hash) throw new AcpError('config_invalid', `hash mismatch for ${docId}@${revision}`, { status: 503 });
  const markdown = await ctx.blobs.get(meta.blobKey as string);
  if (markdown === undefined) throw new AcpError('config_unavailable', `content missing for ${docId}@${revision}`);
  // What was read is always verified against the recorded hash, even when the parsed document is already cached:
  // the text is handed back to the caller.
  const result = validateMarkdown(markdown);
  if (!result.valid || !result.document || result.document.hash !== hash) {
    throw new AcpError('config_invalid', `stored document ${docId}@${revision} failed verification`, { status: 503 });
  }
  if (docCache.size > MAX_CACHE) docCache.clear();
  docCache.set(hash, result.document);
  return { doc: result.document, markdown, meta: toMeta(meta) };
}

/** A document's parsed content by its immutable hash (no storage read when it is cached). */
export async function loadDocByHash(ctx: AppContext, docId: string, revision: number, hash: string): Promise<ValidatedDocument> {
  const cached = docCache.get(hash);
  if (cached) return cached;
  return (await loadRevision(ctx, docId, revision, hash)).doc;
}

function buildActive(manifest: ConfigManifest, documents: Map<string, ValidatedDocument>): ActiveConfig {
  const req = <T>(id: string): T => {
    const d = documents.get(id);
    if (!d) throw new AcpError('config_unavailable', `workspace settings lack ${id}`);
    return d.data as T;
  };
  return { revision: manifest.revision, manifest, documents, organisation: req('organisation'), budgets: req('budgets'), rules: req('rules') };
}

/**
 * Reads the manifest from authoritative storage (strongly consistent) on every call and resolves
 * documents by immutable hash. Fails closed on any inconsistency.
 */
export async function loadActiveConfig(ctx: AppContext): Promise<ActiveConfig> {
  let manifest: ConfigManifest | undefined;
  try {
    manifest = await getManifest(ctx);
  } catch (e) {
    if (e instanceof StoreUnavailableError) throw new AcpError('config_unavailable', 'settings store unavailable');
    throw e;
  }
  if (!manifest) throw new AcpError('config_unavailable', 'this workspace has no settings yet');
  const documents = new Map<string, ValidatedDocument>();
  try {
    await Promise.all(
      Object.entries(manifest.documents).map(async ([docId, ref]) => {
        documents.set(docId, await loadDocByHash(ctx, docId, ref.revision, ref.hash));
      }),
    );
  } catch (e) {
    if (e instanceof AcpError) throw e;
    throw new AcpError('config_unavailable', 'settings could not be verified');
  }
  return buildActive(manifest, documents);
}

/** Stores a new immutable revision of a document. It takes effect only when the manifest names it. */
export async function uploadRevision(ctx: AppContext, markdown: string, author: string, opts: { expectedDocId?: string } = {}): Promise<{ meta: ConfigDocumentMeta; doc: ValidatedDocument; issues: ValidationIssue[] }> {
  const result = validateMarkdown(markdown);
  if (!result.valid || !result.document) throw invalid('some details are not valid', { issues: result.issues });
  const doc = result.document;
  if (opts.expectedDocId && doc.docId !== opts.expectedDocId) throw invalid(`document id ${doc.docId} does not match ${opts.expectedDocId}`);
  if (doc.kind === 'ScenarioProfile') throw invalid('scenario profiles belong to demo content files, not to a workspace');
  return retryOnConflict(
    async () => {
      const head = await ctx.store.get('config', `DOC#${doc.docId}`, 'HEAD');
      const latest = (head?.latestRevision as number | undefined) ?? 0;
      const revision = latest + 1;
      const key = blobKey(doc.docId, revision, doc.hash);
      const now = ctx.clock.now().toISOString();
      await ctx.blobs.putImmutable(key, markdown, 'text/markdown; charset=utf-8');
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
          item: { pk: `DOC#${doc.docId}`, sk: `REV#${pad(revision)}`, docId: doc.docId, kind: doc.kind, schemaVersion: doc.schemaVersion, revision, hash: doc.hash, author, createdAt: now, status: 'draft', sizeBytes: doc.sizeBytes, blobKey: key },
          condition: notExists,
        },
      ]);
      docCache.set(doc.hash, doc);
      const meta = toMeta({ docId: doc.docId, kind: doc.kind, schemaVersion: 1, revision, hash: doc.hash, author, createdAt: now, status: 'draft', sizeBytes: doc.sizeBytes });
      return { meta, doc, issues: result.issues };
    },
    { attempts: 5, exhausted: () => contention('saved at the same time as another change; try again') },
  );
}

export interface ActivationCandidate {
  docId: string;
  revision: number;
}

/** Current cards of all registered use cases that are not retired. */
async function registeredCards(ctx: AppContext): Promise<UseCaseCardDocument[]> {
  const useCases = await queryAll(ctx.store, 'registry', { index: 'gsi1', pk: 'USECASES' }, 5000);
  const cards: UseCaseCardDocument[] = [];
  for (const a of useCases) {
    if (a.state === 'retired') continue;
    cards.push((await loadDocByHash(ctx, `use-case-card.${a.useCaseId as string}`, a.cardRevision as number, a.cardHash as string)).data as unknown as UseCaseCardDocument);
  }
  return cards;
}

/** Checks the settings as they would be with the candidates in place (for example: no card left in a removed business unit). */
export async function validateCandidates(ctx: AppContext, candidates: ActivationCandidate[]): Promise<{ valid: boolean; issues: ValidationIssue[] }> {
  const manifest = await getManifest(ctx);
  const documents = new Map<string, ValidatedDocument>();
  if (manifest) {
    for (const [docId, ref] of Object.entries(manifest.documents)) documents.set(docId, await loadDocByHash(ctx, docId, ref.revision, ref.hash));
  }
  const issues: ValidationIssue[] = [];
  for (const c of candidates) {
    const { doc } = await loadRevision(ctx, c.docId, c.revision);
    if (doc.kind === 'UseCaseCard') {
      issues.push({ path: c.docId, message: 'use-case cards are saved as use cases, not as settings', severity: 'error' });
      continue;
    }
    documents.set(c.docId, doc);
    issues.push(...doc.issues.map((i) => ({ ...i, path: `${c.docId}${i.path === '/' ? '' : i.path}` })));
  }
  issues.push(...validateSnapshot(documents, await registeredCards(ctx)));
  return { valid: !issues.some((i) => i.severity === 'error'), issues };
}

/**
 * Puts candidate revisions into effect by conditionally replacing the single manifest pointer.
 * `expectedManifestRevision` provides optimistic concurrency (409 on conflict).
 */
export async function activate(ctx: AppContext, candidates: ActivationCandidate[], expectedManifestRevision: number, actor: string, opts: { requestId?: string; reason?: string } = {}): Promise<ConfigManifest> {
  const report = await validateCandidates(ctx, candidates);
  if (!report.valid) throw invalid(report.issues.find((i) => i.severity === 'error')?.message ?? 'settings are not valid', { issues: report.issues });
  const current = await getManifest(ctx);
  const currentRevision = current?.revision ?? 0;
  if (currentRevision !== expectedManifestRevision) throw conflict('settings were changed by someone else; reload and try again', { currentRevision });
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
  await orConflict(
    ctx.store.transact([
      { type: 'put', table: 'config', item: { pk: 'MANIFEST', sk: 'ACTIVE', ...manifest }, condition: revisionIs(currentRevision) },
      { type: 'put', table: 'config', item: { pk: 'MANIFEST', sk: `REV#${pad(revision)}`, ...manifest, changes }, condition: notExists },
    ]),
    () => conflict('settings were changed by someone else; reload and try again'),
  );
  for (const ch of changes) {
    await audit(ctx, {
      actor: { type: actor === 'system' ? 'system' : 'human', id: actor },
      action: `settings.${ch.docId}.change`,
      target: { type: 'settings', id: ch.docId },
      outcome: 'success',
      beforeHash: ch.beforeHash,
      afterHash: ch.afterHash,
      requestId: opts.requestId,
      reason: opts.reason,
      details: { revision: documents[ch.docId]!.revision },
    });
  }
  return manifest;
}

/**
 * Saves one settings document and puts it into effect in a single step. `expectedRevision` is the revision of
 * that document the editor started from (409 when someone else changed it first). Returns the new revision.
 */
export async function putDocument(ctx: AppContext, docId: string, markdown: string, expectedRevision: number | undefined, actor: string, opts: { requestId?: string } = {}): Promise<number> {
  const before = await getManifest(ctx);
  const current = before?.documents[docId]?.revision ?? 0;
  if (expectedRevision !== undefined && expectedRevision !== current) throw conflict('this was changed by someone else; reload and try again', { currentRevision: current });
  const { meta } = await uploadRevision(ctx, markdown, actor, { expectedDocId: docId });
  // Another settings document may change in between; that is not a conflict for this one, so retry on the new manifest.
  for (let attempt = 0; ; attempt++) {
    const manifest = await getManifest(ctx);
    if ((manifest?.documents[docId]?.revision ?? 0) !== current) throw conflict('this was changed by someone else; reload and try again');
    try {
      await activate(ctx, [{ docId, revision: meta.revision }], manifest?.revision ?? 0, actor, opts);
      return meta.revision;
    } catch (e) {
      if (!(e instanceof AcpError) || e.code !== 'conflict' || attempt >= 3) throw e;
    }
  }
}

/** Idempotent seeding: uploads and activates only documents missing from the manifest. */
export async function seedDefaults(ctx: AppContext, sources: Array<{ docId: string; markdown: string }>, actor = 'system'): Promise<{ seeded: string[]; skipped: string[] }> {
  const manifest = await getManifest(ctx);
  const missing = sources.filter((s) => !manifest?.documents[s.docId]);
  const skipped = sources.filter((s) => manifest?.documents[s.docId]).map((s) => s.docId);
  if (missing.length === 0) return { seeded: [], skipped };
  const candidates: ActivationCandidate[] = [];
  for (const s of missing) {
    // Reuse an existing identical revision if a previous attempt was interrupted.
    const revs = await queryAll(ctx.store, 'config', { pk: `DOC#${s.docId}`, skPrefix: 'REV#' }, 1000);
    const parsed = validateMarkdown(s.markdown);
    if (!parsed.valid || !parsed.document) throw invalid(`default ${s.docId} is invalid`, { issues: parsed.issues });
    const existing = revs.find((r) => r.hash === parsed.document!.hash);
    const revision = existing ? (existing.revision as number) : (await uploadRevision(ctx, s.markdown, actor, { expectedDocId: s.docId })).meta.revision;
    candidates.push({ docId: s.docId, revision });
  }
  await activate(ctx, candidates, manifest?.revision ?? 0, actor, { reason: 'first set-up' });
  return { seeded: missing.map((m) => m.docId), skipped };
}

/** Exports the current settings documents as Markdown. */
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
