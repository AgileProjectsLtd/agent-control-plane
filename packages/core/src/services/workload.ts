// SPDX-License-Identifier: Apache-2.0
// Resolves an authenticated workload principal to its agent, stage and eligible release.
// Every machine request re-checks current authority from authoritative storage.
import type { ReleaseVersion, Stage } from '@acp/contracts';
import type { AppContext } from '../ports';
import type { Item } from '../store';
import type { WorkloadPrincipal } from '../rbac';
import { AcpError } from '../errors';
import { audit } from './audit';
import { getAgentItem, getBinding, getIamState, type AgentItem, type BindingItem } from './registry';

export interface WorkloadContext {
  principal: WorkloadPrincipal;
  binding: BindingItem;
  agent: AgentItem;
  stage: Stage;
}

/** Version states a sandbox binding may run under (sandbox can re-test the active release). */
export const SANDBOX_ELIGIBLE: string[] = ['draft', 'tested', 'submitted', 'approved', 'active'];

export interface VersionItem extends Item, ReleaseVersion {
  pk: string;
  sk: string;
}

export async function getVersion(ctx: AppContext, agentId: string, releaseId: string): Promise<VersionItem | undefined> {
  return (await ctx.store.get('registry', `AGENT#${agentId}`, `VERSION#${releaseId}`)) as VersionItem | undefined;
}

async function deny(ctx: AppContext, p: WorkloadPrincipal, code: AcpError['code'], message: string, agentId?: string, stage?: Stage): Promise<never> {
  await audit(ctx, {
    actor: { type: 'workload', id: p.sourceArn },
    action: 'workload.authenticate',
    target: { type: 'role', id: `${p.accountId}:${p.roleName}` },
    outcome: 'denied',
    reason: code,
    agentId,
    stage,
  });
  throw new AcpError(code, message, { status: 403 });
}

/** Resolves the exact registered role binding. Caller-supplied identity is never trusted. */
export async function resolveWorkload(ctx: AppContext, p: WorkloadPrincipal): Promise<WorkloadContext> {
  if (p.partition !== ctx.installation.partition) return deny(ctx, p, 'unregistered_principal', 'unregistered principal');
  const binding = await getBinding(ctx, p.accountId, p.roleName);
  if (!binding || binding.kind !== 'workload') return deny(ctx, p, 'unregistered_principal', 'unregistered principal');
  if (binding.status === 'revoked') return deny(ctx, p, 'binding_revoked', 'binding revoked', binding.agentId, binding.stage);
  if (binding.status !== 'active') return deny(ctx, p, 'binding_unverified', 'binding pending verification', binding.agentId, binding.stage);
  if (binding.roleId && p.roleId && binding.roleId !== p.roleId) {
    return deny(ctx, p, 'principal_id_mismatch', 'role was deleted and recreated; re-verification required', binding.agentId, binding.stage);
  }
  if (binding.roleId && !p.roleId && !ctx.installation.local) {
    return deny(ctx, p, 'principal_id_mismatch', 'caller principal id unavailable', binding.agentId, binding.stage);
  }
  const agent = await getAgentItem(ctx, binding.agentId);
  if (!agent) return deny(ctx, p, 'unregistered_principal', 'agent not found', binding.agentId);
  if (agent.state === 'retired') return deny(ctx, p, 'agent_retired', 'agent retired', agent.agentId, binding.stage);
  if (agent.state === 'suspended') return deny(ctx, p, 'agent_suspended', 'agent suspended', agent.agentId, binding.stage);
  if (agent.accessProfile !== 'registered') {
    const iam = await getIamState(ctx, agent.agentId, binding.stage);
    if (iam?.drift.critical) return deny(ctx, p, 'critical_iam_drift', 'critical IAM drift detected; mediated calls blocked', agent.agentId, binding.stage);
  }
  return { principal: p, binding, agent, stage: binding.stage };
}

/** The release a workload may currently act under for its bound stage. */
export async function eligibleRelease(ctx: AppContext, w: WorkloadContext): Promise<VersionItem> {
  const releaseId = w.stage === 'production' ? w.agent.activeReleaseId : w.binding.releaseId;
  if (!releaseId) throw new AcpError('no_eligible_release', `no eligible ${w.stage} release for this agent`, { status: 403 });
  if (w.stage === 'production' && w.binding.releaseId !== releaseId) {
    throw new AcpError('release_not_active', 'production binding is not verified for the active release', { status: 403 });
  }
  const v = await getVersion(ctx, w.agent.agentId, releaseId);
  if (!v) throw new AcpError('no_eligible_release', 'release not found', { status: 403 });
  const ok = w.stage === 'production' ? v.state === 'active' : SANDBOX_ELIGIBLE.includes(v.state);
  if (!ok) throw new AcpError('release_not_active', `release ${v.version} is ${v.state}`, { status: 403 });
  return v;
}
