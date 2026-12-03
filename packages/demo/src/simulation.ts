// SPDX-License-Identifier: Apache-2.0
// On-demand, bounded simulation ticks. The browser asks for a tick while visible and playing;
// the server alone decides how much simulated time elapsed (from its own clock, capped, never
// catching up for inactive sessions) and how many events to produce (capped per tick and per
// workspace). A per-workspace lease prevents parallel tabs or retries from running the same
// tick twice; deterministic idempotency keys make any overlap harmless anyway.
import { DEMO_LIMITS, type DemoSpeed, type SimulationStateView } from '@acp/contracts';
import { AcpError, ConditionFailedError, configService, reportingService, invalid, contention, conflict } from '@acp/core';
import { EventLog, loadState, resumeParked, saveState, scheduledAt, startScheduledRun, workloadPrincipal, type SimAgent, type SimState } from './driver';
import type { WorkspaceContext } from './workspace';

export const STEP_VIRTUAL_MS = 5 * 60_000;
const LEASE_MS = 25_000;

export interface SimEnv {
  ctx: WorkspaceContext;
  agents: Map<string, SimAgent>;
  realNow: () => Date;
  limits: typeof DEMO_LIMITS;
}

export function stateView(s: SimState, limits: typeof DEMO_LIMITS): SimulationStateView {
  return {
    virtualNow: s.virtualNow,
    playing: s.playing,
    speed: s.speed,
    lastTickAt: s.lastTickReal,
    eventsGenerated: s.eventsGenerated,
    eventsRemaining: Math.max(0, limits.eventsPerWorkspace - s.eventsGenerated),
    revision: s.revision,
    timeScale: `${s.speed} simulated second(s) per real second`,
  };
}

async function requireState(env: SimEnv): Promise<SimState> {
  const s = await loadState(env.ctx);
  if (!s) throw new AcpError('not_found', 'simulation state missing');
  return s;
}

export async function control(env: SimEnv, body: { action?: string; speed?: number }): Promise<SimState> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const s = await requireState(env);
    const real = env.realNow().toISOString();
    let next: SimState;
    if (body.action === 'play') next = { ...s, playing: s.eventsGenerated < env.limits.eventsPerWorkspace, lastTickReal: real };
    else if (body.action === 'pause') next = { ...s, playing: false, lastTickReal: real };
    else if (body.action === 'speed') {
      if (![1, 5, 20].includes(body.speed as number)) throw invalid('speed must be 1, 5 or 20');
      next = { ...s, speed: body.speed as DemoSpeed, lastTickReal: real };
    } else throw invalid('action must be play, pause or speed');
    try {
      return await saveState(env.ctx, next, s.revision);
    } catch (e) {
      if (!(e instanceof ConditionFailedError)) throw e;
    }
  }
  throw contention('simulation state changed concurrently; retry');
}

export interface TickResult {
  state: SimState;
  events: number;
  busy: boolean;
}

export async function advance(env: SimEnv, mode: 'tick' | 'step'): Promise<TickResult> {
  const s = await requireState(env);
  const real = env.realNow();
  if (mode === 'tick' && !s.playing) return { state: s, events: 0, busy: false };
  if (mode === 'step' && s.playing) throw conflict('pause the simulation before stepping');
  if (s.leaseUntil && s.leaseUntil > real.toISOString()) return { state: s, events: 0, busy: true };
  if (s.eventsGenerated >= env.limits.eventsPerWorkspace) {
    const stopped = await saveState(env.ctx, { ...s, playing: false }, s.revision).catch(() => s);
    return { state: stopped, events: 0, busy: false };
  }
  let leased: SimState;
  try {
    leased = await saveState(env.ctx, { ...s, leaseUntil: new Date(real.getTime() + LEASE_MS).toISOString() }, s.revision);
  } catch (e) {
    if (e instanceof ConditionFailedError) return { state: s, events: 0, busy: true };
    throw e;
  }
  const from = Date.parse(s.virtualNow);
  const names = new Map([...env.agents.values()].map((a) => [a.profile.agentId, a.card.name]));
  const log = new EventLog(env.ctx, env.realNow, names);
  const nextRun = { ...s.nextRun };
  // Until the setup below succeeds, virtual time does not advance. Everything after the lease is
  // taken runs inside try/finally so the lease is always released.
  let cutoff = from;
  let committed: SimState;
  try {
    const elapsedReal = s.lastTickReal ? Math.min(Math.max(0, real.getTime() - Date.parse(s.lastTickReal)), env.limits.maxTickCatchUpSeconds * 1000) : 0;
    const to = mode === 'step' ? from + STEP_VIRTUAL_MS : from + elapsedReal * s.speed;
    const epoch = Date.parse(s.virtualEpoch);
    env.ctx.setVirtualNow(new Date(from));
    const config = await configService.loadActiveConfig(env.ctx);
    const due: Array<{ t: number; agent: SimAgent; k: number }> = [];
    for (const agent of env.agents.values()) {
      let k = nextRun[agent.profile.agentId] ?? 0;
      for (let guard = 0; guard < 500; guard++, k++) {
        const t = scheduledAt(agent, epoch, k);
        const nominal = epoch + (k * 3600_000) / Math.max(agent.profile.cadence.runsPerHour, 1);
        if (nominal > to || agent.profile.cadence.runsPerHour <= 0) break;
        if (t !== null && t > to) break;
        if (t !== null && t > from) due.push({ t, agent, k });
        else if (t !== null && t <= from) continue;
      }
    }
    due.sort((a, b) => a.t - b.t || a.agent.profile.agentId.localeCompare(b.agent.profile.agentId));
    cutoff = to;
    for (const d of due) {
      if (log.events.length >= env.limits.eventsPerTick) {
        cutoff = d.t - 1; // remaining runs happen on the next tick; time does not skip them
        break;
      }
      env.ctx.setVirtualNow(new Date(d.t));
      try {
        await startScheduledRun({ ctx: env.ctx, agent: d.agent, k: d.k, principal: workloadPrincipal(d.agent.profile.agentId), log, policyRevision: config.revision });
      } catch (e) {
        // A refusal for one simulated run never aborts the tick; it is recorded as an event.
        if (!(e instanceof AcpError)) throw e;
        await log.add({ key: `${d.agent.profile.agentId}:${d.k}:error:${e.code}`, agentId: d.agent.profile.agentId, kind: 'action.denied', summary: `Request refused (${e.code.replace(/_/g, ' ')})`, reason: e.code, policyRevision: config.revision });
      }
      nextRun[d.agent.profile.agentId] = d.k + 1;
    }
    env.ctx.setVirtualNow(new Date(cutoff));
    await resumeParked(env.ctx, env.agents, log, config.revision);
    if (log.events.length > 0 || mode === 'step') await reportingService.runAggregation(env.ctx, 2);
  } finally {
    // Always release the lease, committing whatever progress was made.
    const final: SimState = {
      ...leased,
      virtualNow: new Date(Math.max(cutoff, from)).toISOString(),
      lastTickReal: real.toISOString(),
      nextRun,
      eventsGenerated: leased.eventsGenerated + log.events.length,
      leaseUntil: null,
    };
    if (final.eventsGenerated >= env.limits.eventsPerWorkspace) final.playing = false;
    committed = await saveState(env.ctx, final, leased.revision);
  }
  return { state: committed, events: log.events.length, busy: false };
}
