// SPDX-License-Identifier: Apache-2.0
// Model access without ACP calling any model:
//  - the model allowlist becomes IAM (approved model and inference-profile ARNs per agent stage);
//  - the circuit breaker suspends an agent stage's model access (permits refused, IAM deny applied)
//    after a violation found by permit accounting or invocation-log reconciliation.
import type { Stage } from '@acp/contracts';
import { evaluate, selectLayers, type Attributes } from '@acp/policy';
import type { ModelInvokeGrant } from '@acp/iam-policy-compiler';
import type { AppContext } from '../ports';
import { AcpError, invalid } from '../errors';
import { audit } from './audit';
import type { ActiveConfig } from './config';
import type { AgentItem } from './registry';
import { modelApproval, type ModelEntry } from './gateway';

/** Attributes used for model policy decisions, identical for permits and for IAM compilation. */
export function modelAttributes(agent: Pick<AgentItem, 'agentId' | 'businessUnitId' | 'risk' | 'accessProfile'>, stage: Stage, model: ModelEntry): Attributes {
  return {
    registered: true,
    stage,
    agentId: agent.agentId,
    businessUnitId: agent.businessUnitId,
    risk: agent.risk,
    accessProfile: agent.accessProfile,
    modelRef: model.id,
    modelProvider: model.provider,
    modelApproved: true,
    modelOriginJurisdiction: model.originJurisdiction,
    modelHostingJurisdiction: model.hostingJurisdictions.length === 1 ? model.hostingJurisdictions[0]! : 'unknown',
    modelWeightAvailability: model.weightAvailability,
    crossRegionInference: model.crossRegionInference === true,
  };
}

export function modelRegions(model: ModelEntry): string[] {
  const extra = (model as ModelEntry & { crossRegionDestinations?: string[] }).crossRegionDestinations ?? [];
  return [...new Set([model.inferenceRegion, ...extra])];
}

/** True for a global cross-Region inference profile (ID or ARN starting `global.`). */
export function isGlobalProfile(profile: string | null | undefined): boolean {
  return typeof profile === 'string' && /(^|\/)global\./.test(profile);
}

export function foundationModelArn(partition: string, region: string, modelId: string): string {
  return `arn:${partition}:bedrock:${region}::foundation-model/${modelId}`;
}

/**
 * Bedrock models this agent stage may invoke: granted in the pinned Agent Card, enabled and approved in the
 * catalogue (live mode, confirmed budgets, known prices, preflight) and allowed by current policy.
 */
export async function approvedModelGrants(ctx: AppContext, config: ActiveConfig, agent: AgentItem, modelRefs: string[], stage: Stage): Promise<ModelInvokeGrant[]> {
  const layers = selectLayers(config.policies, { businessUnitId: agent.businessUnitId, agentId: agent.agentId, stage });
  const grants: ModelInvokeGrant[] = [];
  for (const ref of [...new Set(modelRefs)].sort()) {
    const model = config.models.models.find((m) => m.id === ref);
    if (!model || model.provider !== 'aws-bedrock') continue;
    if (!(await modelApproval(ctx, config, model)).approved) continue;
    if (evaluate(layers, 'model.invoke', modelAttributes(agent, stage, model), ctx.clock.now()).effect !== 'allow') continue;
    const arns = modelRegions(model).map((r) => foundationModelArn(ctx.installation.partition, r, model.modelId));
    // A global inference profile is also authorised against the Region-less foundation-model ARN.
    if (isGlobalProfile(model.inferenceProfileArn)) arns.push(foundationModelArn(ctx.installation.partition, '', model.modelId));
    grants.push({
      ref,
      foundationModelArns: arns,
      inferenceProfileArn: model.inferenceProfileArn ?? null,
    });
  }
  return grants;
}

// ---------------- circuit breaker ----------------

export type BreakerReason = 'unpermitted_model_call' | 'usage_underreported' | 'permit_exceeded' | 'budget_exceeded';

export interface BreakerState {
  agentId: string;
  stage: Stage;
  tripped: boolean;
  reason?: BreakerReason;
  trippedAt?: string;
  detail?: string;
  /** Whether the IAM deny is in place (ACP-owned roles only). */
  iamApplied?: boolean;
  resetAt?: string;
  resetBy?: string;
}

const breakerKey = (agentId: string, stage: Stage) => ({ pk: `AGENT#${agentId}`, sk: `MODELBREAKER#${stage}` });

export async function getBreaker(ctx: AppContext, agentId: string, stage: Stage): Promise<BreakerState> {
  const k = breakerKey(agentId, stage);
  const item = await ctx.store.get('registry', k.pk, k.sk);
  return item ? (item as unknown as BreakerState) : { agentId, stage, tripped: false };
}

export async function modelAccessSuspended(ctx: AppContext, agentId: string, stage: Stage): Promise<boolean> {
  return (await getBreaker(ctx, agentId, stage)).tripped;
}

/** Applies the role's desired IAM (including the breaker deny) when ACP owns the role. Late import avoids a cycle. */
async function reapplyRole(ctx: AppContext, agentId: string, stage: Stage, actor: string): Promise<boolean> {
  if (!ctx.iam) return false;
  const { getIamState } = await import('./registry');
  const state = await getIamState(ctx, agentId, stage);
  if (!state || state.adopted) return false;
  const { applyPermissions } = await import('./permissions');
  await applyPermissions(ctx, agentId, { stage, mode: 'create' }, actor);
  return true;
}

/**
 * Trips the breaker: new permits are refused immediately, and for ACP-owned roles an explicit IAM deny on model
 * invocation is applied. Idempotent; the first reason is kept.
 */
export async function tripModelBreaker(ctx: AppContext, agentId: string, stage: Stage, reason: BreakerReason, detail: string): Promise<BreakerState> {
  const current = await getBreaker(ctx, agentId, stage);
  if (current.tripped) return current;
  const state: BreakerState = { agentId, stage, tripped: true, reason, detail, trippedAt: ctx.clock.now().toISOString(), iamApplied: false };
  await ctx.store.put('registry', { ...breakerKey(agentId, stage), ...state, gsi1pk: 'MODELBREAKER#tripped', gsi1sk: `${agentId}#${stage}` });
  let iamApplied = false;
  try {
    iamApplied = await reapplyRole(ctx, agentId, stage, 'system:model-breaker');
  } catch (e) {
    ctx.log.error('model breaker IAM apply failed; permits remain refused', { agentId, stage, error: e instanceof Error ? e.message : String(e) });
  }
  const final = { ...state, iamApplied };
  await ctx.store.put('registry', { ...breakerKey(agentId, stage), ...final, gsi1pk: 'MODELBREAKER#tripped', gsi1sk: `${agentId}#${stage}` });
  await audit(ctx, { actor: { type: 'system', id: 'model-breaker' }, action: 'model.breaker.trip', target: { type: 'agent', id: agentId }, outcome: 'success', reason, agentId, stage, details: { detail, iamApplied } });
  return final;
}

/** Operator reset after investigation: permits resume and the IAM deny is removed (ACP-owned roles). */
export async function resetModelBreaker(ctx: AppContext, agentId: string, body: { stage?: string; reason?: string }, actor: string, requestId?: string): Promise<BreakerState> {
  const stage = body?.stage;
  if (stage !== 'sandbox' && stage !== 'production') throw invalid('stage must be sandbox or production');
  if (typeof body.reason !== 'string' || body.reason.trim().length < 3) throw invalid('reason must be at least 3 characters');
  const current = await getBreaker(ctx, agentId, stage);
  if (!current.tripped) throw new AcpError('conflict', 'model access is not suspended for this stage', { status: 409 });
  const state: BreakerState = { agentId, stage, tripped: false, resetAt: ctx.clock.now().toISOString(), resetBy: actor };
  await ctx.store.put('registry', { ...breakerKey(agentId, stage), ...state, previousReason: current.reason, previousDetail: current.detail });
  let iamApplied = false;
  try {
    iamApplied = await reapplyRole(ctx, agentId, stage, actor);
  } catch (e) {
    ctx.log.error('model breaker reset: IAM apply failed', { agentId, stage, error: e instanceof Error ? e.message : String(e) });
  }
  await audit(ctx, { actor: { type: 'human', id: actor }, action: 'model.breaker.reset', target: { type: 'agent', id: agentId }, outcome: 'success', agentId, stage, requestId, details: { reason: body.reason.trim(), previousReason: current.reason ?? null, iamApplied } });
  return { ...state, iamApplied };
}
