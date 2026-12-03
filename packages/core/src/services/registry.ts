// SPDX-License-Identifier: Apache-2.0
// Agent registry: Agent Cards (versioned Markdown), lifecycle state, bindings, coverage.
import type { AgentCardDocument, AgentDetail, AgentState, AgentSummary, BindingRecord, Coverage, CoverageDimension, Stage } from '@acp/contracts';
import { validateMarkdown } from '@acp/config';
import type { AppContext } from '../ports';
import { AcpError, ConditionFailedError, conflict, invalid, notFound } from '../errors';
import { notExists, queryAll, revisionIs, type Item } from '../store';
import { audit, stripKeys } from './audit';
import { loadActiveConfig, loadRevision, uploadRevision } from './config';
import { parseRoleArn } from '../rbac';
import { validateSnapshot } from '@acp/config';
import { prefixedId } from '../ids';

export interface AgentItem extends Item {
  agentId: string;
  name: string;
  businessUnitId: string;
  businessOwnerUserId?: string;
  technicalOwnerUserId?: string;
  risk: AgentSummary['risk'];
  state: AgentState;
  previousState?: AgentState;
  accessProfile: AgentSummary['accessProfile'];
  activeReleaseId?: string;
  activeVersion?: string;
  modelRefs: string[];
  toolRefs: string[];
  revision: number;
  cardRevision: number;
  cardHash: string;
  createdAt: string;
  updatedAt: string;
  createdBy: string;
  suspendedReason?: string;
  suspendedAt?: string;
}

export interface BindingItem extends Item, BindingRecord {}

export interface IamStateItem extends Item {
  agentId: string;
  stage: Stage;
  roleArn: string;
  roleName: string;
  roleId?: string;
  desiredHash?: string;
  compiledHashes?: { trust: string; inline: string; boundary: string };
  boundaryArn?: string;
  permissionsRevision?: number;
  configRevision?: number;
  observed?: unknown;
  drift: { status: 'in_sync' | 'drifted' | 'unverified' | 'pending_verification'; critical: boolean; findings: Array<{ code: string; severity: string; detail: string }> };
  adopted: boolean;
  simulated: boolean;
  lastObservedAt?: string;
  revision: number;
}

export const agentKey = (agentId: string) => ({ pk: `AGENT#${agentId}`, sk: 'META' });
export const bindingKey = (accountId: string, roleName: string) => ({ pk: `BINDING#${accountId}#${roleName}`, sk: 'META' });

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
    accessProfile: card.accessProfile,
    modelRefs: card.modelRefs,
    toolRefs: card.toolRefs,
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
  try {
    await ctx.store.put('registry', item, notExists);
  } catch (e) {
    if (e instanceof ConditionFailedError) throw conflict(`agent ${card.id} already exists`);
    throw e;
  }
  await audit(ctx, { actor: { type: 'human', id: actor }, action: 'agent.register', target: { type: 'agent', id: card.id }, outcome: 'success', agentId: card.id, afterHash: meta.hash, requestId });
  return item;
}

/** Saves a new draft card revision. Never alters an active production release (releases pin card revisions). */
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
  try {
    await ctx.store.put('registry', next, revisionIs(agent.revision));
  } catch (e) {
    if (e instanceof ConditionFailedError) throw conflict('agent was modified concurrently');
    throw e;
  }
  await audit(ctx, { actor: { type: 'human', id: actor }, action: 'agent.card.update', target: { type: 'agent', id: agentId }, outcome: 'success', agentId, beforeHash: agent.cardHash, afterHash: meta.hash, requestId });
  return next;
}

/** Conditionally transitions agent state with optimistic concurrency and bounded retries. */
export async function mutateAgent(ctx: AppContext, agentId: string, fn: (a: AgentItem) => AgentItem | null): Promise<AgentItem> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const agent = await requireAgent(ctx, agentId);
    const next = fn(structuredClone(agent));
    if (!next) return agent;
    next.revision = agent.revision + 1;
    next.updatedAt = ctx.clock.now().toISOString();
    try {
      await ctx.store.put('registry', next, revisionIs(agent.revision));
      return next;
    } catch (e) {
      if (!(e instanceof ConditionFailedError)) throw e;
    }
  }
  throw new AcpError('conflict', 'agent update contention; retry', { status: 409, retryable: true });
}

export async function listAgentItems(ctx: AppContext): Promise<AgentItem[]> {
  return (await queryAll(ctx.store, 'registry', { index: 'gsi1', pk: 'AGENTS' }, 5000)) as AgentItem[];
}

// ---- bindings ----

export async function getBinding(ctx: AppContext, accountId: string, roleName: string): Promise<BindingItem | undefined> {
  return (await ctx.store.get('registry', `BINDING#${accountId}#${roleName}`, 'META')) as BindingItem | undefined;
}

export async function listBindings(ctx: AppContext, agentId: string): Promise<BindingItem[]> {
  return (await queryAll(ctx.store, 'registry', { index: 'gsi1', pk: `AGENT#${agentId}#BINDINGS` }, 200)) as BindingItem[];
}

export async function activeWorkloadBinding(ctx: AppContext, agentId: string, stage: Stage): Promise<BindingItem | undefined> {
  const lock = await ctx.store.get('registry', `AGENT#${agentId}`, `BINDING#workload#${stage}`);
  if (!lock) return undefined;
  const b = await getBinding(ctx, lock.accountId as string, lock.roleName as string);
  return b && b.status !== 'revoked' ? b : undefined;
}

/**
 * Creates a binding from an exact IAM role to an agent stage. A role can be bound to
 * exactly one agent/stage (role reuse rejected); one active workload role per agent stage.
 */
export async function createBinding(
  ctx: AppContext,
  input: { agentId: string; stage: Stage; kind: 'workload' | 'deployer'; roleArn: string; roleId?: string; status?: BindingRecord['status'] },
  actor: string,
): Promise<BindingItem> {
  const agent = await requireAgent(ctx, input.agentId);
  if (agent.state === 'retired') throw conflict('retired agents cannot be bound');
  const { accountId, roleName, partition } = parseRoleArn(input.roleArn);
  if (partition !== ctx.installation.partition) throw invalid(`role partition ${partition} does not match installation partition`);
  if (input.kind === 'workload' && accountId !== ctx.installation.accountId && !ctx.installation.local) {
    // Cross-account workloads are permitted only via explicit bindings; the API Gateway
    // resource policy must also allow them. Recorded for review.
    ctx.log.warn('cross-account workload binding', { agentId: input.agentId, accountId });
  }
  const existing = await getBinding(ctx, accountId, roleName);
  if (existing && existing.status !== 'revoked') {
    throw conflict(existing.agentId === input.agentId && existing.stage === input.stage ? 'role already bound to this agent stage' : 'role is already bound to another agent or stage; role reuse is not permitted');
  }
  const now = ctx.clock.now().toISOString();
  const binding: BindingItem = {
    ...bindingKey(accountId, roleName),
    gsi1pk: `AGENT#${input.agentId}#BINDINGS`,
    gsi1sk: `${input.stage}#${input.kind}#${roleName}`,
    bindingId: prefixedId('bnd'),
    kind: input.kind,
    agentId: input.agentId,
    stage: input.stage,
    roleArn: input.roleArn,
    roleId: input.roleId,
    accountId,
    roleName,
    status: input.status ?? 'pending_verification',
    createdAt: now,
    releaseId: undefined,
    revision: (existing?.revision as number | undefined ?? 0) + 1,
  };
  const ops: Parameters<typeof ctx.store.transact>[0] = [
    { type: 'put', table: 'registry', item: binding, condition: existing ? revisionIs(existing.revision as number) : notExists },
  ];
  if (input.kind === 'workload') {
    const lockSk = `BINDING#workload#${input.stage}`;
    const lock = await ctx.store.get('registry', `AGENT#${input.agentId}`, lockSk);
    if (lock) {
      const prior = await getBinding(ctx, lock.accountId as string, lock.roleName as string);
      if (prior && prior.status !== 'revoked') throw conflict(`agent already has an active ${input.stage} workload binding; revoke it first`);
    }
    ops.push({
      type: 'put',
      table: 'registry',
      item: { pk: `AGENT#${input.agentId}`, sk: lockSk, accountId, roleName, bindingId: binding.bindingId, revision: ((lock?.revision as number | undefined) ?? 0) + 1 },
      condition: lock ? revisionIs(lock.revision as number) : notExists,
    });
  }
  try {
    await ctx.store.transact(ops);
  } catch (e) {
    if (e instanceof ConditionFailedError) throw conflict('binding changed concurrently');
    throw e;
  }
  await audit(ctx, { actor: { type: 'human', id: actor }, action: 'binding.create', target: { type: 'binding', id: binding.bindingId }, outcome: 'success', agentId: input.agentId, stage: input.stage, details: { roleArn: input.roleArn, kind: input.kind } });
  return binding;
}

export async function updateBinding(ctx: AppContext, b: BindingItem, patch: Partial<BindingItem>): Promise<BindingItem> {
  const next = { ...b, ...patch, revision: (b.revision as number) + 1 } as BindingItem;
  try {
    await ctx.store.put('registry', next, revisionIs(b.revision as number));
  } catch (e) {
    if (e instanceof ConditionFailedError) throw conflict('binding changed concurrently');
    throw e;
  }
  return next;
}

export async function revokeBinding(ctx: AppContext, agentId: string, bindingId: string, actor: string): Promise<BindingItem> {
  const b = (await listBindings(ctx, agentId)).find((x) => x.bindingId === bindingId);
  if (!b) throw notFound('binding');
  const fresh = await getBinding(ctx, b.accountId, b.roleName);
  if (!fresh || fresh.status === 'revoked') return fresh ?? b;
  const next = await updateBinding(ctx, fresh, { status: 'revoked' });
  await audit(ctx, { actor: { type: 'human', id: actor }, action: 'binding.revoke', target: { type: 'binding', id: bindingId }, outcome: 'success', agentId, stage: b.stage });
  return next;
}

// ---- evidence & coverage ----

export type EvidenceKind = 'model' | 'tool' | 'approvals' | 'telemetry';

export async function recordEvidence(ctx: AppContext, agentId: string, stage: Stage, kind: EvidenceKind, detail: string): Promise<void> {
  await ctx.store.put('registry', { pk: `AGENT#${agentId}`, sk: `EVIDENCE#${kind}#${stage}`, kind, stage, at: ctx.clock.now().toISOString(), detail });
}

export async function getIamState(ctx: AppContext, agentId: string, stage: Stage): Promise<IamStateItem | undefined> {
  return (await ctx.store.get('registry', `AGENT#${agentId}`, `IAM#${stage}`)) as IamStateItem | undefined;
}

export async function computeCoverage(ctx: AppContext, agent: AgentItem): Promise<Coverage> {
  const items = await queryAll(ctx.store, 'registry', { pk: `AGENT#${agent.agentId}`, skPrefix: 'EVIDENCE#' }, 50);
  const iam = await queryAll(ctx.store, 'registry', { pk: `AGENT#${agent.agentId}`, skPrefix: 'IAM#' }, 10);
  const latest = (kind: EvidenceKind) =>
    items
      .filter((i) => i.kind === kind)
      .map((i) => ({ at: i.at as string, detail: i.detail as string }))
      .sort((a, b) => b.at.localeCompare(a.at))[0];
  const iamVerified = iam.length > 0 && iam.every((i) => (i.drift as IamStateItem['drift']).status === 'in_sync' && !(i.simulated as boolean));
  const iamSimulatedInSync = iam.length > 0 && iam.every((i) => (i.drift as IamStateItem['drift']).status === 'in_sync');
  const managedCapable = agent.accessProfile !== 'registered' && iamVerified;
  // Model calls are made by the agent itself, so "managed" also needs Bedrock invocation logs to be verified:
  // they are how ACP detects calls made without a permit.
  const logging = (await ctx.store.get('registry', 'INSTALLATION', 'BEDROCK_LOGGING')) as { verified?: boolean; simulated?: boolean } | undefined;
  const loggingVerified = Boolean(logging?.verified && !logging.simulated);
  const dim = (kind: EvidenceKind): CoverageDimension => {
    const e = latest(kind);
    if (!e) return { level: 'unverified' };
    if (kind === 'telemetry') return { level: 'integrated', lastVerifiedAt: e.at, evidence: e.detail };
    const capable = managedCapable && (kind !== 'model' || loggingVerified);
    const extra = kind === 'model' && capable ? '; IAM and Bedrock invocation logging verified' : capable ? '; IAM verified' : '';
    return { level: capable ? 'managed' : 'integrated', lastVerifiedAt: e.at, evidence: `${e.detail}${extra}` };
  };
  const model = dim('model');
  const tool = dim('tool');
  const approvals = dim('approvals');
  const telemetry = dim('telemetry');
  const gateway = model.level !== 'unverified' || tool.level !== 'unverified';
  const overall = gateway && managedCapable && (model.level !== 'integrated' || loggingVerified) ? 'managed' : gateway ? 'integrated' : telemetry.level !== 'unverified' ? 'observed' : 'unverified';
  const limitations: string[] = [];
  if (agent.accessProfile === 'registered') limitations.push('Registered profile: metadata and telemetry only; no hard control is claimed.');
  if (agent.accessProfile === 'iam-managed') limitations.push('IAM-managed profile: network egress to non-AWS endpoints is not prevented.');
  if (agent.accessProfile === 'restricted-network') limitations.push('Restricted-network claims require tested egress evidence, which V1 does not collect automatically.');
  if (!iamVerified && iamSimulatedInSync) limitations.push('IAM verification ran against a simulated controller (local/demo); not evidence of AWS enforcement.');
  if (!iamVerified && agent.accessProfile !== 'registered') limitations.push('IAM enforcement not verified: the model allowlist and direct-access denial cannot be claimed.');
  if (!loggingVerified) limitations.push('Bedrock invocation logging not verified: model calls made without a permit cannot be detected.');
  limitations.push('Version enforcement relies on an exclusive active production binding; self-reported versions are not attestation.');
  const iamStatus = agent.accessProfile === 'registered' ? 'not_managed' : iamVerified ? 'verified' : iamSimulatedInSync ? 'simulated' : 'unverified';
  return { overall, iam: iamStatus, model, tool, approvals, telemetry, networkNonBypass: 'not_claimed', limitations };
}

export async function toSummary(ctx: AppContext, a: AgentItem): Promise<AgentSummary> {
  const s = stripKeys(a) as unknown as AgentSummary & Record<string, unknown>;
  delete s.createdBy;
  delete s.previousState;
  delete s.suspendedAt;
  return { ...s, coverage: await computeCoverage(ctx, a) } as AgentSummary;
}

export async function toDetail(ctx: AppContext, a: AgentItem): Promise<AgentDetail> {
  const { card, markdown } = await loadCard(ctx, a.agentId, a.cardRevision, a.cardHash);
  const bindings = (await listBindings(ctx, a.agentId)).map((b) => stripKeys(b) as unknown as BindingRecord);
  const runs = await ctx.store.query('runs', { index: 'gsi1', pk: `AGENT#${a.agentId}#production`, descending: true, limit: 1 });
  const sruns = await ctx.store.query('runs', { index: 'gsi1', pk: `AGENT#${a.agentId}#sandbox`, descending: true, limit: 1 });
  const last = [runs.items[0]?.startedAt, sruns.items[0]?.startedAt].filter(Boolean).sort().pop() as string | undefined;
  return { ...(await toSummary(ctx, a)), purpose: card.purpose, card, cardMarkdown: markdown, bindings, lastRunAt: last };
}
