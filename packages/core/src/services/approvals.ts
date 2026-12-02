// SPDX-License-Identifier: Apache-2.0
// Human-in-the-loop approvals bound to an exact normalised action payload. Single use,
// expiring, conditional transitions; dispatch rechecks current authority before executing.
import type { ApprovalRecord, ApprovalState, BuiltinRole } from '@acp/contracts';
import { hashCanonical } from '@acp/config';
import { evaluate, selectLayers, type Decision } from '@acp/policy';
import type { AppContext } from '../ports';
import { can, hasRole, type HumanPrincipal } from '../rbac';
import { AcpError, ConditionFailedError, invalid, notFound } from '../errors';
import { epochSeconds, prefixedId } from '../ids';
import { notExists, queryAll, revisionIs, type Item } from '../store';
import { audit, stripKeys } from './audit';
import { loadActiveConfig } from './config';
import { getAgentItem, getBinding, loadCard } from './registry';
import { getVersion, SANDBOX_ELIGIBLE } from './workload';
import type { ToolEntry } from './tools';
import type { ActionItem } from './gateway';

export interface ApprovalItem extends Item, ApprovalRecord {
  revision: number;
  ownerUserIds: string[];
  allowAgentOwnerApproval: boolean;
  requester: string;
  payloadRetentionDays: number;
  roleAccountId?: string;
  roleName?: string;
}

const approvalKey = (id: string) => ({ pk: `APPROVAL#${id}`, sk: 'META' });

export async function getApprovalItem(ctx: AppContext, id: string): Promise<ApprovalItem | undefined> {
  if (!/^apr_[0-9a-z]{26}$/.test(id)) return undefined;
  return (await ctx.store.get('approvals', `APPROVAL#${id}`, 'META')) as ApprovalItem | undefined;
}

export async function createApproval(
  ctx: AppContext,
  input: {
    action: ActionItem;
    tool: ToolEntry;
    input: Record<string, unknown>;
    decision: Decision;
    agentName: string;
    ownerUserIds: string[];
    requester: string;
    payloadRetentionDays: number;
  },
): Promise<ApprovalItem> {
  const now = ctx.clock.now();
  const approvalId = prefixedId('apr', now.getTime());
  const ttlSeconds = input.tool.approval?.ttlSeconds ?? 86400;
  const expiresAt = new Date(now.getTime() + ttlSeconds * 1000).toISOString();
  const approverRole: BuiltinRole = input.decision.approverRole ?? input.tool.approval?.approverRole ?? 'approver';
  const payload = structuredClone(input.input);
  const item: ApprovalItem = {
    ...approvalKey(approvalId),
    gsi1pk: 'PENDING',
    gsi1sk: expiresAt,
    gsi2pk: `AGENT#${input.action.agentId}`,
    gsi2sk: now.toISOString(),
    approvalId,
    state: 'pending',
    agentId: input.action.agentId,
    agentName: input.agentName,
    stage: input.action.stage as ApprovalRecord['stage'],
    runId: input.action.runId,
    actionId: input.action.actionId,
    releaseId: input.action.releaseId,
    toolId: input.tool.id,
    adapter: input.tool.adapter,
    adapterVersion: input.tool.adapterVersion,
    capability: input.tool.capability,
    payload,
    payloadHash: hashCanonical({ toolId: input.tool.id, adapterVersion: input.tool.adapterVersion, input: payload }),
    policyRevision: input.action.policyRevision,
    matchedRuleIds: input.decision.matchedRuleIds,
    requiredApproverRole: approverRole,
    businessUnitId: input.action.businessUnitId,
    createdAt: now.toISOString(),
    expiresAt,
    revision: 1,
    ownerUserIds: input.ownerUserIds,
    allowAgentOwnerApproval: input.tool.approval?.allowAgentOwnerApproval === true,
    requester: input.requester,
    payloadRetentionDays: input.payloadRetentionDays,
  };
  const action: ActionItem = { ...input.action, approvalId };
  await ctx.store.transact([
    { type: 'put', table: 'runs', item: action, condition: notExists },
    { type: 'put', table: 'approvals', item, condition: notExists },
  ]);
  await audit(ctx, {
    actor: { type: 'workload', id: input.requester },
    action: 'approval.request',
    target: { type: 'approval', id: approvalId },
    outcome: 'success',
    agentId: item.agentId,
    stage: item.stage,
    policyRevision: item.policyRevision,
    details: { toolId: item.toolId, payloadHash: item.payloadHash, approverRole },
  });
  return item;
}

export function toApprovalRecord(a: ApprovalItem, includePayload: boolean): ApprovalRecord {
  const s = stripKeys(a) as Record<string, unknown>;
  for (const k of ['revision', 'ownerUserIds', 'allowAgentOwnerApproval', 'requester', 'payloadRetentionDays', 'roleAccountId', 'roleName']) delete s[k];
  if (!includePayload) delete s.payload;
  return s as unknown as ApprovalRecord;
}

/** Whether a human may see/decide this approval (role + business unit scope). */
export function canDecide(p: HumanPrincipal, a: ApprovalItem): boolean {
  return can(p, 'approvals.decide', { businessUnitId: a.businessUnitId }) && hasRole(p, a.requiredApproverRole, { businessUnitId: a.businessUnitId });
}
export function canView(p: HumanPrincipal, a: ApprovalItem): boolean {
  return canDecide(p, a) || can(p, 'approvals.read', { businessUnitId: a.businessUnitId }) && (hasRole(p, 'compliance') || hasRole(p, a.requiredApproverRole));
}

export async function listApprovals(ctx: AppContext, p: HumanPrincipal, filter: { state?: string; agentId?: string; limit: number }): Promise<ApprovalRecord[]> {
  let items: ApprovalItem[];
  if (filter.agentId) items = (await queryAll(ctx.store, 'approvals', { index: 'gsi2', pk: `AGENT#${filter.agentId}`, descending: true }, 500)) as ApprovalItem[];
  else if (!filter.state || filter.state === 'pending') items = (await queryAll(ctx.store, 'approvals', { index: 'gsi1', pk: 'PENDING' }, 1000)) as ApprovalItem[];
  else items = (await queryAll(ctx.store, 'approvals', { index: 'gsi1', pk: `CLOSED#${filter.state}`, descending: true }, 500)) as ApprovalItem[];
  const now = ctx.clock.now().toISOString();
  return items
    .filter((a) => canView(p, a))
    .filter((a) => !filter.state || a.state === filter.state)
    .slice(0, filter.limit)
    .map((a) => ({ ...toApprovalRecord(a, canDecide(p, a) || hasRole(p, 'compliance')), ...(a.state === 'pending' && a.expiresAt <= now ? { state: 'expired' as const } : {}) }));
}

async function transition(ctx: AppContext, a: ApprovalItem, patch: Partial<ApprovalItem>, nextState: ApprovalState): Promise<ApprovalItem> {
  const closed = !['pending', 'approved', 'dispatching'].includes(nextState);
  const next: ApprovalItem = { ...a, ...patch, state: nextState, revision: a.revision + 1 };
  if (nextState !== 'pending') {
    next.gsi1pk = `CLOSED#${nextState}`;
    next.gsi1sk = ctx.clock.now().toISOString();
  }
  if (closed) next.ttl = epochSeconds(ctx.clock.now()) + a.payloadRetentionDays * 86400;
  try {
    await ctx.store.put('approvals', next, revisionIs(a.revision));
  } catch (e) {
    if (e instanceof ConditionFailedError) throw new AcpError('approval_not_pending', 'approval changed concurrently (stale or duplicate decision)', { status: 409 });
    throw e;
  }
  return next;
}

async function setActionStatus(ctx: AppContext, a: ApprovalItem, status: ActionItem['status'], reason?: ActionItem['reason'], result?: unknown): Promise<void> {
  const { updateAction } = await import('./gateway');
  await updateAction(ctx, a.runId, a.actionId, (x) => (['succeeded', 'outcome_unknown'].includes(x.status) ? null : { ...x, status, reason, ...(result !== undefined ? { result } : {}) }));
}

/**
 * Records a human decision on the exact payload the approver saw. Rejects self-approval
 * (where configured), stale/duplicate decisions, changed payloads, expired requests,
 * suspended agents and actions now forbidden by policy.
 */
export async function decide(
  ctx: AppContext,
  p: HumanPrincipal,
  approvalId: string,
  body: { decision: 'approve' | 'reject'; payloadHash: string; comment?: string },
  requestId?: string,
): Promise<ApprovalRecord> {
  if (body?.decision !== 'approve' && body?.decision !== 'reject') throw invalid('decision must be approve or reject');
  if (typeof body.payloadHash !== 'string') throw invalid('payloadHash of the reviewed action is required');
  if (body.comment !== undefined && (typeof body.comment !== 'string' || body.comment.length > 2000)) throw invalid('comment must be a string up to 2000 characters');
  const a = await getApprovalItem(ctx, approvalId);
  if (!a || !canView(p, a)) throw notFound('approval');
  const fail = async (code: AcpError['code'], message: string, status = 409): Promise<never> => {
    await audit(ctx, { actor: { type: 'human', id: p.userId }, action: 'approval.decide', target: { type: 'approval', id: approvalId }, outcome: 'denied', reason: code, agentId: a.agentId, stage: a.stage, requestId });
    throw new AcpError(code, message, { status });
  };
  if (!canDecide(p, a)) return fail('forbidden', `requires role ${a.requiredApproverRole} with approvals.decide`, 403);
  if (a.state !== 'pending') return fail('approval_not_pending', `approval is ${a.state}`);
  const now = ctx.clock.now();
  if (a.expiresAt <= now.toISOString()) {
    await expireOne(ctx, a);
    return fail('approval_expired', 'approval expired');
  }
  if (body.payloadHash !== a.payloadHash) return fail('approval_payload_mismatch', 'reviewed payload differs from the requested action; a new request is required', 409);
  if (!a.allowAgentOwnerApproval && a.ownerUserIds.includes(p.userId)) return fail('self_approval_forbidden', 'agent owners cannot approve this agent’s actions', 403);

  if (body.decision === 'approve') {
    // Never allow approval to override a current explicit deny or suspension.
    const recheck = await recheckAuthority(ctx, a);
    if (!recheck.ok) {
      await transition(ctx, a, { decision: { by: p.userId, at: now.toISOString(), decision: 'reject', comment: `auto-cancelled: ${recheck.reason}` } }, 'cancelled');
      await setActionStatus(ctx, a, 'cancelled', recheck.reason);
      return fail(recheck.reason, `action is no longer permitted: ${recheck.reason}`, 409);
    }
  }
  const decision = { by: p.userId, at: now.toISOString(), decision: body.decision, comment: body.comment };
  const next = await transition(ctx, a, { decision }, body.decision === 'approve' ? 'approved' : 'rejected');
  await audit(ctx, {
    actor: { type: 'human', id: p.userId },
    action: 'approval.decide',
    target: { type: 'approval', id: approvalId },
    outcome: 'success',
    reason: body.decision,
    agentId: a.agentId,
    stage: a.stage,
    policyRevision: a.policyRevision,
    requestId,
    details: { payloadHash: a.payloadHash },
  });
  if (body.decision === 'reject') {
    await setActionStatus(ctx, a, 'rejected', 'policy_denied');
  } else {
    await enqueueDispatch(ctx, next);
  }
  return toApprovalRecord(next, true);
}

/** Transactional outbox entry + queue message; recovery re-publishes stuck entries. */
export async function enqueueDispatch(ctx: AppContext, a: ApprovalItem): Promise<void> {
  const id = `dispatch-${a.approvalId}`;
  try {
    await ctx.store.put('outbox', { pk: `OUTBOX#${id}`, sk: 'META', id, type: 'approval.dispatch', approvalId: a.approvalId, status: 'pending', createdAt: ctx.clock.now().toISOString(), attempts: 0, gsi1pk: 'OUTBOX#pending', gsi1sk: ctx.clock.now().toISOString() }, notExists);
  } catch (e) {
    if (!(e instanceof ConditionFailedError)) throw e;
  }
  if (ctx.queue) await ctx.queue.publish('approvals', { type: 'approval.dispatch', id, payload: { approvalId: a.approvalId } });
  else await dispatchApproval(ctx, a.approvalId);
}

type Recheck = { ok: true } | { ok: false; reason: 'agent_suspended' | 'agent_retired' | 'binding_revoked' | 'policy_denied' | 'release_not_active' | 'tool_not_approved' | 'approval_payload_mismatch' };

/** Re-evaluates current authority for a pending/approved action against current state and policy. */
export async function recheckAuthority(ctx: AppContext, a: ApprovalItem): Promise<Recheck> {
  const agent = await getAgentItem(ctx, a.agentId);
  if (!agent || agent.state === 'retired') return { ok: false, reason: 'agent_retired' };
  if (agent.state === 'suspended') return { ok: false, reason: 'agent_suspended' };
  const release = await getVersion(ctx, a.agentId, a.releaseId);
  const eligible = a.stage === 'production' ? release?.state === 'active' && agent.activeReleaseId === a.releaseId : release && SANDBOX_ELIGIBLE.includes(release.state);
  if (!eligible || !release) return { ok: false, reason: 'release_not_active' };
  const config = await loadActiveConfig(ctx);
  const tool = config.tools.tools.find((t) => t.id === a.toolId);
  if (!tool || !tool.enabled || tool.adapterVersion !== a.adapterVersion || !tool.stages.includes(a.stage)) return { ok: false, reason: 'tool_not_approved' };
  if (hashCanonical({ toolId: a.toolId, adapterVersion: a.adapterVersion, input: a.payload }) !== a.payloadHash) return { ok: false, reason: 'approval_payload_mismatch' };
  const { card } = await loadCard(ctx, a.agentId, release.cardRevision, release.cardHash);
  const granted = card.toolRefs.includes(a.toolId);
  const decision = evaluate(
    selectLayers(config.policies, { businessUnitId: agent.businessUnitId, agentId: agent.agentId, stage: a.stage }),
    'tool.invoke',
    {
      registered: true,
      stage: a.stage,
      agentId: agent.agentId,
      businessUnitId: agent.businessUnitId,
      risk: agent.risk,
      accessProfile: agent.accessProfile,
      toolId: tool.id,
      toolAdapter: tool.adapter,
      capability: tool.capability,
      toolApproved: tool.enabled && granted && tool.stages.includes(a.stage),
      realSideEffect: tool.adapter === 'ses-email',
    },
    ctx.clock.now(),
  );
  if (decision.effect === 'deny') return { ok: false, reason: 'policy_denied' };
  return { ok: true };
}

/**
 * Dispatch consumer (SQS). Idempotent under duplicate delivery: only the delivery that wins
 * the conditional approved → dispatching transition executes the action.
 */
export async function dispatchApproval(ctx: AppContext, approvalId: string): Promise<'dispatched' | 'skipped' | 'cancelled' | 'outcome_unknown' | 'failed'> {
  const a = await getApprovalItem(ctx, approvalId);
  if (!a || a.state !== 'approved') return 'skipped';
  let claimed: ApprovalItem;
  try {
    claimed = await transition(ctx, a, { dispatch: { at: ctx.clock.now().toISOString(), status: 'dispatching' } }, 'dispatching');
  } catch (e) {
    if (e instanceof AcpError && e.code === 'approval_not_pending') return 'skipped';
    throw e;
  }
  const outboxDone = () => ctx.store.put('outbox', { pk: `OUTBOX#dispatch-${approvalId}`, sk: 'META', id: `dispatch-${approvalId}`, type: 'approval.dispatch', approvalId, status: 'done', completedAt: ctx.clock.now().toISOString() });
  const recheck = await recheckAuthority(ctx, claimed);
  if (!recheck.ok) {
    await transition(ctx, claimed, { dispatch: { at: ctx.clock.now().toISOString(), status: 'cancelled', reason: recheck.reason } }, 'cancelled');
    await setActionStatus(ctx, claimed, 'cancelled', recheck.reason);
    await audit(ctx, { actor: { type: 'system', id: 'approval-dispatcher' }, action: 'approval.dispatch', target: { type: 'approval', id: approvalId }, outcome: 'denied', reason: recheck.reason, agentId: a.agentId, stage: a.stage });
    await outboxDone();
    return 'cancelled';
  }
  const config = await loadActiveConfig(ctx);
  const tool = config.tools.tools.find((t) => t.id === claimed.toolId)!;
  const { dispatchTool } = await import('./gateway');
  await setActionStatus(ctx, claimed, 'dispatching');
  const result = await dispatchTool(ctx, tool, claimed.payload as Record<string, unknown>, {
    runId: claimed.runId,
    actionId: claimed.actionId,
    stage: claimed.stage,
    sesEnabled: config.deployment.sesEnabled,
    idempotencyKey: claimed.approvalId,
  });
  const finalState: ApprovalState = result.status === 'succeeded' ? 'dispatched' : result.status === 'outcome_unknown' ? 'outcome_unknown' : 'dispatch_failed';
  await transition(ctx, claimed, { dispatch: { at: ctx.clock.now().toISOString(), status: result.status, reason: result.reason } }, finalState);
  await audit(ctx, { actor: { type: 'system', id: 'approval-dispatcher' }, action: 'approval.dispatch', target: { type: 'approval', id: approvalId }, outcome: result.status === 'succeeded' ? 'success' : 'failed', reason: result.reason, agentId: a.agentId, stage: a.stage });
  await outboxDone();
  return result.status === 'succeeded' ? 'dispatched' : result.status === 'outcome_unknown' ? 'outcome_unknown' : 'failed';
}

async function expireOne(ctx: AppContext, a: ApprovalItem): Promise<void> {
  try {
    await transition(ctx, a, {}, 'expired');
    await setActionStatus(ctx, a, 'expired', 'approval_expired');
    await audit(ctx, { actor: { type: 'system', id: 'approval-expiry' }, action: 'approval.expire', target: { type: 'approval', id: a.approvalId }, outcome: 'success', agentId: a.agentId, stage: a.stage });
  } catch (e) {
    if (!(e instanceof AcpError && e.code === 'approval_not_pending')) throw e;
  }
}

/** Scheduled: expires overdue approvals and recovers stuck dispatches (marks unknown, never retries). */
export async function approvalMaintenance(ctx: AppContext): Promise<{ expired: number; republished: number; markedUnknown: number }> {
  const now = ctx.clock.now();
  const overdue = (await queryAll(ctx.store, 'approvals', { index: 'gsi1', pk: 'PENDING', skTo: now.toISOString() }, 1000)) as ApprovalItem[];
  for (const a of overdue) await expireOne(ctx, a);
  let republished = 0;
  let markedUnknown = 0;
  const pending = await queryAll(ctx.store, 'outbox', { index: 'gsi1', pk: 'OUTBOX#pending' }, 500);
  const republishBefore = new Date(now.getTime() - 60_000).toISOString();
  for (const o of pending) {
    if (o.status !== 'pending') continue;
    const a = await getApprovalItem(ctx, o.approvalId as string);
    if (a?.state === 'approved' && (o.createdAt as string) <= republishBefore) {
      if (ctx.queue) await ctx.queue.publish('approvals', { type: 'approval.dispatch', id: o.id as string, payload: { approvalId: a.approvalId } });
      else await dispatchApproval(ctx, a.approvalId);
      republished++;
    } else if (a?.state === 'dispatching' && a.dispatch?.at && Date.parse(a.dispatch.at) < now.getTime() - 15 * 60_000) {
      // Dispatcher crashed mid-flight: the external effect is ambiguous. Do not retry.
      await transition(ctx, a, { dispatch: { at: now.toISOString(), status: 'outcome_unknown', reason: 'outcome_unknown' } }, 'outcome_unknown');
      await setActionStatus(ctx, a, 'outcome_unknown', 'outcome_unknown');
      markedUnknown++;
    }
  }
  return { expired: overdue.length, republished, markedUnknown };
}

/** On suspension: cancel pending approvals for the agent so they cannot be dispatched. */
export async function cancelPendingForAgent(ctx: AppContext, agentId: string, reason: 'agent_suspended' | 'agent_retired'): Promise<number> {
  const items = (await queryAll(ctx.store, 'approvals', { index: 'gsi2', pk: `AGENT#${agentId}` }, 2000)) as ApprovalItem[];
  let n = 0;
  for (const a of items) {
    if (a.state !== 'pending' && a.state !== 'approved') continue;
    try {
      await transition(ctx, a, { dispatch: { at: ctx.clock.now().toISOString(), status: 'cancelled', reason } }, 'cancelled');
      await setActionStatus(ctx, a, 'cancelled', reason);
      n++;
    } catch (e) {
      if (!(e instanceof AcpError && e.code === 'approval_not_pending')) throw e;
    }
  }
  return n;
}

export { getBinding };
