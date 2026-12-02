// SPDX-License-Identifier: Apache-2.0
// Run telemetry records. Registering a run never starts or executes an agent: the
// external workload owns execution, checkpoints, retries and resumption.
import type { CompleteRunRequest, OutcomeRequest, RunRecord, StartRunRequest, StartRunResponse, TelemetryEvent } from '@acp/contracts';
import { evaluate, selectLayers } from '@acp/policy';
import type { AppContext } from '../ports';
import type { WorkloadPrincipal } from '../rbac';
import { AcpError, ConditionFailedError, conflict, invalid } from '../errors';
import { epochSeconds, prefixedId, utcDay } from '../ids';
import { notExists, revisionIs, type Item } from '../store';
import { audit, stripKeys } from './audit';
import { loadActiveConfig } from './config';
import { acquireRunSlot, releaseRunSlot } from './budgets';
import { getBinding, recordEvidence } from './registry';
import { eligibleRelease, resolveWorkload, type WorkloadContext } from './workload';
import { validateIdempotencyKey, withIdempotency } from './idempotency';

export interface RunItem extends Item, RunRecord {
  revision: number;
  businessUnitId: string;
  limits: StartRunResponse['limits'];
  externalRef?: string;
  configRevision: number;
}

export async function getRun(ctx: AppContext, runId: string): Promise<RunItem | undefined> {
  if (!/^run_[0-9a-z]{26}$/.test(runId)) return undefined;
  return (await ctx.store.get('runs', `RUN#${runId}`, 'META')) as RunItem | undefined;
}

/** Loads a run and verifies it belongs to the caller's bound agent and stage (prevents cross-agent IDOR). */
export async function requireOwnRun(ctx: AppContext, w: WorkloadContext, runId: string): Promise<RunItem> {
  const run = await getRun(ctx, runId);
  if (!run || run.agentId !== w.agent.agentId || run.stage !== w.stage) throw new AcpError('run_not_found', 'run not found', { status: 404 });
  return run;
}

export async function mutateRun(ctx: AppContext, runId: string, fn: (r: RunItem) => RunItem | null): Promise<RunItem> {
  for (let attempt = 0; attempt < 10; attempt++) {
    const run = await getRun(ctx, runId);
    if (!run) throw new AcpError('run_not_found', 'run not found', { status: 404 });
    const next = fn(structuredClone(run));
    if (!next) return run;
    next.revision = run.revision + 1;
    try {
      await ctx.store.put('runs', next, revisionIs(run.revision));
      return next;
    } catch (e) {
      if (!(e instanceof ConditionFailedError)) throw e;
    }
  }
  throw new AcpError('conflict', 'run update contention', { status: 409, retryable: true });
}

export async function startRun(ctx: AppContext, principal: WorkloadPrincipal, req: StartRunRequest, requestId?: string): Promise<{ status: number; body: StartRunResponse; replayed: boolean }> {
  const key = validateIdempotencyKey(req?.idempotencyKey);
  if (req.externalRef !== undefined && (typeof req.externalRef !== 'string' || req.externalRef.length > 200)) throw invalid('externalRef must be a string up to 200 characters');
  const w = await resolveWorkload(ctx, principal);
  const scope = `${w.agent.agentId}#${w.stage}#run.start`;
  const res = await withIdempotency(ctx, scope, key, { externalRef: req.externalRef ?? null }, async () => {
    const config = await loadActiveConfig(ctx);
    const release = await eligibleRelease(ctx, w);
    const decision = evaluate(selectLayers(config.policies, { businessUnitId: w.agent.businessUnitId, agentId: w.agent.agentId, stage: w.stage }), 'run.start', {
      registered: true,
      stage: w.stage,
      agentId: w.agent.agentId,
      businessUnitId: w.agent.businessUnitId,
      risk: w.agent.risk,
      accessProfile: w.agent.accessProfile,
    }, ctx.clock.now());
    if (decision.effect !== 'allow') {
      await audit(ctx, { actor: { type: 'workload', id: principal.sourceArn }, action: 'run.start', target: { type: 'agent', id: w.agent.agentId }, outcome: 'denied', reason: decision.reason ?? 'policy_denied', agentId: w.agent.agentId, stage: w.stage, policyRevision: config.revision, requestId });
      throw new AcpError(decision.reason ?? 'policy_denied', `run start denied (${decision.decidingRuleId ?? 'no rule'})`, { status: 403 });
    }
    const now = ctx.clock.now();
    const runId = prefixedId('run', now.getTime());
    await acquireRunSlot(ctx, w.agent.agentId, w.stage, config.budgets.maxConcurrentRunsPerAgentStage, runId);
    const limits = { ...config.budgets.perRun };
    const iso = now.toISOString();
    const run: RunItem = {
      pk: `RUN#${runId}`,
      sk: 'META',
      gsi1pk: `AGENT#${w.agent.agentId}#${w.stage}`,
      gsi1sk: iso,
      gsi2pk: `DAY#${utcDay(now)}`,
      gsi2sk: `RUN#${iso}#${runId}`,
      runId,
      agentId: w.agent.agentId,
      businessUnitId: w.agent.businessUnitId,
      stage: w.stage,
      releaseId: release.releaseId,
      status: 'running',
      startedAt: iso,
      lastHeartbeatAt: iso,
      modelCalls: 0,
      toolCalls: 0,
      totalTokens: 0,
      costMicroUsd: 0,
      costIncomplete: false,
      interventions: 0,
      blockedActions: 0,
      limits,
      externalRef: req.externalRef,
      configRevision: config.revision,
      revision: 1,
      ttl: epochSeconds(now) + config.deployment.retention.runSummaryDays * 86400,
    };
    await ctx.store.put('runs', run, notExists);
    await recordEvidence(ctx, w.agent.agentId, w.stage, 'telemetry', 'SigV4-authenticated run registration');
    const body: StartRunResponse = { runId, agentId: w.agent.agentId, stage: w.stage, releaseId: release.releaseId, limits };
    return { status: 201, body };
  });
  return res as { status: number; body: StartRunResponse; replayed: boolean };
}

export async function heartbeat(ctx: AppContext, principal: WorkloadPrincipal, runId: string, events: TelemetryEvent[] = []): Promise<{ accepted: number }> {
  const w = await resolveWorkload(ctx, principal);
  const run = await requireOwnRun(ctx, w, runId);
  if (!Array.isArray(events) || events.length > 50) throw invalid('events must be an array of at most 50 items');
  for (const e of events) {
    if (typeof e?.eventId !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(e.eventId)) throw invalid('eventId must be 1-100 safe characters');
    if (!['heartbeat', 'step', 'note'].includes(e.type)) throw invalid('unsupported telemetry event type');
    if (e.attributes && Object.keys(e.attributes).length > 20) throw invalid('at most 20 attributes per event');
  }
  if (run.status === 'running') {
    await mutateRun(ctx, runId, (r) => (r.status === 'running' ? { ...r, lastHeartbeatAt: ctx.clock.now().toISOString() } : null));
  }
  for (const e of events) {
    const msg = { type: 'telemetry.event' as const, id: `${runId}:${e.eventId}`, payload: { runId, agentId: run.agentId, stage: run.stage, event: sanitiseEvent(e) } };
    if (ctx.queue) await ctx.queue.publish('telemetry', msg);
    else await ingestTelemetryEvent(ctx, msg.payload as never);
  }
  return { accepted: events.length };
}

function sanitiseEvent(e: TelemetryEvent): TelemetryEvent {
  const attributes: Record<string, string | number | boolean> = {};
  for (const [k, v] of Object.entries(e.attributes ?? {})) {
    if (!/^[A-Za-z0-9_.-]{1,64}$/.test(k)) continue;
    if (typeof v === 'string') attributes[k] = v.slice(0, 256);
    else if (typeof v === 'number' || typeof v === 'boolean') attributes[k] = v;
  }
  return { eventId: e.eventId, type: e.type, at: typeof e.at === 'string' ? e.at.slice(0, 40) : '', attributes };
}

/** Telemetry consumer: idempotent on (runId, eventId); duplicate deliveries are no-ops. */
export async function ingestTelemetryEvent(ctx: AppContext, payload: { runId: string; agentId: string; stage: string; event: TelemetryEvent }): Promise<'stored' | 'duplicate'> {
  try {
    await ctx.store.put(
      'runs',
      { pk: `RUN#${payload.runId}`, sk: `EVENT#${payload.event.eventId}`, ...payload.event, selfReported: true, receivedAt: ctx.clock.now().toISOString(), ttl: epochSeconds(ctx.clock.now()) + 90 * 86400 },
      notExists,
    );
    return 'stored';
  } catch (e) {
    if (e instanceof ConditionFailedError) return 'duplicate';
    throw e;
  }
}

export async function completeRun(ctx: AppContext, principal: WorkloadPrincipal, runId: string, req: CompleteRunRequest): Promise<RunRecord> {
  if (!['succeeded', 'failed', 'cancelled'].includes(req?.technicalStatus)) throw invalid('technicalStatus must be succeeded, failed or cancelled');
  if (req.functionalStatus !== undefined && !['passed', 'failed', 'unknown'].includes(req.functionalStatus)) throw invalid('invalid functionalStatus');
  let w: WorkloadContext | null = null;
  try {
    w = await resolveWorkload(ctx, principal);
  } catch (e) {
    // A suspended agent may still report completion of already-running work.
    if (!(e instanceof AcpError && e.code === 'agent_suspended')) throw e;
  }
  let run: RunItem | undefined;
  if (w) run = await requireOwnRun(ctx, w, runId);
  else {
    const b = await getBinding(ctx, principal.accountId, principal.roleName);
    run = await getRun(ctx, runId);
    if (!b || b.status === 'revoked' || !run || run.agentId !== b.agentId || run.stage !== b.stage) throw new AcpError('run_not_found', 'run not found', { status: 404 });
  }
  if (run.status !== 'running' && run.status !== 'unknown') {
    if (run.selfReportedStatus === req.technicalStatus) return stripKeys(run) as unknown as RunRecord;
    throw conflict(`run already ${run.status}`);
  }
  const next = await mutateRun(ctx, runId, (r) =>
    r.status === 'running' || r.status === 'unknown'
      ? { ...r, status: req.technicalStatus, selfReportedStatus: req.technicalStatus, functionalStatus: req.functionalStatus, completedAt: ctx.clock.now().toISOString() }
      : null,
  );
  await releaseRunSlot(ctx, run.agentId, run.stage, runId);
  return stripKeys(next) as unknown as RunRecord;
}

export async function reportOutcome(ctx: AppContext, principal: WorkloadPrincipal, runId: string, req: OutcomeRequest): Promise<{ status: number; body: unknown }> {
  if (typeof req?.outcomeId !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(req.outcomeId)) throw invalid('outcomeId must be 1-100 safe characters');
  if (typeof req.type !== 'string' || !/^[a-z][a-z0-9_]{0,62}$/.test(req.type)) throw invalid('type must be a snake_case identifier');
  if (typeof req.success !== 'boolean') throw invalid('success must be boolean');
  const w = await resolveWorkload(ctx, principal);
  const run = await requireOwnRun(ctx, w, runId);
  const now = ctx.clock.now();
  const item = {
    pk: `RUN#${runId}`,
    sk: `OUTCOME#${req.outcomeId}`,
    gsi2pk: `DAY#${utcDay(now)}`,
    gsi2sk: `OUTCOME#${now.toISOString()}#${runId}#${req.outcomeId}`,
    runId,
    agentId: run.agentId,
    stage: run.stage,
    businessUnitId: run.businessUnitId,
    outcomeId: req.outcomeId,
    type: req.type,
    success: req.success,
    value: typeof req.value === 'number' && Number.isFinite(req.value) ? req.value : undefined,
    unit: typeof req.unit === 'string' ? req.unit.slice(0, 30) : undefined,
    source: 'self_reported',
    reportedAt: now.toISOString(),
  };
  try {
    await ctx.store.put('runs', item, notExists);
    return { status: 201, body: stripKeys(item) };
  } catch (e) {
    if (!(e instanceof ConditionFailedError)) throw e;
    const existing = await ctx.store.get('runs', `RUN#${runId}`, `OUTCOME#${req.outcomeId}`);
    if (existing && existing.success === req.success && existing.type === req.type) return { status: 200, body: stripKeys(existing) };
    throw new AcpError('idempotency_conflict', 'outcome already reported with different content', { status: 409 });
  }
}

/** Marks runs without heartbeats as unknown. ACP never asserts the external process stopped. */
export async function markStaleRuns(ctx: AppContext, staleMinutes: number): Promise<number> {
  const now = ctx.clock.now();
  const cutoff = new Date(now.getTime() - staleMinutes * 60000).toISOString();
  let marked = 0;
  const { queryAll } = await import('../store');
  for (let i = 0; i < 3; i++) {
    const day = utcDay(new Date(now.getTime() - i * 86400000));
    const runs = (await queryAll(ctx.store, 'runs', { index: 'gsi2', pk: `DAY#${day}`, skPrefix: 'RUN#' }, 20000)) as RunItem[];
    for (const r of runs) {
      if (r.status !== 'running' || r.lastHeartbeatAt > cutoff) continue;
      await mutateRun(ctx, r.runId, (x) => (x.status === 'running' && x.lastHeartbeatAt <= cutoff ? { ...x, status: 'unknown' } : null));
      await releaseRunSlot(ctx, r.agentId, r.stage, r.runId);
      marked++;
    }
  }
  return marked;
}

export function toRunRecord(r: RunItem): RunRecord {
  const s = stripKeys(r) as Record<string, unknown>;
  delete s.limits;
  delete s.configRevision;
  delete s.revision;
  return s as unknown as RunRecord;
}
