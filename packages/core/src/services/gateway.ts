// SPDX-License-Identifier: Apache-2.0
// Action plane: authorises controlled tool requests (and executes them through fixed adapters) and provides the
// shared decision helpers used by model permits (model-permits.ts; ACP never calls a model).
// Decision order (docs/overview.md): workload → agent/stage → run/release → suspension →
// active config → trusted capability/target → agent grant → policy → budget reservation →
// audit → execute, permit or create approval → record outcome and usage.
import {
  type ActionRecord,
  type InvokeToolRequest,
  type InvokeToolResponse,
  type ModelCatalogueDocument,
  type ReasonCode,
  type UsageSummary,
} from '@acp/contracts';
import { evaluate, selectLayers, type Attributes, type Decision } from '@acp/policy';
import { hashCanonical, validateToolInput } from '@acp/config';
import { tokenCostMicroUsd } from '@acp/metrics';
import type { AppContext } from '../ports';
import type { WorkloadPrincipal } from '../rbac';
import { AcpError, ConditionFailedError, invalid } from '../errors';
import { epochSeconds, prefixedId, utcDay } from '../ids';
import { notExists, revisionIs, type Item } from '../store';
import { audit, stripKeys } from './audit';
import { loadActiveConfig, type ActiveConfig } from './config';
import { loadCard, recordEvidence } from './registry';
import { getRun, mutateRun, requireOwnRun, type RunItem } from './runs';
import { eligibleRelease, resolveWorkload, type VersionItem, type WorkloadContext } from './workload';
import { validateIdempotencyKey, withIdempotency } from './idempotency';
import { adapterHasRealSideEffect, checkResourceAllowlist, executeTool, type ToolEntry } from './tools';
import { createApproval } from './approvals';

export type ModelEntry = ModelCatalogueDocument['models'][number];

export interface ActionItem extends Item, ActionRecord {
  agentId: string;
  stage: string;
  businessUnitId: string;
  releaseId: string;
  revision: number;
  reservationId?: string;
  idempotencyKey: string;
  latencyMs?: number;
  modelRef?: string;
  capability?: string;
}

const ACTIVE_RUN_STATES = new Set(['running']);

export async function writeAction(ctx: AppContext, action: ActionItem): Promise<void> {
  await ctx.store.put('runs', action, notExists);
}

export async function updateAction(ctx: AppContext, runId: string, actionId: string, fn: (a: ActionItem) => ActionItem | null): Promise<ActionItem> {
  for (let attempt = 0; attempt < 8; attempt++) {
    const a = (await ctx.store.get('runs', `RUN#${runId}`, `ACTION#${actionId}`)) as ActionItem | undefined;
    if (!a) throw new AcpError('not_found', 'action not found', { status: 404 });
    const next = fn(structuredClone(a));
    if (!next) return a;
    next.revision = a.revision + 1;
    next.updatedAt = ctx.clock.now().toISOString();
    try {
      await ctx.store.put('runs', next, revisionIs(a.revision));
      return next;
    } catch (e) {
      if (!(e instanceof ConditionFailedError)) throw e;
    }
  }
  throw new AcpError('conflict', 'action update contention', { status: 409, retryable: true });
}

export function baseAction(ctx: AppContext, w: WorkloadContext, run: RunItem, type: 'model' | 'tool', target: string, payloadHash: string, policyRevision: number, idempotencyKey: string): ActionItem {
  const now = ctx.clock.now();
  const actionId = prefixedId('act', now.getTime());
  const iso = now.toISOString();
  return {
    pk: `RUN#${run.runId}`,
    sk: `ACTION#${actionId}`,
    gsi2pk: `DAY#${utcDay(now)}`,
    gsi2sk: `ACTION#${iso}#${actionId}`,
    runId: run.runId,
    actionId,
    type,
    target,
    status: 'allowed',
    decision: 'allow',
    matchedRuleIds: [],
    policyRevision,
    payloadHash,
    createdAt: iso,
    updatedAt: iso,
    agentId: w.agent.agentId,
    stage: w.stage,
    businessUnitId: w.agent.businessUnitId,
    releaseId: run.releaseId,
    revision: 1,
    idempotencyKey,
    ttl: epochSeconds(now) + 90 * 86400,
  };
}

/** Records a denied decision as an action (counted once per idempotency key) and throws 403. */
export async function denyAction(ctx: AppContext, w: WorkloadContext, run: RunItem, base: ActionItem, reason: ReasonCode, decision: Partial<Decision>, message: string): Promise<never> {
  const action: ActionItem = { ...base, status: 'denied', decision: decision.invariant ? 'invariant_deny' : 'deny', reason, matchedRuleIds: decision.matchedRuleIds ?? [] };
  await writeAction(ctx, action);
  await mutateRun(ctx, run.runId, (r) => ({ ...r, blockedActions: r.blockedActions + 1 }));
  await audit(ctx, {
    actor: { type: 'workload', id: w.principal.sourceArn },
    action: `${base.type}.invoke`,
    target: { type: base.type, id: base.target },
    outcome: 'denied',
    reason,
    agentId: w.agent.agentId,
    stage: w.stage,
    policyRevision: base.policyRevision,
    details: { runId: run.runId, actionId: base.actionId, rule: decision.decidingRuleId ?? null },
  });
  throw new AcpError(reason, message, { status: 403, details: { actionId: base.actionId, rule: decision.decidingRuleId ?? null } });
}

export interface Prepared {
  w: WorkloadContext;
  run: RunItem;
  config: ActiveConfig;
  release: VersionItem;
}

export async function prepare(ctx: AppContext, principal: WorkloadPrincipal, runId: string): Promise<Prepared> {
  const w = await resolveWorkload(ctx, principal);
  const run = await requireOwnRun(ctx, w, runId);
  if (!ACTIVE_RUN_STATES.has(run.status)) throw new AcpError('run_not_running', `run is ${run.status}`, { status: 409 });
  const config = await loadActiveConfig(ctx);
  const releaseV = await eligibleRelease(ctx, w);
  if (releaseV.releaseId !== run.releaseId) throw new AcpError('release_not_active', 'run was registered under a release that is no longer eligible', { status: 403 });
  return { w, run, config, release: releaseV };
}

export function layersFor(p: Prepared) {
  return selectLayers(p.config.policies, { businessUnitId: p.w.agent.businessUnitId, agentId: p.w.agent.agentId, stage: p.w.stage });
}

function commonAttrs(p: Prepared): Attributes {
  return { registered: true, stage: p.w.stage, agentId: p.w.agent.agentId, businessUnitId: p.w.agent.businessUnitId, risk: p.w.agent.risk, accessProfile: p.w.agent.accessProfile };
}

// ---------------- model ----------------

export interface ModelApproval {
  approved: boolean;
  reason?: ReasonCode;
  message?: string;
}

/** Determines whether a catalogue model may be used for inference right now. */
export async function modelApproval(ctx: AppContext, config: ActiveConfig, model: ModelEntry): Promise<ModelApproval> {
  if (!model.enabled) return { approved: false, reason: 'model_disabled', message: 'model is disabled in the catalogue' };
  if (model.provider === 'synthetic-demo') {
    if (config.deployment.inferenceMode !== 'demo') return { approved: false, reason: 'model_not_approved', message: 'synthetic demo model is only available in demo inference mode' };
    return { approved: true };
  }
  if (config.deployment.inferenceMode !== 'live') return { approved: false, reason: 'model_not_approved', message: 'live inference is not enabled (deployment inferenceMode is demo)' };
  if (!config.budgets.confirmedByAdministrator) return { approved: false, reason: 'model_not_approved', message: 'budgets must be confirmed by an administrator before live inference' };
  if (model.pricing.inputMicroUsdPerMillionTokens === null || model.pricing.outputMicroUsdPerMillionTokens === null) {
    return { approved: false, reason: 'price_unknown', message: 'model pricing unknown; budget-controlled inference blocked until configured' };
  }
  const pf = await ctx.store.get('registry', `MODEL#${model.id}`, 'PREFLIGHT');
  if (!pf || pf.ok !== true || pf.modelId !== model.modelId || (pf.inferenceProfileArn ?? null) !== (model.inferenceProfileArn ?? null)) {
    return { approved: false, reason: 'model_preflight_missing', message: 'model has not passed preflight for its configured model ID' };
  }
  return { approved: true };
}

export function estimateCost(model: ModelEntry, inputTokens: number, outputTokens: number): number | null {
  const p = model.pricing;
  if (p.inputMicroUsdPerMillionTokens === null || p.outputMicroUsdPerMillionTokens === null) return null;
  return tokenCostMicroUsd(inputTokens, p.inputMicroUsdPerMillionTokens) + tokenCostMicroUsd(outputTokens, p.outputMicroUsdPerMillionTokens);
}

export function actualCost(model: ModelEntry, u: UsageSummary): { cost: number; incomplete: boolean } {
  const p = model.pricing;
  let incomplete = false;
  let cost = 0;
  const add = (tokens: number, rate: number | null | undefined) => {
    if (!tokens) return;
    if (rate === null || rate === undefined) incomplete = true;
    else cost += tokenCostMicroUsd(tokens, rate);
  };
  add(u.inputTokens, p.inputMicroUsdPerMillionTokens);
  add(u.outputTokens, p.outputMicroUsdPerMillionTokens);
  add(u.cacheReadTokens, p.cacheReadMicroUsdPerMillionTokens);
  add(u.cacheWriteTokens, p.cacheWriteMicroUsdPerMillionTokens);
  return { cost, incomplete };
}

// ---------------- tools ----------------

export function toolAttrs(p: Prepared, tool: ToolEntry | undefined, granted: boolean): Attributes {
  return {
    ...commonAttrs(p),
    toolId: tool?.id,
    toolAdapter: tool?.adapter,
    capability: tool?.capability,
    toolApproved: Boolean(tool?.enabled && granted && tool.stages.includes(p.w.stage)),
    realSideEffect: tool ? adapterHasRealSideEffect(tool.adapter) : true,
  };
}

export async function invokeTool(ctx: AppContext, principal: WorkloadPrincipal, runId: string, toolId: string, req: InvokeToolRequest): Promise<{ status: number; body: unknown }> {
  const key = validateIdempotencyKey(req?.idempotencyKey);
  if (!/^[a-z][a-z0-9-]{0,62}$/.test(toolId)) throw new AcpError('unsupported_tool', 'unsupported tool', { status: 404 });
  if (typeof req.input !== 'object' || req.input === null || Array.isArray(req.input)) throw invalid('input must be an object');
  const pre = await prepare(ctx, principal, runId);
  const scope = `${pre.w.agent.agentId}#${pre.w.stage}#tool#${toolId}#${runId}`;
  return withIdempotency(ctx, scope, key, { toolId, input: req.input }, async () => {
    const p = await prepare(ctx, principal, runId);
    const payloadHash = hashCanonical({ toolId, input: req.input });
    const base = baseAction(ctx, p.w, p.run, 'tool', toolId, payloadHash, p.config.revision, key);
    const tool = p.config.tools.tools.find((t) => t.id === toolId);
    if (!tool) {
      await denyAction(ctx, p.w, p.run, base, 'unsupported_tool', {}, `tool ${toolId} is not supported`).catch((e: AcpError) => {
        throw new AcpError('unsupported_tool', e.message, { status: 404, details: e.details });
      });
    }
    const t = tool!;
    base.capability = t.capability;
    const { card } = await loadCard(ctx, p.w.agent.agentId, p.release.cardRevision, p.release.cardHash);
    const granted = card.toolRefs.includes(toolId);
    if (!granted) return denyAction(ctx, p.w, p.run, base, 'tool_not_granted', {}, `tool ${toolId} is not granted to this agent release`);
    if (!t.stages.includes(p.w.stage)) return denyAction(ctx, p.w, p.run, base, 'tool_unavailable_in_stage', {}, `tool ${toolId} is not available in ${p.w.stage}`);
    const inputIssues = validateToolInput(t.inputSchemaRef, req.input);
    if (inputIssues.length) throw new AcpError('invalid_tool_input', 'tool input failed schema validation', { status: 422, details: { issues: inputIssues } });
    const allowIssue = checkResourceAllowlist(t, req.input);
    if (allowIssue) return denyAction(ctx, p.w, p.run, base, 'resource_not_allowed', {}, allowIssue);
    if (t.adapter === 'ses-email' && !p.config.deployment.sesEnabled) return denyAction(ctx, p.w, p.run, base, 'tool_not_approved', {}, 'real email is not enabled for this installation');
    const decision = evaluate(layersFor(p), 'tool.invoke', toolAttrs(p, t, granted), ctx.clock.now());
    base.matchedRuleIds = decision.matchedRuleIds;
    if (decision.effect === 'deny') return denyAction(ctx, p.w, p.run, base, decision.reason ?? 'policy_denied', decision, `tool invocation denied by ${decision.decidingRuleId ?? 'default deny'}`);
    if (p.run.toolCalls + 1 > p.run.limits.maxToolCalls) return denyAction(ctx, p.w, p.run, base, 'run_limit_exceeded', {}, 'per-run tool call limit reached');

    if (decision.effect === 'require_approval') {
      const action: ActionItem = { ...base, status: 'waiting_approval', decision: 'require_approval', reason: 'approval_required' };
      const approval = await createApproval(ctx, {
        action,
        tool: t,
        input: req.input,
        decision,
        agentName: p.w.agent.name,
        ownerUserIds: [p.w.agent.businessOwnerUserId, p.w.agent.technicalOwnerUserId].filter(Boolean) as string[],
        requester: p.w.principal.sourceArn,
        payloadRetentionDays: p.config.deployment.retention.approvalPayloadDaysAfterClosure,
      });
      await mutateRun(ctx, runId, (r) => ({ ...r, toolCalls: r.toolCalls + 1, interventions: r.interventions + 1 }));
      await recordEvidence(ctx, p.w.agent.agentId, p.w.stage, 'approvals', 'gateway approval request');
      await recordEvidence(ctx, p.w.agent.agentId, p.w.stage, 'tool', 'gateway tool request');
      const body: InvokeToolResponse = { actionId: base.actionId, status: 'waiting_approval', reason: 'approval_required', approvalId: approval.approvalId, statusUrl: `/agent/v1/runs/${runId}/actions/${base.actionId}` };
      return { status: 202, body };
    }

    // allow: authorise dispatch, then execute.
    const action: ActionItem = { ...base, status: 'dispatching', decision: 'allow' };
    await writeAction(ctx, action);
    await mutateRun(ctx, runId, (r) => ({ ...r, toolCalls: r.toolCalls + 1 }));
    await audit(ctx, { actor: { type: 'workload', id: p.w.principal.sourceArn }, action: 'tool.invoke', target: { type: 'tool', id: toolId }, outcome: 'success', reason: 'dispatch_authorised', agentId: p.w.agent.agentId, stage: p.w.stage, policyRevision: p.config.revision, details: { runId, actionId: base.actionId } });
    const result = await dispatchTool(ctx, t, req.input, { runId, actionId: base.actionId, stage: p.w.stage, sesEnabled: p.config.deployment.sesEnabled, idempotencyKey: `${base.actionId}` });
    await recordEvidence(ctx, p.w.agent.agentId, p.w.stage, 'tool', 'gateway tool call');
    const body: InvokeToolResponse = { actionId: base.actionId, status: result.status, result: result.result, reason: result.reason };
    if (result.status === 'outcome_unknown') throw new AcpError('outcome_unknown', 'tool outcome unknown; operator reconciliation required; not retried', { status: 502, details: { actionId: base.actionId } });
    if (result.status === 'failed') throw new AcpError(result.reason ?? 'provider_error', 'tool execution failed', { status: 502, details: { actionId: base.actionId } });
    return { status: 200, body };
  });
}

/** Executes an authorised tool action and records the outcome. Never blindly retried. */
export async function dispatchTool(
  ctx: AppContext,
  tool: ToolEntry,
  input: Record<string, unknown>,
  meta: { runId: string; actionId: string; stage: string; sesEnabled: boolean; idempotencyKey: string },
): Promise<{ status: 'succeeded' | 'failed' | 'outcome_unknown'; result?: unknown; reason?: ReasonCode }> {
  try {
    const out = await executeTool(ctx, tool, input, meta);
    await updateAction(ctx, meta.runId, meta.actionId, (a) => ({ ...a, status: 'succeeded', result: out.result }));
    return { status: 'succeeded', result: out.result };
  } catch (e) {
    if (e instanceof AcpError && e.status < 500) {
      await updateAction(ctx, meta.runId, meta.actionId, (a) => ({ ...a, status: 'failed', reason: e.code }));
      return { status: 'failed', reason: e.code };
    }
    // Ambiguous: the external effect may or may not have happened.
    await updateAction(ctx, meta.runId, meta.actionId, (a) => ({ ...a, status: 'outcome_unknown', reason: 'outcome_unknown' }));
    await audit(ctx, { actor: { type: 'system', id: 'tool-gateway' }, action: 'tool.outcome_unknown', target: { type: 'tool', id: tool.id }, outcome: 'failed', reason: 'outcome_unknown', details: { runId: meta.runId, actionId: meta.actionId } });
    return { status: 'outcome_unknown', reason: 'outcome_unknown' };
  }
}

export async function getActionForWorkload(ctx: AppContext, principal: WorkloadPrincipal, runId: string, actionId: string): Promise<ActionRecord> {
  const w = await resolveWorkload(ctx, principal).catch(async (e) => {
    if (e instanceof AcpError && e.code === 'agent_suspended') return null;
    throw e;
  });
  const run = await getRun(ctx, runId);
  const binding = w?.binding ?? (await (await import('./registry')).getBinding(ctx, principal.accountId, principal.roleName));
  if (!run || !binding || binding.status === 'revoked' || run.agentId !== binding.agentId || run.stage !== binding.stage) throw new AcpError('not_found', 'action not found', { status: 404 });
  const a = await ctx.store.get('runs', `RUN#${runId}`, `ACTION#${actionId}`);
  if (!a) throw new AcpError('not_found', 'action not found', { status: 404 });
  return toActionRecord(a as ActionItem);
}

export function toActionRecord(a: ActionItem): ActionRecord {
  const s = stripKeys(a) as Record<string, unknown>;
  for (const k of ['revision', 'reservationId', 'idempotencyKey', 'businessUnitId']) delete s[k];
  return s as unknown as ActionRecord;
}
