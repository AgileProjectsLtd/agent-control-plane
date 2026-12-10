// SPDX-License-Identifier: Apache-2.0
// The list of use cases: one card per AI use case (kept as versioned Markdown), its lifecycle state and what the
// workspace's rules have to say about it.
import { LIMITS, type AgentSwitchProblem, type AgentSwitchState, type ApprovalRecord, type AwsAgentKind, type AwsAgentLink, type AwsCostEstimate, type ApprovalStatus, type CoverageLevel, type RuleId, type UseCaseCardDocument, type UseCaseImportResult, type UseCaseImportRowResult, type UseCaseState, type UseCaseSummary, type ValidationIssue } from '@acp/contracts';
import { toMarkdown, validateMarkdown } from '@acp/config';
import type { AgentConnector, AgentRestore, AppContext } from '../ports';
import { AcpError, conflict, contention, invalid, namedId, notFound } from '../errors';
import { mutateRevisioned, notExists, orConflict, queryAll, revisionIs, type Item } from '../store';
import { audit, byHuman, stripKeys } from './audit';
import { loadActiveConfig, loadRevision, uploadRevision } from './config';
import { enabledRules, flagsFor, outgrows, reviewDue, type EnabledRules } from './rules';

/** The link from an entry to an agent found in the installation's AWS account, as stored with the entry. */
export interface StoredAwsLink {
  agentKey: string;
  kind: AwsAgentKind;
  region: string;
  resourceId: string;
  arn: string;
  name: string;
  linkedAt: string;
  linkedBy: string;
  /** Set while ACP's decision and what AWS reports differ. */
  problem?: { code: AgentSwitchProblem; message: string; at: string };
  /** What the last switch-off changed, so that switching on puts back only that. */
  restore?: AgentRestore;
  /** True from the moment ACP switched the agent off (even partly) until it switched it back on. */
  offByRegister?: boolean;
}

/** What the latest look at AWS found for one agent. Kept apart from the entry, so a daily check does not touch it. */
export interface AgentObservation {
  present: boolean;
  canSwitch: boolean;
  reported?: AgentSwitchState;
  checkedAt?: string;
  /** The cost estimates the latest looks at AWS read, a month each. */
  cost?: AwsCostEstimate[];
}

export interface UseCaseItem extends Item {
  useCaseId: string;
  name: string;
  type: UseCaseSummary['type'];
  provider: string;
  product?: string;
  businessUnitId: string;
  ownerName?: string;
  ownerEmail?: string;
  /** Kept beside the card so that a list can show it without opening every card. */
  purpose?: string;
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
  /** Where it stood when paused before going live; absent when it was live. */
  pausedFrom?: 'idea' | 'assessed' | 'approved';
  awsAgent?: StoredAwsLink;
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

/** The console has pages at /use-cases/new and /use-cases/import, so those two words are never the id of a use case. */
const RESERVED_IDS: ReadonlySet<string> = new Set(['new', 'import']);

/** An id from a name: "Copilot for visit notes" becomes `copilot-for-visit-notes`. */
export function slugFor(name: string): string {
  // Accents are dropped ("Résumé" → "resume"), not turned into separators.
  const slug = name.toLowerCase().normalize('NFKD').replace(/\p{M}+/gu, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48).replace(/-+$/, '');
  return /^[a-z]/.test(slug) && !RESERVED_IDS.has(slug) ? slug : `use-case${slug ? `-${slug}` : ''}`;
}

/** The id a caller asked for, if they asked for one. */
const chosenId = (input: Record<string, unknown>): string | undefined => (typeof input.id === 'string' && input.id.trim() ? input.id.trim() : undefined);

/** The id made from a name, with a number when it is taken: `rostering-assistant-2`. */
function freeId(name: unknown, taken: ReadonlySet<string>): string {
  const base = slugFor(typeof name === 'string' ? name : '');
  let id = base;
  for (let n = 2; taken.has(id); n++) id = `${base}-${n}`;
  return id;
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
  purpose: card.purpose,
  risk: card.risk,
  dataCategories: card.dataCategories,
});

/** A use case that has passed its checks and is ready to be written. */
interface Draft {
  id: string;
  markdown: string;
  state: 'idea' | 'live';
}

/** Writes a checked draft: the card as a revision, the entry and one audit event. */
async function writeDraft(ctx: AppContext, draft: Draft, actor: string, requestId: string | undefined, imported: boolean): Promise<UseCaseItem> {
  const { id } = draft;
  const { meta, doc } = await uploadRevision(ctx, draft.markdown, actor, { expectedDocId: `use-case-card.${id}` });
  const card = doc.data as unknown as UseCaseCardDocument;
  const now = ctx.clock.now().toISOString();
  const item: UseCaseItem = {
    ...useCaseKey(id),
    gsi1pk: 'USECASES',
    gsi1sk: id,
    useCaseId: id,
    ...cardFields(card),
    state: draft.state,
    revision: 1,
    cardRevision: meta.revision,
    cardHash: meta.hash,
    createdAt: now,
    updatedAt: now,
    createdBy: actor,
    lastReviewedAt: now,
  };
  await orConflict(ctx.store.put('registry', item, notExists), () => conflict(`a use case with the id ${id} already exists`));
  await audit(ctx, {
    actor: byHuman(actor),
    action: 'useCase.register',
    target: { type: 'use_case', id },
    outcome: 'success',
    useCaseId: id,
    afterHash: meta.hash,
    requestId,
    // An entry that arrived in a list says so, in the words the history shows.
    reason: imported ? 'imported from a spreadsheet' : undefined,
    details: imported ? { state: item.state, imported: true } : { state: item.state },
  });
  return item;
}

/**
 * Registers a use case from the fields of a form. It starts as an idea, or as live when `alreadyInUse` says the
 * organisation is using it today (it then shows as not yet approved). The id comes from the name unless one is given.
 */
export async function registerUseCase(ctx: AppContext, body: Record<string, unknown>, actor: string, requestId?: string): Promise<UseCaseItem> {
  const { card: input, notes } = cardInput(body);
  if (body.alreadyInUse !== undefined && typeof body.alreadyInUse !== 'boolean') throw invalid('alreadyInUse must be true or false');
  const existing = await listUseCaseItems(ctx);
  if (existing.length >= LIMITS.useCasesPerWorkspace) throw conflict(`a workspace holds at most ${LIMITS.useCasesPerWorkspace} use cases`);
  const taken = new Set(existing.map((u) => u.useCaseId));
  let id = chosenId(input);
  if (id) {
    if (RESERVED_IDS.has(id)) throw invalid(`${id} cannot be the id of a use case`);
    if (taken.has(id)) throw conflict(`a use case with the id ${id} already exists`);
  } else {
    id = freeId(input.name, taken);
  }
  await requireBusinessUnit(ctx, input.businessUnitId);
  return writeDraft(ctx, { id, markdown: toMarkdown(cardFrontMatter(input, id), notes), state: body.alreadyInUse ? 'live' : 'idea' }, actor, requestId, false);
}

// ---- importing a list ----

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const problem = (path: string, message: string): ValidationIssue => ({ path, message, severity: 'error' });
/** Names are compared as a person would read them: case and spacing do not make two names different. */
const nameKey = (name: unknown): string => (typeof name === 'string' ? name.trim().replace(/\s+/g, ' ').toLowerCase() : '');
const IMPORT_WRITERS = 8;

/**
 * Registers a list of use cases, as loaded from a spreadsheet. Every row is checked first, the way a single
 * registration is, and also against the other rows and the list: an id or a name that is already there is
 * refused, so loading the same file twice adds nothing. With `check`, or when any row needs fixing, nothing is
 * written. Otherwise each row is written with its own audit event. If a write fails, the rows not yet started are
 * left alone and every row says what became of it.
 */
export async function importUseCases(ctx: AppContext, body: Record<string, unknown>, actor: string, requestId?: string): Promise<UseCaseImportResult> {
  const rows = body.useCases;
  if (!Array.isArray(rows) || rows.length === 0) throw invalid('useCases must list at least one use case');
  if (rows.length > LIMITS.importRows) throw invalid(`one import takes at most ${LIMITS.importRows} use cases; this one has ${rows.length}`);
  if (body.check !== undefined && typeof body.check !== 'boolean') throw invalid('check must be true or false');
  const [existing, { organisation }] = await Promise.all([listUseCaseItems(ctx), loadActiveConfig(ctx)]);
  if (existing.length + rows.length > LIMITS.useCasesPerWorkspace) {
    throw conflict(`a workspace holds at most ${LIMITS.useCasesPerWorkspace} use cases; the list has ${existing.length} and this import would add ${rows.length}`);
  }
  const units = new Set(organisation.businessUnits.map((b) => b.id));
  const taken = new Set(existing.map((u) => u.useCaseId));
  const namesInRegister = new Set(existing.filter((u) => u.state !== 'retired').map((u) => nameKey(u.name)));
  const idsInFile = new Map<string, number>();
  const namesInFile = new Map<string, number>();

  const results: UseCaseImportRowResult[] = [];
  const drafts: Array<{ draft: Draft; result: UseCaseImportRowResult }> = [];
  rows.forEach((raw: unknown, i) => {
    const row = i + 1;
    if (!isRecord(raw) || !isRecord(raw.card)) {
      results.push({ row, outcome: 'needs_fixing', issues: [problem('/card', 'card is required')] });
      return;
    }
    const input = raw.card;
    const issues: ValidationIssue[] = [];
    if (raw.notes !== undefined && typeof raw.notes !== 'string') issues.push(problem('/notes', 'must be text'));
    if (raw.alreadyInUse !== undefined && typeof raw.alreadyInUse !== 'boolean') issues.push(problem('/alreadyInUse', 'must be true or false'));

    let id = chosenId(input);
    if (id) {
      if (RESERVED_IDS.has(id)) issues.push(problem('/id', `${id} cannot be the id of a use case`));
      else if (idsInFile.has(id)) issues.push(problem('/id', `row ${idsInFile.get(id)} has the same id`));
      else if (taken.has(id)) issues.push(problem('/id', `a use case with the id ${id} already exists`));
    } else {
      id = freeId(input.name, taken);
    }
    const name = nameKey(input.name);
    if (name && namesInFile.has(name)) issues.push(problem('/name', `row ${namesInFile.get(name)} has the same name`));
    else if (name && namesInRegister.has(name)) issues.push(problem('/name', 'a use case with this name is already in the list'));

    let markdown = '';
    try {
      markdown = toMarkdown(cardFrontMatter(input, id), typeof raw.notes === 'string' ? raw.notes : '');
      const checked = validateMarkdown(markdown);
      issues.push(...checked.issues);
      if (checked.document && checked.document.docId !== `use-case-card.${id}`) issues.push(problem('/id', 'is not a valid id'));
    } catch {
      issues.push(problem('/', 'this row could not be read'));
    }
    if (!units.has(input.businessUnitId as string) && !issues.some((x) => x.path === '/businessUnitId')) {
      issues.push(problem('/businessUnitId', `unknown business unit${namedId(input.businessUnitId)}`));
    }

    const result: UseCaseImportRowResult = { row, name: typeof input.name === 'string' ? input.name.trim().slice(0, 200) : undefined, useCaseId: id, outcome: 'ready', issues };
    results.push(result);
    if (issues.some((x) => x.severity === 'error')) {
      result.outcome = 'needs_fixing';
      return;
    }
    // Only a row that will be written takes its id and name; a row that needs fixing does not get in the way of the next.
    taken.add(id);
    idsInFile.set(id, row);
    if (name) namesInFile.set(name, row);
    drafts.push({ draft: { id, markdown, state: raw.alreadyInUse === true ? 'live' : 'idea' }, result });
  });

  const ready = drafts.length === rows.length;
  if (body.check === true) return { check: true, total: rows.length, imported: 0, complete: ready, rows: results };
  if (!ready) {
    const count = rows.length - drafts.length;
    throw invalid(`${count} ${count === 1 ? 'row needs' : 'rows need'} fixing; nothing was imported`, { check: true, total: rows.length, imported: 0, complete: false, rows: results } satisfies UseCaseImportResult);
  }

  // A few rows are written at a time. After a failure no further row is started, and each row keeps its own outcome.
  for (const d of drafts) d.result.outcome = 'not_attempted';
  const queue = [...drafts];
  let stopped = false;
  const writer = async (): Promise<void> => {
    for (let next = queue.shift(); next && !stopped; next = queue.shift()) {
      try {
        await writeDraft(ctx, next.draft, actor, requestId, true);
        next.result.outcome = 'imported';
      } catch (e) {
        stopped = true;
        next.result.outcome = 'failed';
        const told = e instanceof AcpError && e.status < 500;
        next.result.issues = [problem('/', told ? e.message : 'could not be saved; try again')];
        if (!told) ctx.log.error('import row failed', { requestId, error: e instanceof Error ? e.name : 'unknown' });
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(IMPORT_WRITERS, drafts.length) }, writer));
  const imported = results.filter((r) => r.outcome === 'imported').length;
  return { check: false, total: rows.length, imported, complete: imported === rows.length, rows: results };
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

/** What an entry's state asks of a linked agent: off when paused or retired, otherwise nothing (on). */
export const wantedOf = (useCase: Pick<UseCaseItem, 'state'>): 'on' | 'off' => (useCase.state === 'paused' || useCase.state === 'retired' ? 'off' : 'on');

/** What ACP can see of the connection to AWS when it describes its entries. */
export interface AgentsInView {
  connector: Pick<AgentConnector, 'mode' | 'simulated'>;
  observations: ReadonlyMap<string, AgentObservation>;
}

/** The link as the API shows it, or undefined when the entry has none or the installation has no connection. */
export function awsLinkOf(useCase: UseCaseItem, agents: AgentsInView | undefined): AwsAgentLink | undefined {
  const link = useCase.awsAgent;
  if (!link || !agents) return undefined;
  const seen = agents.observations.get(link.agentKey);
  return {
    agentKey: link.agentKey,
    kind: link.kind,
    region: link.region,
    resourceId: link.resourceId,
    arn: link.arn,
    name: link.name,
    linkedAt: link.linkedAt,
    linkedBy: link.linkedBy,
    canSwitch: agents.connector.mode === 'full' && seen?.canSwitch === true,
    wanted: wantedOf(useCase),
    reported: seen?.reported ?? 'unknown',
    checkedAt: seen?.checkedAt,
    problem: link.problem,
    simulated: agents.connector.simulated,
    ...(seen?.cost && seen.cost.length > 0 ? { cost: { months: seen.cost, simulated: agents.connector.simulated } } : {}),
  };
}

/**
 * How far the control plane reaches into this entry. `declared` unless it is linked to an agent that the
 * installation's connection to AWS found: then `connected` (its state and usage are read), or `enforced` when the
 * installation also holds permission to switch that agent. Nothing a person typed raises it.
 */
export function coverageOf(useCase: UseCaseItem, agents?: AgentsInView): CoverageLevel {
  const link = awsLinkOf(useCase, agents);
  if (!link) return 'declared';
  return link.canSwitch ? 'enforced' : 'connected';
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

/** What ACP needs to know to describe its entries: the rules in force, the approvals and the time. */
export interface RegisterView {
  rules: EnabledRules;
  approvals: ApprovalRecord[];
  now: Date;
  /** Present when the installation has a connection to AWS. */
  agents?: AgentsInView;
}

/** Where found agents are kept: one item per agent, inside the workspace. */
export const AWS_AGENTS_PK = 'AWSAGENTS';
export const awsAgentSk = (agentKey: string) => `AGENT#${agentKey}`;

/** The connection and what its latest look at AWS found, or undefined when the installation has no connection. */
export async function agentsInView(ctx: AppContext): Promise<AgentsInView | undefined> {
  if (!ctx.agents) return undefined;
  const items = await queryAll(ctx.store, 'registry', { pk: AWS_AGENTS_PK, skPrefix: 'AGENT#' }, 5000);
  const observations = new Map<string, AgentObservation>();
  for (const i of items) observations.set(i.agentKey as string, { present: i.present !== false, canSwitch: i.canSwitch === true, reported: i.reported as AgentSwitchState | undefined, checkedAt: i.checkedAt as string | undefined, cost: (i.cost as { months?: AwsCostEstimate[] } | undefined)?.months });
  return { connector: { mode: ctx.agents.mode, simulated: ctx.agents.simulated }, observations };
}

export async function registerView(ctx: AppContext): Promise<RegisterView> {
  const [config, approvals, agents] = await Promise.all([loadActiveConfig(ctx), listApprovalRecords(ctx), agentsInView(ctx)]);
  return { rules: enabledRules(config.rules), approvals, now: ctx.clock.now(), agents };
}

/**
 * Where a use case stands on approval: its most recent request that was not withdrawn. `approvalCurrent` is false
 * when the card has changed since it was approved; if it changed to something riskier than was approved, the
 * approval has lapsed. `exceptions` are the rules it has an approved exception to.
 */
export function approvalOf(
  useCase: Pick<UseCaseItem, 'useCaseId' | 'cardHash' | 'risk' | 'dataCategories'>,
  approvals: ApprovalRecord[],
): { approval: ApprovalStatus; approvalCurrent?: boolean; exceptions: Set<RuleId>; signoffs?: UseCaseSummary['signoffs'] } {
  const mine = approvals.filter((a) => a.useCaseId === useCase.useCaseId && a.state !== 'withdrawn');
  const latest = mine.filter((a) => a.kind === 'use_case').sort((a, b) => b.requestedAt.localeCompare(a.requestedAt))[0];
  const exceptions = new Set(mine.filter((a) => a.kind === 'exception' && a.state === 'approved' && a.ruleId).map((a) => a.ruleId!));
  if (!latest) return { approval: 'none', exceptions };
  const signoffs = latest.signoffs.map((x) => ({ role: x.role, ...(x.decision ? { decision: x.decision } : {}) }));
  if (latest.state === 'approved' && latest.scope && outgrows(useCase, latest.scope)) return { approval: 'lapsed', approvalCurrent: false, exceptions, signoffs };
  const approval = latest.state as ApprovalStatus;
  return { approval, approvalCurrent: approval === 'approved' ? latest.cardHash === useCase.cardHash : undefined, exceptions, signoffs };
}

export function summariseWith(items: UseCaseItem[], view: RegisterView): UseCaseSummary[] {
  return items.map((a) => {
    const { approval, approvalCurrent, exceptions, signoffs } = approvalOf(a, view.approvals);
    const s: UseCaseSummary = {
      useCaseId: a.useCaseId,
      name: a.name,
      type: a.type,
      provider: a.provider,
      product: a.product,
      businessUnitId: a.businessUnitId,
      ownerName: a.ownerName,
      ownerEmail: a.ownerEmail,
      purpose: a.purpose,
      risk: a.risk,
      dataCategories: a.dataCategories,
      state: a.state,
      coverage: coverageOf(a, view.agents),
      awsAgent: awsLinkOf(a, view.agents),
      approval,
      approvalCurrent,
      signoffs,
      flags: flagsFor(a, approval, view.rules, exceptions),
      reviewDue: reviewDue(a, view.rules, view.now),
      lastReviewedAt: a.lastReviewedAt,
      revision: a.revision,
      cardRevision: a.cardRevision,
      cardHash: a.cardHash,
      createdAt: a.createdAt,
      updatedAt: a.updatedAt,
      pausedReason: a.pausedReason,
      pausedFrom: a.pausedFrom,
    };
    return s;
  });
}

/** Entries as the API shows them, with approval status, rule flags and review status worked out. */
export async function summarise(ctx: AppContext, items: UseCaseItem[]): Promise<UseCaseSummary[]> {
  return summariseWith(items, await registerView(ctx));
}
export const summariseOne = async (ctx: AppContext, item: UseCaseItem): Promise<UseCaseSummary> => (await summarise(ctx, [item]))[0]!;
