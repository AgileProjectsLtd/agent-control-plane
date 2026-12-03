// SPDX-License-Identifier: Apache-2.0
// "Can I go ahead?" for model calls. ACP never calls a model: it decides, reserves the worst-case cost and
// issues a permit; the agent then calls Amazon Bedrock with its own workload role (which IAM limits to the
// approved models) and reports the actual usage. Unreported permits are charged in full at expiry, and Bedrock's
// invocation logs (model-usage.ts) independently check what was really called.
import { LIMITS, type ModelPermitRequest, type ModelPermitResponse, type ModelUsageReport, type ModelUsageResponse, type UsageSummary } from '@acp/contracts';
import { evaluate } from '@acp/policy';
import { hashCanonical } from '@acp/config';
import { latencyBucketIndex } from '@acp/metrics';
import type { AppContext } from '../ports';
import type { WorkloadPrincipal } from '../rbac';
import { AcpError, invalid } from '../errors';
import { utcDay } from '../ids';
import { queryAll } from '../store';
import { audit } from './audit';
import { release, reserve, settle } from './budgets';
import { loadCard, recordEvidence } from './registry';
import { mutateRun, requireOwnRun } from './runs';
import { resolveWorkload } from './workload';
import { validateIdempotencyKey, withIdempotency } from './idempotency';
import { actualCost, baseAction, denyAction, estimateCost, layersFor, modelApproval, prepare, updateAction, writeAction, type ActionItem, type ModelEntry } from './gateway';
import { modelAccessSuspended, modelAttributes, tripModelBreaker } from './model-access';

export interface PermitItem extends ActionItem {
  permitExpiresAt?: string;
  maxInputTokens?: number;
  maxOutputTokens?: number;
  reservedMicroUsd?: number;
  /** Bedrock request id of the logged call matched to this permit (one permit = one call). */
  loggedRequestId?: string;
  reportedCostMicroUsd?: number;
}

const OPEN_PERMITS = 'PERMIT#open';

function validatePermitRequest(req: ModelPermitRequest, model: ModelEntry): void {
  const allowed = new Set(['model', 'maxInputTokens', 'maxOutputTokens', 'idempotencyKey']);
  for (const k of Object.keys(req)) if (!allowed.has(k)) throw invalid(`unsupported field ${k}`);
  if (!Number.isInteger(req.maxOutputTokens) || req.maxOutputTokens < 1) throw invalid('maxOutputTokens must be a positive integer');
  const outCap = Math.min(model.maxOutputTokens ?? LIMITS.maxOutputTokensCeiling, LIMITS.maxOutputTokensCeiling);
  if (req.maxOutputTokens > outCap) throw invalid(`maxOutputTokens exceeds the cap of ${outCap} for this model`);
  if (!Number.isInteger(req.maxInputTokens) || req.maxInputTokens < 1) throw invalid('maxInputTokens must be a positive integer');
  const inCap = Math.min(model.maxInputTokens ?? LIMITS.maxInputTokensCeiling, LIMITS.maxInputTokensCeiling);
  if (req.maxInputTokens > inCap) throw invalid(`maxInputTokens exceeds the cap of ${inCap} for this model`);
}

/** Decides one model call and reserves its worst-case cost. Never calls the model. */
export async function requestModelPermit(ctx: AppContext, principal: WorkloadPrincipal, runId: string, req: ModelPermitRequest): Promise<{ status: number; body: unknown }> {
  const key = validateIdempotencyKey(req?.idempotencyKey);
  if (typeof req.model !== 'string' || !/^[a-z][a-z0-9-]{0,62}$/.test(req.model)) throw invalid('model must be a catalogue alias');
  const pre = await prepare(ctx, principal, runId);
  const scope = `${pre.w.agent.agentId}#${pre.w.stage}#permit#${runId}`;
  return withIdempotency(ctx, scope, key, { ...req, idempotencyKey: undefined }, async () => {
    const p = await prepare(ctx, principal, runId);
    const payloadHash = hashCanonical({ model: req.model, maxInputTokens: req.maxInputTokens, maxOutputTokens: req.maxOutputTokens });
    const base = baseAction(ctx, p.w, p.run, 'model', req.model, payloadHash, p.config.revision, key) as PermitItem;
    base.modelRef = req.model;
    if (await modelAccessSuspended(ctx, p.w.agent.agentId, p.w.stage)) {
      return denyAction(ctx, p.w, p.run, base, 'model_access_suspended', {}, 'model access for this agent stage is suspended by the circuit breaker; an operator must reset it');
    }
    const { card } = await loadCard(ctx, p.w.agent.agentId, p.release.cardRevision, p.release.cardHash);
    if (!card.modelRefs.includes(req.model)) return denyAction(ctx, p.w, p.run, base, 'model_not_granted', {}, `model ${req.model} is not granted to this agent release`);
    const model = p.config.models.models.find((m) => m.id === req.model);
    if (!model) return denyAction(ctx, p.w, p.run, base, 'model_unknown', {}, `model ${req.model} is not in the catalogue`);
    validatePermitRequest(req, model);
    const approval = await modelApproval(ctx, p.config, model);
    if (!approval.approved) return denyAction(ctx, p.w, p.run, base, approval.reason!, {}, approval.message!);
    const decision = evaluate(layersFor(p), 'model.invoke', modelAttributes(p.w.agent, p.w.stage, model), ctx.clock.now());
    base.matchedRuleIds = decision.matchedRuleIds;
    if (decision.effect !== 'allow') return denyAction(ctx, p.w, p.run, base, decision.reason ?? 'policy_denied', decision, `model call denied by ${decision.decidingRuleId ?? 'default deny'}`);
    if (p.run.modelCalls + 1 > p.run.limits.maxModelCalls) return denyAction(ctx, p.w, p.run, base, 'run_limit_exceeded', {}, 'per-run model call limit reached');
    if (p.run.totalTokens + req.maxInputTokens + req.maxOutputTokens > p.run.limits.maxTotalTokens) return denyAction(ctx, p.w, p.run, base, 'run_limit_exceeded', {}, 'per-run token ceiling would be exceeded');
    const estimate = estimateCost(model, req.maxInputTokens, req.maxOutputTokens);
    if (estimate === null) return denyAction(ctx, p.w, p.run, base, 'price_unknown', {}, 'no sound cost bound available');
    let reservationId: string;
    try {
      reservationId = (await reserve(ctx, p.config.budgets, { agentId: p.w.agent.agentId, stage: p.w.stage, budgetRef: card.budgetRef }, estimate, { runId, actionId: base.actionId })).reservationId;
    } catch (e) {
      if (e instanceof AcpError && e.code === 'budget_exceeded') {
        return denyAction(ctx, p.w, p.run, base, 'budget_exceeded', {}, e.message).catch((err) => {
          throw new AcpError('budget_exceeded', (err as Error).message, { status: 429, details: (err as AcpError).details });
        });
      }
      throw e;
    }
    const now = ctx.clock.now();
    const expiresAt = new Date(now.getTime() + LIMITS.modelPermitTtlSeconds * 1000).toISOString();
    const permit: PermitItem = {
      ...base,
      status: 'permitted',
      decision: 'allow',
      reservationId,
      permitExpiresAt: expiresAt,
      maxInputTokens: req.maxInputTokens,
      maxOutputTokens: req.maxOutputTokens,
      reservedMicroUsd: estimate,
      gsi1pk: OPEN_PERMITS,
      gsi1sk: `${expiresAt}#${runId}#${base.actionId}`,
    };
    await writeAction(ctx, permit);
    await mutateRun(ctx, runId, (r) => ({ ...r, modelCalls: r.modelCalls + 1 }));
    await audit(ctx, { actor: { type: 'workload', id: p.w.principal.sourceArn }, action: 'model.permit', target: { type: 'model', id: model.id }, outcome: 'success', reason: 'dispatch_authorised' as never, agentId: p.w.agent.agentId, stage: p.w.stage, policyRevision: p.config.revision, details: { runId, permitId: base.actionId, reservedMicroUsd: estimate } });
    await recordEvidence(ctx, p.w.agent.agentId, p.w.stage, 'model', model.provider === 'synthetic-demo' ? 'model permit (synthetic provider)' : 'model permit; agent calls Amazon Bedrock with its own role');
    const body: ModelPermitResponse = {
      permitId: base.actionId,
      actionId: base.actionId,
      decision: 'allow',
      model: { ref: model.id, provider: model.provider, modelId: model.modelId, inferenceProfileArn: model.inferenceProfileArn ?? null, region: model.inferenceRegion, synthetic: model.provider === 'synthetic-demo' },
      invokeModelId: model.inferenceProfileArn ?? model.modelId,
      maxInputTokens: req.maxInputTokens,
      maxOutputTokens: req.maxOutputTokens,
      reservedMicroUsd: estimate,
      expiresAt,
      requestMetadata: { acpPermitId: base.actionId, acpRunId: runId },
    };
    return { status: 201, body };
  });
}

function usageEvent(permit: PermitItem, model: ModelEntry | undefined, usage: UsageSummary, at: Date, eventId: string, extra: Record<string, unknown> = {}) {
  return {
    eventId,
    gsi1pk: `DAY#${utcDay(at)}`,
    gsi1sk: `${at.toISOString()}#${eventId}`,
    at: at.toISOString(),
    runId: permit.runId,
    actionId: permit.actionId,
    agentId: permit.agentId,
    businessUnitId: permit.businessUnitId,
    stage: permit.stage,
    modelRef: permit.modelRef,
    effectiveModelId: model?.inferenceProfileArn ?? model?.modelId ?? 'unknown',
    provider: model?.provider ?? 'aws-bedrock',
    ...usage,
    latencyBucket: latencyBucketIndex(usage.latencyMs),
    priceSnapshot: model ? { ...model.pricing } : null,
    reservedMicroUsd: permit.reservedMicroUsd ?? 0,
    ...extra,
  };
}

function nonNegInt(v: unknown, name: string): number {
  if (v === undefined) return 0;
  if (!Number.isSafeInteger(v) || (v as number) < 0) throw invalid(`${name} must be a non-negative integer`);
  return v as number;
}

/** Records the agent's report of a permitted call and settles the reservation at actual cost. Idempotent. */
export async function reportModelUsage(ctx: AppContext, principal: WorkloadPrincipal, runId: string, permitId: string, report: ModelUsageReport): Promise<{ status: number; body: unknown }> {
  if (!['succeeded', 'failed', 'not_called'].includes(report?.status)) throw invalid('status must be succeeded, failed or not_called');
  const allowed = new Set(['status', 'inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens', 'latencyMs', 'providerRequestId']);
  for (const k of Object.keys(report)) if (!allowed.has(k)) throw invalid(`unsupported field ${k}`);
  const w = await resolveWorkload(ctx, principal);
  await requireOwnRun(ctx, w, runId);
  const permit = (await ctx.store.get('runs', `RUN#${runId}`, `ACTION#${permitId}`)) as PermitItem | undefined;
  if (!permit || permit.type !== 'model' || permit.agentId !== w.agent.agentId || permit.stage !== w.stage) throw new AcpError('not_found', 'permit not found', { status: 404 });
  if (permit.status === 'expired') throw new AcpError('permit_expired', 'permit expired before usage was reported; it was charged at the reserved amount', { status: 409 });
  if (permit.status !== 'permitted') return { status: 200, body: { permitId, status: 'already_settled', usage: permit.usage } satisfies ModelUsageResponse };
  const config = await (await import('./config')).loadActiveConfig(ctx);
  const model = config.models.models.find((m) => m.id === permit.modelRef);

  if (report.status === 'not_called') {
    if (permit.reservationId) await release(ctx, permit.reservationId);
    await updateAction(ctx, runId, permitId, (a) => ({ ...a, status: 'cancelled', gsi1pk: undefined, gsi1sk: undefined }) as PermitItem);
    return { status: 200, body: { permitId, status: 'released' } satisfies ModelUsageResponse };
  }
  const usage: UsageSummary = {
    inputTokens: nonNegInt(report.inputTokens, 'inputTokens'),
    outputTokens: nonNegInt(report.outputTokens, 'outputTokens'),
    cacheReadTokens: nonNegInt(report.cacheReadTokens, 'cacheReadTokens'),
    cacheWriteTokens: nonNegInt(report.cacheWriteTokens, 'cacheWriteTokens'),
    costMicroUsd: 0,
    costIncomplete: false,
    tokensSource: model?.provider === 'synthetic-demo' ? 'synthetic' : 'agent_reported',
    latencyMs: nonNegInt(report.latencyMs, 'latencyMs'),
  };
  const priced = model ? actualCost(model, usage) : { cost: 0, incomplete: true };
  usage.costMicroUsd = priced.cost;
  usage.costIncomplete = priced.incomplete;
  const now = ctx.clock.now();
  const result = await settle(ctx, permit.reservationId!, { actualMicroUsd: priced.cost, usageEvent: usageEvent(permit, model, usage, now, permitId, { providerRequestId: report.providerRequestId }) });
  await updateAction(ctx, runId, permitId, (a) => ({ ...a, status: report.status === 'failed' ? 'failed' : 'succeeded', usage, latencyMs: usage.latencyMs, reportedCostMicroUsd: priced.cost, gsi1pk: undefined, gsi1sk: undefined }) as PermitItem);
  await mutateRun(ctx, runId, (r) => ({ ...r, totalTokens: r.totalTokens + usage.inputTokens + usage.outputTokens + usage.cacheReadTokens + usage.cacheWriteTokens, costMicroUsd: r.costMicroUsd + priced.cost, costIncomplete: r.costIncomplete || priced.incomplete }));
  const overPermit = usage.inputTokens > (permit.maxInputTokens ?? 0) || usage.outputTokens > (permit.maxOutputTokens ?? 0);
  if (overPermit) {
    await tripModelBreaker(ctx, permit.agentId, permit.stage as never, 'permit_exceeded', `permit ${permitId} allowed ${permit.maxInputTokens}/${permit.maxOutputTokens} input/output tokens; ${usage.inputTokens}/${usage.outputTokens} reported`);
  }
  return { status: 200, body: { permitId, status: result === 'settled' ? 'settled' : 'already_settled', usage } satisfies ModelUsageResponse };
}

/**
 * Charges permits that were never reported at their full reserved amount (conservative). Run on a schedule.
 * Bedrock's invocation logs may later show the real usage; reconciliation then only charges more, never less.
 */
export async function expireModelPermits(ctx: AppContext, limit = 500): Promise<number> {
  const now = ctx.clock.now().toISOString();
  const open = await queryAll(ctx.store, 'runs', { index: 'gsi1', pk: OPEN_PERMITS }, limit);
  let expired = 0;
  for (const item of open) {
    const permit = item as PermitItem;
    if (permit.status !== 'permitted' || !permit.permitExpiresAt || permit.permitExpiresAt > now) continue;
    const usage: UsageSummary = { inputTokens: permit.maxInputTokens ?? 0, outputTokens: permit.maxOutputTokens ?? 0, cacheReadTokens: 0, cacheWriteTokens: 0, costMicroUsd: permit.reservedMicroUsd ?? 0, costIncomplete: false, tokensSource: 'unreported_worst_case', latencyMs: 0 };
    if (permit.reservationId) {
      await settle(ctx, permit.reservationId, { actualMicroUsd: permit.reservedMicroUsd ?? 0, usageEvent: usageEvent(permit, undefined, usage, ctx.clock.now(), permit.actionId) });
    }
    await updateAction(ctx, permit.runId, permit.actionId, (a) => (a.status === 'permitted' ? ({ ...a, status: 'expired', reason: 'permit_expired', usage, gsi1pk: undefined, gsi1sk: undefined } as PermitItem) : null));
    await audit(ctx, { actor: { type: 'system', id: 'model-permits' }, action: 'model.permit.expired', target: { type: 'model', id: permit.modelRef ?? permit.target }, outcome: 'success', reason: 'permit_expired', agentId: permit.agentId, stage: permit.stage as never, details: { runId: permit.runId, permitId: permit.actionId, chargedMicroUsd: permit.reservedMicroUsd ?? 0 } });
    expired++;
  }
  return expired;
}
