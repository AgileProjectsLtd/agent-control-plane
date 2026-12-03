// SPDX-License-Identifier: Apache-2.0
// Desired versus observed IAM for agent workload roles. Report-first reconciliation;
// repair only through explicit, audited apply of ACP-owned roles.
import type { Stage } from '@acp/contracts';
import { compileWorkloadRole, computeDrift, IamCompileError, type CompiledWorkloadRole } from '@acp/iam-policy-compiler';
import type { AppContext } from '../ports';
import { AcpError, conflict, invalid } from '../errors';
import { audit, stripKeys } from './audit';
import { loadActiveConfig } from './config';
import { activeWorkloadBinding, createBinding, getIamState, loadCard, requireAgent, updateBinding, type IamStateItem } from './registry';
import { parseRoleArn } from '../rbac';

export async function compileDesired(ctx: AppContext, agentId: string, stage: Stage): Promise<CompiledWorkloadRole> {
  const agent = await requireAgent(ctx, agentId);
  const config = await loadActiveConfig(ctx);
  const { card } = await loadCard(ctx, agentId, agent.cardRevision, agent.cardHash);
  const permissions = card.permissionsRef ? config.permissions(card.permissionsRef) : undefined;
  if (card.permissionsRef && !permissions) throw invalid(`permissions document ${card.permissionsRef} is not active`);
  // Model allowlist as IAM: exact ARNs of the approved models; the circuit breaker replaces them with a deny.
  const { approvedModelGrants, modelAccessSuspended } = await import('./model-access');
  const models = await approvedModelGrants(ctx, config, agent, card.modelRefs, stage);
  const suspended = await modelAccessSuspended(ctx, agentId, stage);
  try {
    return compileWorkloadRole({ ctx: ctx.installation, agentId, stage, boundary: config.boundary, permissions, models, modelAccessSuspended: suspended });
  } catch (e) {
    if (e instanceof IamCompileError) throw invalid('permissions cannot be compiled', { issues: e.problems.map((m) => ({ path: '/', message: m, severity: 'error' })) });
    throw e;
  }
}

export async function getPermissionsView(ctx: AppContext, agentId: string) {
  const out: Record<string, unknown> = {};
  for (const stage of ['sandbox', 'production'] as const) {
    let desired: CompiledWorkloadRole | { error: unknown } | undefined;
    try {
      desired = await compileDesired(ctx, agentId, stage);
    } catch (e) {
      desired = { error: e instanceof AcpError ? { code: e.code, message: e.message, details: e.details } : String(e) };
    }
    const state = await getIamState(ctx, agentId, stage);
    const binding = await activeWorkloadBinding(ctx, agentId, stage);
    out[stage] = {
      desired,
      observed: state ? stripKeys(state) : null,
      binding: binding ? stripKeys(binding) : null,
      desiredMatchesApplied: Boolean(state && desired && 'desiredHash' in desired && state.desiredHash === desired.desiredHash),
    };
  }
  return out;
}

async function saveState(ctx: AppContext, state: Omit<IamStateItem, 'pk' | 'sk' | 'revision'>, prev?: IamStateItem): Promise<IamStateItem> {
  const item: IamStateItem = { ...state, pk: `AGENT#${state.agentId}`, sk: `IAM#${state.stage}`, revision: (prev?.revision ?? 0) + 1 } as IamStateItem;
  await ctx.store.put('registry', item);
  return item;
}

/**
 * Applies desired state for an ACP-owned role (create/update via the IAM controller) or
 * adopts an existing customer role for verification only. Creates the workload binding.
 */
export async function applyPermissions(ctx: AppContext, agentId: string, body: { stage: Stage; mode: 'create' | 'adopt'; roleArn?: string }, actor: string, requestId?: string) {
  if (body?.stage !== 'sandbox' && body?.stage !== 'production') throw invalid('stage must be sandbox or production');
  if (body.mode !== 'create' && body.mode !== 'adopt') throw invalid('mode must be create or adopt');
  if (!ctx.iam) throw new AcpError('dependency_unavailable', 'IAM controller unavailable', { status: 503 });
  const agent = await requireAgent(ctx, agentId);
  if (agent.state === 'retired') throw conflict('agent is retired');
  const desired = await compileDesired(ctx, agentId, body.stage);
  const prev = await getIamState(ctx, agentId, body.stage);
  let observed;
  let adopted = false;
  let roleArn = desired.roleArn;
  if (body.mode === 'create') {
    observed = await ctx.iam.apply(desired);
  } else {
    if (!body.roleArn) throw invalid('roleArn is required to adopt an existing role');
    const parsed = parseRoleArn(body.roleArn);
    observed = await ctx.iam.observe(parsed.roleName, parsed.path);
    adopted = true;
    roleArn = body.roleArn;
  }
  const drift = adopted ? computeDrift({ ...desired, roleName: parseRoleArn(roleArn).roleName }, observed, prev?.roleId) : computeDrift(desired, observed, prev?.roleId);
  const state = await saveState(ctx, {
    agentId,
    stage: body.stage,
    roleArn,
    roleName: parseRoleArn(roleArn).roleName,
    roleId: observed.roleId,
    desiredHash: desired.desiredHash,
    compiledHashes: desired.hashes,
    boundaryArn: desired.boundaryPolicyArn,
    configRevision: (await loadActiveConfig(ctx)).revision,
    observed: { ...observed, trustPolicy: undefined, inlinePolicies: Object.keys(observed.inlinePolicies) },
    drift,
    adopted,
    simulated: ctx.iam.simulated,
    lastObservedAt: observed.observedAt,
  }, prev);
  // Bind the role (or re-verify an existing binding).
  let binding = await activeWorkloadBinding(ctx, agentId, body.stage);
  // Registered-profile agents bind for identity only: IAM drift is reported but does not block.
  const identityOnly = agent.accessProfile === 'registered';
  const status = !observed.exists || (!identityOnly && drift.critical) ? 'pending_verification' : 'active';
  if (!binding) binding = await createBinding(ctx, { agentId, stage: body.stage, kind: 'workload', roleArn, roleId: observed.roleId, status }, actor);
  else if (binding.roleArn !== roleArn && parseRoleArn(binding.roleArn).roleName !== parseRoleArn(roleArn).roleName) throw conflict('a different role is bound to this stage; revoke it first');
  else binding = await updateBinding(ctx, binding, { roleId: observed.roleId, status, verifiedAt: status === 'active' ? ctx.clock.now().toISOString() : binding.verifiedAt });
  await audit(ctx, {
    actor: { type: 'human', id: actor },
    action: body.mode === 'create' ? 'iam.apply' : 'iam.adopt',
    target: { type: 'role', id: roleArn },
    outcome: drift.critical ? 'failed' : 'success',
    agentId,
    stage: body.stage,
    afterHash: desired.desiredHash,
    beforeHash: prev?.desiredHash,
    requestId,
    details: { driftStatus: drift.status, simulated: ctx.iam.simulated },
  });
  return { state: stripKeys(state), binding: stripKeys(binding), drift };
}

/** Observes actual AWS configuration and records drift. Never modifies IAM. */
export async function reconcile(ctx: AppContext, agentId: string, actor: string): Promise<Record<string, unknown>> {
  if (!ctx.iam) throw new AcpError('dependency_unavailable', 'IAM controller unavailable', { status: 503 });
  const result: Record<string, unknown> = {};
  for (const stage of ['sandbox', 'production'] as const) {
    const prev = await getIamState(ctx, agentId, stage);
    if (!prev) {
      result[stage] = { status: 'not_configured' };
      continue;
    }
    let desired: CompiledWorkloadRole;
    try {
      desired = await compileDesired(ctx, agentId, stage);
    } catch (e) {
      result[stage] = { status: 'unverified', error: e instanceof Error ? e.message : String(e) };
      continue;
    }
    const parsed = parseRoleArn(prev.roleArn);
    let observed;
    try {
      observed = await ctx.iam.observe(parsed.roleName, parsed.path);
    } catch (e) {
      const drift = { status: 'unverified' as const, critical: prev.drift.critical, findings: [{ code: 'observation_incomplete', severity: 'warning', detail: e instanceof Error ? e.message : 'observation failed' }] };
      await saveState(ctx, { ...prev, drift, lastObservedAt: ctx.clock.now().toISOString() }, prev);
      result[stage] = drift;
      continue;
    }
    const target = prev.adopted ? { ...desired, roleName: parsed.roleName } : desired;
    if (prev.desiredHash && prev.desiredHash !== desired.desiredHash) {
      // Desired state changed since last apply: report, do not repair automatically.
    }
    const drift = computeDrift(target, observed, prev.roleId);
    await saveState(ctx, { ...prev, observed: { ...observed, trustPolicy: undefined, inlinePolicies: Object.keys(observed.inlinePolicies) }, drift, lastObservedAt: observed.observedAt, simulated: ctx.iam.simulated }, prev);
    const binding = await activeWorkloadBinding(ctx, agentId, stage);
    if (binding && drift.critical && binding.status === 'active') {
      // Critical drift blocks mediated calls (resolveWorkload checks IAM state); binding stays for evidence.
    }
    const agentItem = await requireAgent(ctx, agentId);
    const blocking = agentItem.accessProfile !== 'registered' && drift.critical;
    if (binding && !blocking && binding.status === 'pending_verification' && observed.exists) await updateBinding(ctx, binding, { status: 'active', roleId: observed.roleId, verifiedAt: ctx.clock.now().toISOString() });
    await audit(ctx, { actor: { type: actor === 'system' ? 'system' : 'human', id: actor }, action: 'iam.reconcile', target: { type: 'role', id: prev.roleArn }, outcome: drift.critical ? 'failed' : 'success', agentId, stage, details: { driftStatus: drift.status, findings: drift.findings.length } });
    result[stage] = drift;
  }
  return result;
}
