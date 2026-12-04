// SPDX-License-Identifier: Apache-2.0
// The register: one card per AI use case (kept as versioned Markdown), its lifecycle state and what the
// workspace's rules have to say about it.
import { LIMITS, type ApprovalRecord, type ApprovalStatus, type CoverageLevel, type RuleId, type UseCaseCardDocument, type UseCaseState, type UseCaseSummary } from '@acp/contracts';
import { toMarkdown } from '@acp/config';
import type { AppContext } from '../ports';
import { conflict, contention, invalid, namedId, notFound } from '../errors';
import { mutateRevisioned, notExists, orConflict, queryAll, revisionIs, type Item } from '../store';
import { audit, byHuman, stripKeys } from './audit';
import { loadActiveConfig, loadRevision, uploadRevision } from './config';
import { enabledRules, flagsFor, outgrows, reviewDue, type EnabledRules } from './rules';

export interface UseCaseItem extends Item {
  useCaseId: string;
  name: string;
  type: UseCaseSummary['type'];
  provider: string;
  product?: string;
  businessUnitId: string;
  ownerName?: string;
  ownerEmail?: string;
  risk: UseCaseSummary['risk'];
  dataCategories: UseCaseSummary['dataCategories'];
  state: UseCaseState;
  revision: number;
  cardRevision: number;
  cardHash: string;
  createdAt: string;
  updatedAt: string;
  createdBy: string;
  /** When someone last registered, changed or confirmed the entry. */
  lastReviewedAt: string;
  pausedReason?: string;
  pausedAt?: string;
}

export const useCaseKey = (useCaseId: string) => ({ pk: `USECASE#${useCaseId}`, sk: 'META' });

export async function getUseCaseItem(ctx: AppContext, useCaseId: string): Promise<UseCaseItem | undefined> {
  return (await ctx.store.get('registry', `USECASE#${useCaseId}`, 'META')) as UseCaseItem | undefined;
}
export async function requireUseCase(ctx: AppContext, useCaseId: string): Promise<UseCaseItem> {
  const a = await getUseCaseItem(ctx, useCaseId);
  if (!a) throw notFound('use case');
  return a;
}
export async function listUseCaseItems(ctx: AppContext): Promise<UseCaseItem[]> {
  return (await queryAll(ctx.store, 'registry', { index: 'gsi1', pk: 'USECASES' }, 5000)) as UseCaseItem[];
}

/** The card as stored: its structured fields, the free-text notes under them and the whole Markdown file. */
export async function loadCard(ctx: AppContext, useCaseId: string, revision: number, hash?: string): Promise<{ card: UseCaseCardDocument; notes: string; markdown: string }> {
  const { doc, markdown } = await loadRevision(ctx, `use-case-card.${useCaseId}`, revision, hash);
  return { card: doc.data as unknown as UseCaseCardDocument, notes: doc.body.trim(), markdown };
}

// ---- writing cards ----

const CARD_FIELDS = ['id', 'name', 'type', 'provider', 'product', 'businessUnitId', 'ownerName', 'ownerEmail', 'technicalContact', 'risk', 'purpose', 'usedBy', 'dataCategories', 'limitations', 'benefitMethod', 'recordUrl', 'tags'] as const;

/** A register id from a name: "Copilot for ward notes" becomes `copilot-for-ward-notes`. */
export function slugFor(name: string): string {
  // Accents are dropped ("Résumé" → "resume"), not turned into separators.
  const slug = name.toLowerCase().normalize('NFKD').replace(/\p{M}+/gu, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48).replace(/-+$/, '');
  return /^[a-z]/.test(slug) ? slug : `use-case${slug ? `-${slug}` : ''}`;
}

/** Builds the card document from what a form sent: empty fields dropped, owner email lower-cased, fields in a fixed order. */
function cardFrontMatter(input: Record<string, unknown>, id: string): Record<string, unknown> {
  const fm: Record<string, unknown> = { kind: 'UseCaseCard', schemaVersion: 1 };
  const value = (k: string): unknown => {
    const v = k === 'id' ? id : input[k];
    if (typeof v !== 'string') return v;
    const t = v.trim();
    return k === 'ownerEmail' ? t.toLowerCase() : t;
  };
  for (const k of CARD_FIELDS) {
    const v = value(k);
    if (v === undefined || v === null || v === '' || (k === 'tags' && Array.isArray(v) && v.length === 0)) continue;
    fm[k] = v;
  }
  fm.dataCategories ??= [];
  // Anything unrecognised is kept so validation can name it, rather than silently dropping what someone sent.
  for (const [k, v] of Object.entries(input)) if (!(k in fm) && !(CARD_FIELDS as readonly string[]).includes(k) && k !== 'kind' && k !== 'schemaVersion') fm[k] = v;
  return fm;
}

function cardInput(body: Record<string, unknown>): { card: Record<string, unknown>; notes: string } {
  const card = body.card;
  if (typeof card !== 'object' || card === null || Array.isArray(card)) throw invalid('card is required');
  if (body.notes !== undefined && typeof body.notes !== 'string') throw invalid('notes must be text');
  return { card: card as Record<string, unknown>, notes: (body.notes as string | undefined) ?? '' };
}

async function requireBusinessUnit(ctx: AppContext, businessUnitId: unknown): Promise<void> {
  const { organisation } = await loadActiveConfig(ctx);
  if (!organisation.businessUnits.some((b) => b.id === businessUnitId)) {
    throw invalid('choose a business unit', { issues: [{ path: '/businessUnitId', message: `unknown business unit${namedId(businessUnitId)}`, severity: 'error' }] });
  }
}

const cardFields = (card: UseCaseCardDocument) => ({
  name: card.name,
  type: card.type,
  provider: card.provider,
  product: card.product,
  businessUnitId: card.businessUnitId,
  ownerName: card.ownerName,
  ownerEmail: card.ownerEmail,
  risk: card.risk,
  dataCategories: card.dataCategories,
});

/**
 * Registers a use case from the fields of a form. It starts as an idea, or as live when `alreadyInUse` says the
 * organisation is using it today (it then shows as not yet approved). The id comes from the name unless one is given.
 */
export async function registerUseCase(ctx: AppContext, body: Record<string, unknown>, actor: string, requestId?: string): Promise<UseCaseItem> {
  const { card: input, notes } = cardInput(body);
  if (body.alreadyInUse !== undefined && typeof body.alreadyInUse !== 'boolean') throw invalid('alreadyInUse must be true or false');
  const existing = await listUseCaseItems(ctx);
  if (existing.length >= LIMITS.useCasesPerWorkspace) throw conflict(`a workspace holds at most ${LIMITS.useCasesPerWorkspace} use cases`);
  let id = typeof input.id === 'string' && input.id.trim() ? input.id.trim() : undefined;
  if (id) {
    if (existing.some((u) => u.useCaseId === id)) throw conflict(`a use case with the id ${id} already exists`);
  } else {
    const base = slugFor(typeof input.name === 'string' ? input.name : '');
    const taken = new Set(existing.map((u) => u.useCaseId));
    id = base;
    for (let n = 2; taken.has(id); n++) id = `${base}-${n}`;
  }
  await requireBusinessUnit(ctx, input.businessUnitId);
  const { meta, doc } = await uploadRevision(ctx, toMarkdown(cardFrontMatter(input, id), notes), actor, { expectedDocId: `use-case-card.${id}` });
  const card = doc.data as unknown as UseCaseCardDocument;
  const now = ctx.clock.now().toISOString();
  const item: UseCaseItem = {
    ...useCaseKey(id),
    gsi1pk: 'USECASES',
    gsi1sk: id,
    useCaseId: id,
    ...cardFields(card),
    state: body.alreadyInUse ? 'live' : 'idea',
    revision: 1,
    cardRevision: meta.revision,
    cardHash: meta.hash,
    createdAt: now,
    updatedAt: now,
    createdBy: actor,
    lastReviewedAt: now,
  };
  await orConflict(ctx.store.put('registry', item, notExists), () => conflict(`a use case with the id ${id} already exists`));
  await audit(ctx, { actor: byHuman(actor), action: 'useCase.register', target: { type: 'use_case', id }, outcome: 'success', useCaseId: id, afterHash: meta.hash, requestId, details: { state: item.state } });
  return item;
}

/** Saves a changed card. Refused while an approval request is open, so approvers all sign the same card. */
export async function updateUseCaseCard(ctx: AppContext, useCaseId: string, body: Record<string, unknown>, actor: string, requestId?: string): Promise<UseCaseItem> {
  const { card: input, notes } = cardInput(body);
  const expectedRevision = body.expectedRevision;
  if (!Number.isInteger(expectedRevision)) throw invalid('expectedRevision is required');
  const useCase = await requireUseCase(ctx, useCaseId);
  if (useCase.state === 'retired') throw conflict('a retired use case cannot be changed');
  if (useCase.revision !== expectedRevision) throw conflict('this use case was changed by someone else; reload and try again', { currentRevision: useCase.revision });
  if (input.id !== undefined && input.id !== useCaseId) throw invalid('the id of a use case cannot change');
  if (await ctx.store.get('registry', `USECASE#${useCaseId}`, 'PENDING#use_case')) throw conflict('this use case is waiting for approval; withdraw the request to change the card');
  await requireBusinessUnit(ctx, input.businessUnitId);
  const { meta, doc } = await uploadRevision(ctx, toMarkdown(cardFrontMatter(input, useCaseId), notes), actor, { expectedDocId: `use-case-card.${useCaseId}` });
  const now = ctx.clock.now().toISOString();
  const next: UseCaseItem = { ...useCase, ...cardFields(doc.data as unknown as UseCaseCardDocument), cardRevision: meta.revision, cardHash: meta.hash, revision: useCase.revision + 1, updatedAt: now, lastReviewedAt: now };
  // An approval covers what was approved. A card changed to something riskier needs approving again: one that
  // was approved and not yet live goes back to assessed; one already in use stays in use and is flagged.
  const approvals = await listApprovalRecords(ctx);
  const approvalLapsed = approvalOf(useCase, approvals).approval === 'approved' && approvalOf(next, approvals).approval === 'lapsed';
  if (approvalLapsed && next.state === 'approved') next.state = 'assessed';
  await orConflict(ctx.store.put('registry', next, revisionIs(useCase.revision)), () => conflict('this use case was changed by someone else; reload and try again'));
  await audit(ctx, {
    actor: byHuman(actor),
    action: 'useCase.card.update',
    target: { type: 'use_case', id: useCaseId },
    outcome: 'success',
    useCaseId,
    beforeHash: useCase.cardHash,
    afterHash: meta.hash,
    requestId,
    details: approvalLapsed ? { approvalLapsed: true, state: next.state } : undefined,
  });
  return next;
}

/** Conditionally changes a use case with optimistic concurrency and bounded retries. */
export async function mutateUseCase(ctx: AppContext, useCaseId: string, fn: (a: UseCaseItem) => UseCaseItem | null): Promise<UseCaseItem> {
  return mutateRevisioned(ctx.store, 'registry', {
    load: () => requireUseCase(ctx, useCaseId),
    apply: fn,
    attempts: 5,
    exhausted: () => contention('this use case is being changed by someone else; try again'),
    stamp: (next) => (next.updatedAt = ctx.clock.now().toISOString()),
  });
}

// ---- reading: summaries ----

/**
 * How far the control plane reaches into this entry. Nothing here reads from or acts on a provider yet, so every
 * entry is `declared`: recorded by its owner and not checked. Higher levels arrive with provider connections.
 */
export function coverageOf(_useCase: UseCaseItem): CoverageLevel {
  return 'declared';
}

/** Storage item to API record. */
const toApprovalRecord = (item: Item): ApprovalRecord => {
  const { revision: _r, ...rest } = stripKeys(item) as Record<string, unknown>;
  return rest as unknown as ApprovalRecord;
};

/** Every approval request in the workspace, newest first. */
export async function listApprovalRecords(ctx: AppContext): Promise<ApprovalRecord[]> {
  return (await queryAll(ctx.store, 'registry', { index: 'gsi1', pk: 'APPROVALS', descending: true }, 5000)).map(toApprovalRecord);
}

/** What the register needs to know to describe its entries: the rules in force, the approvals and the time. */
export interface RegisterView {
  rules: EnabledRules;
  approvals: ApprovalRecord[];
  now: Date;
}
export async function registerView(ctx: AppContext): Promise<RegisterView> {
  const [config, approvals] = await Promise.all([loadActiveConfig(ctx), listApprovalRecords(ctx)]);
  return { rules: enabledRules(config.rules), approvals, now: ctx.clock.now() };
}

/**
 * Where a use case stands on approval: its most recent request that was not withdrawn. `approvalCurrent` is false
 * when the card has changed since it was approved; if it changed to something riskier than was approved, the
 * approval has lapsed. `exceptions` are the rules it has an approved exception to.
 */
export function approvalOf(useCase: Pick<UseCaseItem, 'useCaseId' | 'cardHash' | 'risk' | 'dataCategories'>, approvals: ApprovalRecord[]): { approval: ApprovalStatus; approvalCurrent?: boolean; exceptions: Set<RuleId> } {
  const mine = approvals.filter((a) => a.useCaseId === useCase.useCaseId && a.state !== 'withdrawn');
  const latest = mine.filter((a) => a.kind === 'use_case').sort((a, b) => b.requestedAt.localeCompare(a.requestedAt))[0];
  const exceptions = new Set(mine.filter((a) => a.kind === 'exception' && a.state === 'approved' && a.ruleId).map((a) => a.ruleId!));
  if (!latest) return { approval: 'none', exceptions };
  if (latest.state === 'approved' && latest.scope && outgrows(useCase, latest.scope)) return { approval: 'lapsed', approvalCurrent: false, exceptions };
  const approval = latest.state as ApprovalStatus;
  return { approval, approvalCurrent: approval === 'approved' ? latest.cardHash === useCase.cardHash : undefined, exceptions };
}

export function summariseWith(items: UseCaseItem[], view: RegisterView): UseCaseSummary[] {
  return items.map((a) => {
    const { approval, approvalCurrent, exceptions } = approvalOf(a, view.approvals);
    const s: UseCaseSummary = {
      useCaseId: a.useCaseId,
      name: a.name,
      type: a.type,
      provider: a.provider,
      product: a.product,
      businessUnitId: a.businessUnitId,
      ownerName: a.ownerName,
      ownerEmail: a.ownerEmail,
      risk: a.risk,
      dataCategories: a.dataCategories,
      state: a.state,
      coverage: coverageOf(a),
      approval,
      approvalCurrent,
      flags: flagsFor(a, approval, view.rules, exceptions),
      reviewDue: reviewDue(a, view.rules, view.now),
      lastReviewedAt: a.lastReviewedAt,
      revision: a.revision,
      cardRevision: a.cardRevision,
      cardHash: a.cardHash,
      createdAt: a.createdAt,
      updatedAt: a.updatedAt,
      pausedReason: a.pausedReason,
    };
    return s;
  });
}

/** Register entries as the API shows them, with approval status, rule flags and review status worked out. */
export async function summarise(ctx: AppContext, items: UseCaseItem[]): Promise<UseCaseSummary[]> {
  return summariseWith(items, await registerView(ctx));
}
export const summariseOne = async (ctx: AppContext, item: UseCaseItem): Promise<UseCaseSummary> => (await summarise(ctx, [item]))[0]!;
