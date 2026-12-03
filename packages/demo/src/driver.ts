// SPDX-License-Identifier: Apache-2.0
// External synthetic scenario driver. It is NOT an agent runner: it executes no code, prompts
// or workflows. For each simulated agent it produces the same controlled requests a real
// external workload would send (run start, model calls, tool calls, completion, outcomes)
// through the real ACP services, so current policy, suspension, budgets and approvals decide
// every action. Denied actions never produce success events. All randomness is seeded and all
// requests carry deterministic idempotency keys, so retries and parallel ticks cannot
// duplicate charges or outcomes.
import type { AgentCardDocument, DemoEvent, ScenarioProfileDocument } from '@acp/contracts';
import { AcpError, ConditionFailedError, configService, gatewayService, modelPermitService, notExists, queryAll, runService, type AppContext, type WorkloadPrincipal } from '@acp/core';
import { between, chance, hash32, rng } from './rng';
import { DEMO_ACCOUNT } from './workspace';

export interface SimAgent {
  profile: ScenarioProfileDocument;
  card: AgentCardDocument;
}

export interface SimState {
  virtualNow: string;
  virtualEpoch: string;
  playing: boolean;
  speed: 1 | 5 | 20;
  lastTickReal: string | null;
  eventsGenerated: number;
  /** Next scheduled run index per agent (runs < index have been started or skipped). */
  nextRun: Record<string, number>;
  revision: number;
  leaseUntil?: string | null;
}

export const workloadRoleName = (agentId: string) => `${agentId}-prod`.slice(0, 64);
export const workloadRoleArn = (agentId: string) => `arn:aws:iam::${DEMO_ACCOUNT}:role/acp/demo/workloads/${workloadRoleName(agentId)}`;
export const workloadRoleId = (agentId: string) => `AROADEMO${hash32('role', agentId).toString(16).toUpperCase().padStart(12, '0')}`;
export const workloadPrincipal = (agentId: string): WorkloadPrincipal => ({
  kind: 'workload',
  partition: 'aws',
  accountId: DEMO_ACCOUNT,
  roleName: workloadRoleName(agentId),
  roleId: workloadRoleId(agentId),
  sourceArn: `arn:aws:sts::${DEMO_ACCOUNT}:assumed-role/${workloadRoleName(agentId)}/simulated`,
});

// ---------------- state and event feed ----------------

export async function loadState(ctx: AppContext): Promise<SimState | undefined> {
  return (await ctx.store.get('registry', 'SIM#STATE', 'META')) as unknown as SimState | undefined;
}

export async function saveState(ctx: AppContext, next: SimState, expectedRevision: number): Promise<SimState> {
  const item = { pk: 'SIM#STATE', sk: 'META', ...next, revision: expectedRevision + 1 };
  await ctx.store.put('registry', item as never, expectedRevision === 0 ? notExists : { op: 'eq', attr: 'revision', value: expectedRevision });
  return item as unknown as SimState;
}

export class EventLog {
  readonly events: DemoEvent[] = [];
  private seq = 0;
  constructor(private readonly ctx: AppContext, private readonly realNow: () => Date, private readonly names: Map<string, string>) {}
  async add(e: Omit<DemoEvent, 'eventId' | 'virtualAt' | 'realAt' | 'agentName'> & { key: string }): Promise<void> {
    const virtualAt = this.ctx.clock.now().toISOString();
    const eventId = `${e.key}`.slice(0, 200);
    const { key: _key, ...rest } = e;
    const ev: DemoEvent = { ...rest, eventId, virtualAt, realAt: this.realNow().toISOString(), agentName: this.names.get(e.agentId) ?? e.agentId };
    try {
      // Deterministic event IDs: a retried or parallel tick cannot record the same event twice.
      await this.ctx.store.transact([
        { type: 'put', table: 'runs', item: { pk: `SIMEVENTKEY#${eventId}`, sk: 'META' }, condition: notExists },
        { type: 'put', table: 'runs', item: { pk: 'SIMEVENT', sk: `${virtualAt}#${String(this.seq++).padStart(4, '0')}#${eventId}`, ...ev }, condition: notExists },
      ]);
      this.events.push(ev);
    } catch (err) {
      if (!(err instanceof ConditionFailedError)) throw err;
    }
  }
}

export async function listEvents(ctx: AppContext, limit = 50, after?: string): Promise<DemoEvent[]> {
  const page = await ctx.store.query('runs', { pk: 'SIMEVENT', descending: true, limit: Math.min(Math.max(limit, 1), 200), ...(after ? { skFrom: after } : {}) });
  return page.items.map((i) => {
    const { pk: _p, sk: _s, gsi1pk: _g, gsi1sk: _h, ttl: _t, ...rest } = i;
    return rest as unknown as DemoEvent;
  });
}

// ---------------- scheduling ----------------

/** Virtual start time of run k for an agent (deterministic, jittered, honouring active hours). */
export function scheduledAt(agent: SimAgent, epoch: number, k: number): number | null {
  const r = agent.profile.cadence.runsPerHour;
  if (r <= 0) return null;
  const jitter = rng(hash32(agent.profile.seed, 'jitter', k))() * 0.9;
  const t = epoch + ((k + jitter) * 3600_000) / r;
  const hours = agent.profile.cadence.activeHoursUtc;
  if (hours) {
    const h = new Date(t).getUTCHours();
    const [start, end] = hours as [number, number];
    const inside = start <= end ? h >= start && h < end : h >= start || h < end;
    if (!inside) return null;
  }
  return t;
}

// ---------------- run execution ----------------

interface RunContext {
  ctx: AppContext;
  agent: SimAgent;
  k: number;
  principal: WorkloadPrincipal;
  log: EventLog;
  policyRevision: number;
}

const reasonOf = (e: unknown): string => (e instanceof AcpError ? e.code : 'internal_error');


function toolInput(agent: SimAgent, toolId: string, k: number, adapter: string): Record<string, unknown> {
  const id = `${agent.profile.agentId}-${k}`;
  if (adapter === 'synthetic-read' || adapter === 'synthetic-write') {
    return { recordType: toolId.replace(/[^a-z0-9_]/g, '_').slice(0, 40), recordId: id, ...(adapter === 'synthetic-write' ? { fields: { status: 'updated-by-simulated-agent', run: k } } : {}) };
  }
  if (adapter === 'fixture-read') return { resourceId: 'inv-1001' };
  return { recipient: `contact-${k % 50}@example.org`, subject: `${agent.card.name}: item ${id}`, body: `Fictional message prepared by a simulated agent for item ${id}. No real email is sent.` };
}

async function finish(rc: RunContext, runId: string, outcome: 'success' | 'failure' | 'escalated' | 'failed', reason?: string): Promise<void> {
  const { ctx, agent, k, principal, log } = rc;
  const r = rng(hash32(agent.profile.seed, 'outcome', k));
  const technicalOk = outcome !== 'failed' && chance(r, agent.profile.probabilities.technical);
  const functionalOk = technicalOk && outcome !== 'escalated' && chance(r, agent.profile.probabilities.functional);
  try {
    await runService.completeRun(ctx, principal, runId, { technicalStatus: technicalOk ? 'succeeded' : 'failed', functionalStatus: technicalOk ? (functionalOk ? 'passed' : 'failed') : 'unknown' });
  } catch (e) {
    if (!(e instanceof AcpError && (e.code === 'conflict' || e.code === 'run_not_found'))) throw e;
    return; // already completed by a previous tick
  }
  const businessOk = functionalOk && outcome === 'success' && chance(r, agent.profile.probabilities.business);
  if (technicalOk) {
    await runService.reportOutcome(ctx, principal, runId, { outcomeId: `sim-${k}`, type: agent.profile.outcome.type, success: businessOk, value: businessOk ? (agent.profile.outcome.valuePerSuccessMicroUsd ?? 0) / 1_000_000 : 0, unit: agent.profile.outcome.unit.slice(0, 30) }).catch((e) => {
      // A suspended or retired agent may finish local work but ACP refuses further reports.
      if (!(e instanceof AcpError && ['idempotency_conflict', 'agent_suspended', 'agent_retired', 'binding_revoked'].includes(e.code))) throw e;
    });
  }
  await log.add({
    key: `${agent.profile.agentId}:${k}:done`,
    agentId: agent.profile.agentId,
    kind: technicalOk ? (businessOk ? 'outcome.success' : 'run.completed') : 'run.failed',
    summary: technicalOk
      ? businessOk
        ? `Completed: ${agent.profile.outcome.type.replace(/_/g, ' ')} achieved`
        : outcome === 'escalated'
          ? 'Completed with escalation to a human (no automated outcome)'
          : 'Completed without the target business outcome'
      : `Run failed${reason ? ` (${reason.replace(/_/g, ' ')})` : ''}`,
    reason,
    runId,
    policyRevision: rc.policyRevision,
  });
}

async function invokeModels(rc: RunContext, runId: string): Promise<'ok' | string> {
  const { ctx, agent, k, principal, log } = rc;
  const r = rng(hash32(agent.profile.seed, 'model', k));
  const calls = between(r, agent.profile.modelCallsPerRun);
  for (let i = 0; i < calls; i++) {
    const input = between(r, agent.profile.tokens.input);
    const output = between(r, agent.profile.tokens.output);
    const models = [agent.profile.model.primary, ...(agent.profile.model.allowFallback && agent.profile.model.fallback ? [agent.profile.model.fallback] : [])];
    let done = false;
    let lastReason = 'policy_denied';
    for (const [mi, model] of models.entries()) {
      try {
        // Ask permission, then (as a real agent would) call the model itself and report usage. The simulated
        // agent's "call" is synthetic: no model exists in the demo.
        const permit = (await modelPermitService.requestModelPermit(ctx, principal, runId, {
          model,
          maxInputTokens: input,
          maxOutputTokens: output,
          idempotencyKey: `sim:${agent.profile.agentId}:${k}:model:${i}:${model}`,
        })) as { body: { permitId: string } };
        await modelPermitService.reportModelUsage(ctx, principal, runId, permit.body.permitId, { status: 'succeeded', inputTokens: input, outputTokens: output, latencyMs: 200 + (hash32(agent.profile.seed, 'latency', k * 100 + i) % 1800) });
        if (mi > 0) await log.add({ key: `${agent.profile.agentId}:${k}:fallback:${i}`, agentId: agent.profile.agentId, kind: 'model.fallback', summary: `Primary model denied; used preconfigured fallback ${model}`, runId, policyRevision: rc.policyRevision });
        done = true;
        break;
      } catch (e) {
        lastReason = reasonOf(e);
        const kind = lastReason === 'budget_exceeded' ? 'budget.denied' : 'action.denied';
        await log.add({ key: `${agent.profile.agentId}:${k}:model:${i}:${model}:denied`, agentId: agent.profile.agentId, kind, summary: `Model ${model} ${lastReason === 'budget_exceeded' ? 'blocked: budget reservation would exceed the limit' : `denied (${lastReason.replace(/_/g, ' ')})`}`, reason: lastReason, runId, policyRevision: rc.policyRevision });
        if (lastReason === 'budget_exceeded' || lastReason === 'agent_suspended') break;
      }
    }
    if (!done) return lastReason;
  }
  return 'ok';
}

/** Executes steps from `fromStep`; parks the run when a step waits for human approval. */
async function runSteps(rc: RunContext, runId: string, fromStep: number): Promise<void> {
  const { ctx, agent, k, principal, log } = rc;
  const config = await configService.loadActiveConfig(ctx);
  for (let i = fromStep; i < agent.profile.steps.length; i++) {
    const step = agent.profile.steps[i]!;
    const tool = config.tools.tools.find((t) => t.id === step.toolId);
    try {
      const res = (await gatewayService.invokeTool(ctx, principal, runId, step.toolId, { input: toolInput(agent, step.toolId, k, tool?.adapter ?? 'synthetic-read'), idempotencyKey: `sim:${agent.profile.agentId}:${k}:step:${i}` })) as { status: number; body: { status: string; actionId: string; approvalId?: string } };
      if (res.body.status === 'waiting_approval') {
        await ctx.store.put('registry', { pk: 'SIM#PARKED', sk: `${agent.profile.agentId}#${String(k).padStart(8, '0')}`, agentId: agent.profile.agentId, k, runId, step: i, actionId: res.body.actionId, approvalId: res.body.approvalId, parkedAt: ctx.clock.now().toISOString() });
        await log.add({ key: `${agent.profile.agentId}:${k}:step:${i}:waiting`, agentId: agent.profile.agentId, kind: 'action.waiting_approval', summary: `${step.toolId}: exact request queued for human approval; nothing sent yet`, runId, policyRevision: rc.policyRevision });
        return;
      }
      if (i === 0 || tool?.capability !== 'read_only') {
        await log.add({ key: `${agent.profile.agentId}:${k}:step:${i}:ok`, agentId: agent.profile.agentId, kind: 'action.allowed', summary: `${step.toolId}: ${tool?.capability === 'read_only' ? 'read' : 'action'} permitted (synthetic, workspace-local)`, runId, policyRevision: rc.policyRevision });
      }
    } catch (e) {
      const reason = reasonOf(e);
      await log.add({ key: `${agent.profile.agentId}:${k}:step:${i}:denied`, agentId: agent.profile.agentId, kind: 'action.denied', summary: `${step.toolId} denied (${reason.replace(/_/g, ' ')})${step.onDeny === 'skip' ? '; step skipped' : step.onDeny === 'escalate' ? '; escalated to a human' : '; run cannot continue'}`, reason, runId, policyRevision: rc.policyRevision });
      if (reason === 'agent_suspended') return; // the external process may continue locally; ACP simply refuses
      if (step.onDeny === 'skip') continue;
      return finish(rc, runId, step.onDeny === 'escalate' ? 'escalated' : 'failed', reason);
    }
  }
  return finish(rc, runId, 'success');
}

export async function startScheduledRun(rc: RunContext): Promise<void> {
  const { ctx, agent, k, principal, log } = rc;
  let runId: string;
  try {
    const res = await runService.startRun(ctx, principal, { idempotencyKey: `sim:${agent.profile.agentId}:${k}:run` });
    runId = res.body.runId;
    if (res.replayed) return; // a previous tick already handled this run
  } catch (e) {
    const reason = reasonOf(e);
    await log.add({ key: `${agent.profile.agentId}:${k}:start:denied`, agentId: agent.profile.agentId, kind: 'action.denied', summary: `New run refused (${reason.replace(/_/g, ' ')})`, reason, policyRevision: rc.policyRevision });
    return;
  }
  await log.add({ key: `${agent.profile.agentId}:${k}:start`, agentId: agent.profile.agentId, kind: 'run.started', summary: 'Run started', runId, policyRevision: rc.policyRevision });
  const m = await invokeModels(rc, runId);
  if (m !== 'ok') return m === 'agent_suspended' ? undefined : finish(rc, runId, 'failed', m);
  return runSteps(rc, runId, 0);
}

/** Resumes parked runs whose approval was decided (exactly once: the park record is deleted conditionally). */
export async function resumeParked(ctx: AppContext, agents: Map<string, SimAgent>, log: EventLog, policyRevision: number): Promise<number> {
  const parked = await queryAll(ctx.store, 'registry', { pk: 'SIM#PARKED' }, 500);
  let resumed = 0;
  for (const p of parked) {
    const agent = agents.get(p.agentId as string);
    if (!agent) continue;
    const delay = (agent.profile.humanReviewDelayMinutes ?? 0) * 60_000;
    if (Date.parse(p.parkedAt as string) + delay > ctx.clock.now().getTime()) continue;
    const principal = workloadPrincipal(agent.profile.agentId);
    let status: string;
    try {
      status = (await gatewayService.getActionForWorkload(ctx, principal, p.runId as string, p.actionId as string)).status;
    } catch {
      continue;
    }
    if (status === 'waiting_approval' || status === 'dispatching') continue;
    try {
      await ctx.store.delete('registry', 'SIM#PARKED', p.sk, { op: 'exists' });
    } catch (e) {
      if (e instanceof ConditionFailedError) continue; // another tick resumed it
      throw e;
    }
    resumed++;
    const rc: RunContext = { ctx, agent, k: p.k as number, principal, log, policyRevision };
    try {
    if (status === 'succeeded') {
      await log.add({ key: `${agent.profile.agentId}:${p.k}:step:${p.step}:dispatched`, agentId: agent.profile.agentId, kind: 'action.approved_dispatch', summary: 'Approved request rechecked against current policy and dispatched once (simulated send)', runId: p.runId as string, policyRevision });
      await runSteps(rc, p.runId as string, (p.step as number) + 1);
    } else {
      await log.add({ key: `${agent.profile.agentId}:${p.k}:step:${p.step}:${status}`, agentId: agent.profile.agentId, kind: 'action.rejected', summary: `Request ${status.replace(/_/g, ' ')}: nothing was sent`, reason: status, runId: p.runId as string, policyRevision });
      await finish(rc, p.runId as string, 'escalated', status);
    }
    } catch (e) {
      if (!(e instanceof AcpError)) throw e;
      await log.add({ key: `${agent.profile.agentId}:${p.k}:resume:${e.code}`, agentId: agent.profile.agentId, kind: 'action.denied', summary: `Resumed run refused (${e.code.replace(/_/g, ' ')})`, reason: e.code, runId: p.runId as string, policyRevision });
    }
  }
  return resumed;
}
