// SPDX-License-Identifier: Apache-2.0
// Suspension, resume and retirement. Suspension blocks new mediated authorisations and
// pending approvals immediately after commit. It cannot terminate external in-flight work.
import type { AppContext } from '../ports';
import { conflict, invalid } from '../errors';
import { audit } from './audit';
import { cancelPendingForAgent } from './approvals';
import { listAgentItems, mutateAgent, requireAgent, getIamState, type AgentItem } from './registry';
import { loadActiveConfig } from './config';

export const SUSPENSION_NOTICE =
  'Suspension stops new controlled actions and pending approvals. Actions already dispatched to external systems may still complete, and Agent Control Plane cannot terminate external runtimes or reverse completed side effects.';

export async function suspendAgent(ctx: AppContext, agentId: string, reason: string, actor: string, requestId?: string): Promise<{ agent: AgentItem; cancelledApprovals: number; notice: string }> {
  if (typeof reason !== 'string' || reason.trim().length < 3 || reason.length > 500) throw invalid('a suspension reason (3-500 characters) is required');
  const agent = await mutateAgent(ctx, agentId, (a) => {
    if (a.state === 'retired') throw conflict('agent is retired');
    if (a.state === 'suspended') return null;
    return { ...a, previousState: a.state, state: 'suspended', suspendedReason: reason, suspendedAt: ctx.clock.now().toISOString() };
  });
  const cancelled = await cancelPendingForAgent(ctx, agentId, 'agent_suspended');
  await audit(ctx, { actor: { type: 'human', id: actor }, action: 'agent.suspend', target: { type: 'agent', id: agentId }, outcome: 'success', reason, agentId, requestId, details: { cancelledApprovals: cancelled } });
  return { agent, cancelledApprovals: cancelled, notice: SUSPENSION_NOTICE };
}

/** Explicit resume with revalidation: IAM must not have critical drift and config must load. */
export async function resumeAgent(ctx: AppContext, agentId: string, actor: string, requestId?: string): Promise<AgentItem> {
  const current = await requireAgent(ctx, agentId);
  if (current.state !== 'suspended') throw conflict('agent is not suspended');
  await loadActiveConfig(ctx);
  for (const stage of ['sandbox', 'production'] as const) {
    const iam = await getIamState(ctx, agentId, stage);
    if (iam?.drift.critical) throw conflict(`cannot resume: critical IAM drift on ${stage} role; reconcile first`);
  }
  const agent = await mutateAgent(ctx, agentId, (a) => (a.state === 'suspended' ? { ...a, state: a.previousState ?? 'draft', previousState: undefined, suspendedReason: undefined, suspendedAt: undefined } : null));
  await audit(ctx, { actor: { type: 'human', id: actor }, action: 'agent.resume', target: { type: 'agent', id: agentId }, outcome: 'success', agentId, requestId });
  return agent;
}

export async function retireAgent(ctx: AppContext, agentId: string, actor: string, requestId?: string): Promise<AgentItem> {
  const agent = await mutateAgent(ctx, agentId, (a) => (a.state === 'retired' ? null : { ...a, state: 'retired', previousState: a.state }));
  await cancelPendingForAgent(ctx, agentId, 'agent_retired');
  await audit(ctx, { actor: { type: 'human', id: actor }, action: 'agent.retire', target: { type: 'agent', id: agentId }, outcome: 'success', agentId, requestId });
  return agent;
}

/** Bulk suspension by business unit, model or capability (tool). Returns affected agents. */
export async function bulkSuspend(
  ctx: AppContext,
  selector: { businessUnitId?: string; modelRef?: string; toolId?: string },
  reason: string,
  actor: string,
  canSuspend: (a: AgentItem) => boolean,
): Promise<{ suspended: string[]; skipped: string[]; notice: string }> {
  const keys = Object.keys(selector ?? {}).filter((k) => (selector as Record<string, unknown>)[k] !== undefined);
  if (keys.length !== 1) throw invalid('exactly one of businessUnitId, modelRef or toolId is required');
  const agents = await listAgentItems(ctx);
  const matches = agents.filter(
    (a) =>
      a.state !== 'retired' &&
      ((selector.businessUnitId && a.businessUnitId === selector.businessUnitId) ||
        (selector.modelRef && a.modelRefs.includes(selector.modelRef)) ||
        (selector.toolId && a.toolRefs.includes(selector.toolId))),
  );
  const suspended: string[] = [];
  const skipped: string[] = [];
  for (const a of matches) {
    if (!canSuspend(a) || a.state === 'suspended') {
      skipped.push(a.agentId);
      continue;
    }
    await suspendAgent(ctx, a.agentId, reason, actor);
    suspended.push(a.agentId);
  }
  return { suspended, skipped, notice: SUSPENSION_NOTICE };
}
