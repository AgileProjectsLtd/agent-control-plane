// SPDX-License-Identifier: Apache-2.0
// Lifecycle decisions: activate, suspend, resume and retire. These are recorded decisions. Until an entry is
// connected to its provider, nothing here switches the underlying tool on or off.
import type { AppContext } from '../ports';
import { conflict, invalid } from '../errors';
import { audit } from './audit';
import { listAgentItems, mutateAgent, requireAgent, type AgentItem } from './registry';

export const SUSPENSION_NOTICE =
  'Recorded as suspended. Agent Control Plane is not connected to this tool, so it has not been switched off: do that with its provider or owner.';

/** Marks a draft entry as in use. */
export async function activateAgent(ctx: AppContext, agentId: string, actor: string, requestId?: string): Promise<AgentItem> {
  const current = await requireAgent(ctx, agentId);
  if (current.state !== 'draft') throw conflict(`only a draft entry can be activated; this one is ${current.state}`);
  if (!current.businessOwnerUserId) throw conflict('a business owner is required before activation');
  const agent = await mutateAgent(ctx, agentId, (a) => (a.state === 'draft' ? { ...a, state: 'active' } : null));
  await audit(ctx, { actor: { type: 'human', id: actor }, action: 'agent.activate', target: { type: 'agent', id: agentId }, outcome: 'success', agentId, requestId });
  return agent;
}

export async function suspendAgent(ctx: AppContext, agentId: string, reason: string, actor: string, requestId?: string): Promise<{ agent: AgentItem; notice: string }> {
  if (typeof reason !== 'string' || reason.trim().length < 3 || reason.length > 500) throw invalid('a suspension reason (3-500 characters) is required');
  const agent = await mutateAgent(ctx, agentId, (a) => {
    if (a.state === 'retired') throw conflict('agent is retired');
    if (a.state === 'suspended') return null;
    return { ...a, previousState: a.state, state: 'suspended', suspendedReason: reason, suspendedAt: ctx.clock.now().toISOString() };
  });
  await audit(ctx, { actor: { type: 'human', id: actor }, action: 'agent.suspend', target: { type: 'agent', id: agentId }, outcome: 'success', reason, agentId, requestId });
  return { agent, notice: SUSPENSION_NOTICE };
}

export async function resumeAgent(ctx: AppContext, agentId: string, actor: string, requestId?: string): Promise<AgentItem> {
  const current = await requireAgent(ctx, agentId);
  if (current.state !== 'suspended') throw conflict('agent is not suspended');
  const agent = await mutateAgent(ctx, agentId, (a) => (a.state === 'suspended' ? { ...a, state: a.previousState ?? 'draft', previousState: undefined, suspendedReason: undefined, suspendedAt: undefined } : null));
  await audit(ctx, { actor: { type: 'human', id: actor }, action: 'agent.resume', target: { type: 'agent', id: agentId }, outcome: 'success', agentId, requestId });
  return agent;
}

export async function retireAgent(ctx: AppContext, agentId: string, actor: string, requestId?: string): Promise<AgentItem> {
  const agent = await mutateAgent(ctx, agentId, (a) => (a.state === 'retired' ? null : { ...a, state: 'retired', previousState: a.state }));
  await audit(ctx, { actor: { type: 'human', id: actor }, action: 'agent.retire', target: { type: 'agent', id: agentId }, outcome: 'success', agentId, requestId });
  return agent;
}

/** Bulk suspension by business unit or model. Returns affected agents. */
export async function bulkSuspend(
  ctx: AppContext,
  selector: { businessUnitId?: string; modelRef?: string },
  reason: string,
  actor: string,
  canSuspend: (a: AgentItem) => boolean,
): Promise<{ suspended: string[]; skipped: string[]; notice: string }> {
  const keys = Object.keys(selector ?? {}).filter((k) => (selector as Record<string, unknown>)[k] !== undefined);
  if (keys.length !== 1) throw invalid('exactly one of businessUnitId or modelRef is required');
  const agents = await listAgentItems(ctx);
  const matches = agents.filter((a) => a.state !== 'retired' && ((selector.businessUnitId && a.businessUnitId === selector.businessUnitId) || (selector.modelRef && a.modelRefs.includes(selector.modelRef))));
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
