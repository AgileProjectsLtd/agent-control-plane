// SPDX-License-Identifier: Apache-2.0
// Agent registry: Agent Cards (versioned Markdown), lifecycle state and coverage label.
import type { AgentCardDocument, AgentDetail, AgentState, AgentSummary, CoverageLevel } from '@acp/contracts';
import { validateMarkdown } from '@acp/config';
import type { AppContext } from '../ports';
import { conflict, contention, invalid, notFound } from '../errors';
import { mutateRevisioned, notExists, orConflict, queryAll, revisionIs, type Item } from '../store';
import { audit, stripKeys } from './audit';
import { loadActiveConfig, loadRevision, uploadRevision } from './config';
import { validateSnapshot } from '@acp/config';

export interface AgentItem extends Item {
  agentId: string;
  name: string;
  businessUnitId: string;
  businessOwnerUserId?: string;
  technicalOwnerUserId?: string;
  risk: AgentSummary['risk'];
  state: AgentState;
  previousState?: AgentState;
  modelRefs: string[];
  revision: number;
  cardRevision: number;
  cardHash: string;
  createdAt: string;
  updatedAt: string;
  createdBy: string;
  suspendedReason?: string;
  suspendedAt?: string;
}

export const agentKey = (agentId: string) => ({ pk: `AGENT#${agentId}`, sk: 'META' });

export async function getAgentItem(ctx: AppContext, agentId: string): Promise<AgentItem | undefined> {
  return (await ctx.store.get('registry', `AGENT#${agentId}`, 'META')) as AgentItem | undefined;
}
export async function requireAgent(ctx: AppContext, agentId: string): Promise<AgentItem> {
  const a = await getAgentItem(ctx, agentId);
  if (!a) throw notFound('agent');
  return a;
}

export async function loadCard(ctx: AppContext, agentId: string, revision: number, hash?: string): Promise<{ card: AgentCardDocument; markdown: string }> {
  const { doc, markdown } = await loadRevision(ctx, `agent-card.${agentId}`, revision, hash);
  return { card: doc.data as unknown as AgentCardDocument, markdown };
}

async function validateCardAgainstConfig(ctx: AppContext, card: AgentCardDocument): Promise<void> {
  const active = await loadActiveConfig(ctx);
  const issues = validateSnapshot(active.documents, [card]).filter((i) => i.path.startsWith(`agent-card.${card.id}`));
  if (issues.some((i) => i.severity === 'error')) throw invalid('Agent Card references are invalid', { issues });
}

async function validateOwners(ctx: AppContext, card: AgentCardDocument): Promise<void> {
  if (!ctx.directory) return;
  for (const [field, userId] of [['businessOwnerUserId', card.businessOwnerUserId], ['technicalOwnerUserId', card.technicalOwnerUserId]] as const) {
    if (!userId) continue;
    const u = await ctx.directory.getUser(userId);
    if (!u || !u.enabled) throw invalid(`${field} does not resolve to an active user`, { issues: [{ path: `/${field}`, message: 'unknown or disabled user', severity: 'error' }] });
  }
}

function cardFields(card: AgentCardDocument) {
  return {
    name: card.name,
    businessUnitId: card.businessUnitId,
    businessOwnerUserId: card.businessOwnerUserId,
    technicalOwnerUserId: card.technicalOwnerUserId,
    risk: card.risk,
    modelRefs: card.modelRefs,
  };
}

function parseCard(markdown: string): AgentCardDocument {
  const r = validateMarkdown(markdown);
  if (!r.valid || !r.document) throw invalid('Agent Card failed validation', { issues: r.issues });
  if (r.document.kind !== 'AgentCard') throw invalid('document is not an AgentCard');
  return r.document.data as unknown as AgentCardDocument;
}

export async function registerAgent(ctx: AppContext, markdown: string, actor: string, requestId?: string): Promise<AgentItem> {
  const card = parseCard(markdown);
  if (await getAgentItem(ctx, card.id)) throw conflict(`agent ${card.id} already exists`);
  await validateCardAgainstConfig(ctx, card);
  await validateOwners(ctx, card);
  const { meta } = await uploadRevision(ctx, markdown, actor, { expectedDocId: `agent-card.${card.id}`, allowAgentCard: true });
  const now = ctx.clock.now().toISOString();
  const item: AgentItem = {
    ...agentKey(card.id),
    gsi1pk: 'AGENTS',
    gsi1sk: `${card.businessUnitId}#${card.id}`,
    agentId: card.id,
    ...cardFields(card),
    state: 'draft',
    revision: 1,
    cardRevision: meta.revision,
    cardHash: meta.hash,
    createdAt: now,
    updatedAt: now,
    createdBy: actor,
  };
  await orConflict(ctx.store.put('registry', item, notExists), () => conflict(`agent ${card.id} already exists`));
  await audit(ctx, { actor: { type: 'human', id: actor }, action: 'agent.register', target: { type: 'agent', id: card.id }, outcome: 'success', agentId: card.id, afterHash: meta.hash, requestId });
  return item;
}

/** Saves a new card revision. */
export async function updateAgentCard(ctx: AppContext, agentId: string, markdown: string, expectedRevision: number, actor: string, requestId?: string): Promise<AgentItem> {
  const agent = await requireAgent(ctx, agentId);
  if (agent.state === 'retired') throw conflict('retired agents cannot be edited');
  if (agent.revision !== expectedRevision) throw conflict(`agent revision is ${agent.revision}, expected ${expectedRevision}`, { currentRevision: agent.revision });
  const card = parseCard(markdown);
  if (card.id !== agentId) throw invalid('Agent Card id cannot change');
  await validateCardAgainstConfig(ctx, card);
  await validateOwners(ctx, card);
  const { meta } = await uploadRevision(ctx, markdown, actor, { expectedDocId: `agent-card.${agentId}`, allowAgentCard: true });
  const next: AgentItem = {
    ...agent,
    ...cardFields(card),
    gsi1sk: `${card.businessUnitId}#${agentId}`,
    cardRevision: meta.revision,
    cardHash: meta.hash,
    revision: agent.revision + 1,
    updatedAt: ctx.clock.now().toISOString(),
  };
  await orConflict(ctx.store.put('registry', next, revisionIs(agent.revision)), () => conflict('agent was modified concurrently'));
  await audit(ctx, { actor: { type: 'human', id: actor }, action: 'agent.card.update', target: { type: 'agent', id: agentId }, outcome: 'success', agentId, beforeHash: agent.cardHash, afterHash: meta.hash, requestId });
  return next;
}

/** Conditionally transitions agent state with optimistic concurrency and bounded retries. */
export async function mutateAgent(ctx: AppContext, agentId: string, fn: (a: AgentItem) => AgentItem | null): Promise<AgentItem> {
  return mutateRevisioned(ctx.store, 'registry', {
    load: () => requireAgent(ctx, agentId),
    apply: fn,
    attempts: 5,
    exhausted: () => contention('agent update contention; retry'),
    stamp: (next) => (next.updatedAt = ctx.clock.now().toISOString()),
  });
}

export async function listAgentItems(ctx: AppContext): Promise<AgentItem[]> {
  return (await queryAll(ctx.store, 'registry', { index: 'gsi1', pk: 'AGENTS' }, 5000)) as AgentItem[];
}

// ---- coverage ----

/**
 * How far the control plane reaches into this entry. Nothing here reads from or acts on a provider yet, so every
 * entry is `declared`: recorded by its owner and not checked. Higher levels arrive with provider connections.
 */
export function coverageOf(_agent: AgentItem): CoverageLevel {
  return 'declared';
}

export function toSummary(a: AgentItem): AgentSummary {
  const s = stripKeys(a) as unknown as AgentSummary & Record<string, unknown>;
  delete s.createdBy;
  delete s.previousState;
  delete s.suspendedAt;
  return { ...s, coverage: coverageOf(a) } as AgentSummary;
}

export async function toDetail(ctx: AppContext, a: AgentItem): Promise<AgentDetail> {
  const { card, markdown } = await loadCard(ctx, a.agentId, a.cardRevision, a.cardHash);
  const last = await ctx.store.get('registry', `AGENT#${a.agentId}`, 'ACTIVITY');
  return { ...toSummary(a), purpose: card.purpose, card, cardMarkdown: markdown, lastActivityDay: last?.lastDay as string | undefined };
}
