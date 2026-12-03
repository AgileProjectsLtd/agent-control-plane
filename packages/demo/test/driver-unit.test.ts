// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { ConditionFailedError, InMemoryBlobStore, InMemoryTableStore, silentLogger, type TransactOp } from '@acp/core';
import {
  EventLog,
  between,
  chance,
  hash32,
  listEvents,
  resumeParked,
  rng,
  saveState,
  scheduledAt,
  scopePrefix,
  simAgents,
  workloadPrincipal,
  workloadRoleArn,
  workloadRoleId,
  workloadRoleName,
  workspaceContext,
  type SimAgent,
} from '../src/index';
import { content } from './helpers';

const EPOCH = Date.parse('2026-11-02T00:00:00Z');
const agent = (cadence: { runsPerHour: number; activeHoursUtc?: number[] }, seed = 7): SimAgent =>
  ({ profile: { agentId: 'a', seed, cadence }, card: { id: 'a', name: 'A' } }) as unknown as SimAgent;

function bareCtx(store = new InMemoryTableStore()) {
  return workspaceContext({ store, blobs: new InMemoryBlobStore(), log: silentLogger, prefix: scopePrefix('d'.repeat(24), 1), virtualNow: new Date(EPOCH), people: [], release: { version: 't', sourceCommit: null } });
}

describe('rng helpers', () => {
  it('is deterministic per seed and within [0, 1)', () => {
    const a = rng(42);
    const b = rng(42);
    const xs = Array.from({ length: 50 }, () => a());
    expect(xs).toEqual(Array.from({ length: 50 }, () => b()));
    expect(xs.every((x) => x >= 0 && x < 1)).toBe(true);
    expect(rng(43)()).not.toBe(rng(42)());
  });

  it('hashes parts stably and distinguishes separators', () => {
    expect(hash32('a', 1)).toBe(hash32('a', 1));
    expect(hash32('a|1')).toBe(hash32('a', 1));
    expect(hash32('a', 2)).not.toBe(hash32('a', 1));
    expect(hash32()).toBe(0x811c9dc5);
  });

  it('draws inclusive ranges and percentages', () => {
    expect(between(() => 0, [3, 9])).toBe(3);
    expect(between(() => 0.999999, [3, 9])).toBe(9);
    expect(between(() => 0.5, [4, 4])).toBe(4);
    expect(chance(() => 0.5, 50)).toBe(false);
    expect(chance(() => 0.49, 50)).toBe(true);
    expect(chance(() => 0, 0)).toBe(false);
  });
});

describe('workload identity helpers', () => {
  it('derives stable simulated identities in the demo account', () => {
    expect(workloadRoleName('x'.repeat(70))).toHaveLength(64);
    expect(workloadRoleArn('inv')).toBe('arn:aws:iam::000000000000:role/acp/demo/workloads/inv-prod');
    expect(workloadRoleId('inv')).toMatch(/^AROADEMO[0-9A-F]{12}$/);
    expect(workloadPrincipal('inv')).toMatchObject({ kind: 'workload', accountId: '000000000000', roleName: 'inv-prod', roleId: workloadRoleId('inv'), sourceArn: 'arn:aws:sts::000000000000:assumed-role/inv-prod/simulated' });
  });
});

describe('scheduledAt', () => {
  it('returns null for agents that never run', () => {
    expect(scheduledAt(agent({ runsPerHour: 0 }), EPOCH, 0)).toBeNull();
    expect(scheduledAt(agent({ runsPerHour: -1 }), EPOCH, 3)).toBeNull();
  });

  it('jitters each run within the first 90% of its slot, deterministically', () => {
    const a = agent({ runsPerHour: 4 });
    for (let k = 0; k < 20; k++) {
      const t = scheduledAt(a, EPOCH, k)!;
      const slot = EPOCH + k * 15 * 60_000;
      expect(t).toBeGreaterThanOrEqual(slot);
      expect(t).toBeLessThan(slot + 0.9 * 15 * 60_000);
      expect(scheduledAt(a, EPOCH, k)).toBe(t);
    }
    expect(scheduledAt(agent({ runsPerHour: 4 }, 8), EPOCH, 1)).not.toBe(scheduledAt(a, EPOCH, 1));
  });

  it('honours active hours, including windows that wrap past midnight', () => {
    const day = agent({ runsPerHour: 1, activeHoursUtc: [8, 20] });
    const night = agent({ runsPerHour: 1, activeHoursUtc: [22, 6] });
    const hourOf = (t: number | null) => (t === null ? null : new Date(t).getUTCHours());
    for (let k = 0; k < 24; k++) {
      const d = hourOf(scheduledAt(day, EPOCH, k));
      const n = hourOf(scheduledAt(night, EPOCH, k));
      expect(d === null ? !(k >= 8 && k < 20) : d >= 8 && d < 20).toBe(true);
      expect(n === null ? !(k >= 22 || k < 6) : n >= 22 || n < 6).toBe(true);
    }
  });
});

describe('EventLog and listEvents', () => {
  it('records each key once and lists newest first without storage attributes', async () => {
    const ctx = bareCtx();
    const log = new EventLog(ctx, () => new Date('2026-12-02T10:00:00Z'), new Map([['a', 'Agent A']]));
    await log.add({ key: 'k1', agentId: 'a', kind: 'run.started', summary: 'one' });
    ctx.setVirtualNow(new Date(EPOCH + 1000));
    await log.add({ key: 'k2', agentId: 'unknown-agent', kind: 'run.started', summary: 'two' });
    await log.add({ key: 'k1', agentId: 'a', kind: 'run.started', summary: 'duplicate' });
    expect(log.events.map((e) => e.eventId)).toEqual(['k1', 'k2']);
    const list = await listEvents(ctx);
    expect(list.map((e) => [e.eventId, e.agentName])).toEqual([
      ['k2', 'unknown-agent'],
      ['k1', 'Agent A'],
    ]);
    expect(list[0]).not.toHaveProperty('pk');
    expect(list[0]).not.toHaveProperty('sk');
    expect(list[0]).toMatchObject({ virtualAt: new Date(EPOCH + 1000).toISOString(), realAt: '2026-12-02T10:00:00.000Z' });
  });

  it('truncates long event ids and clamps list limits', async () => {
    const ctx = bareCtx();
    const log = new EventLog(ctx, () => new Date(EPOCH), new Map());
    for (let i = 0; i < 3; i++) await log.add({ key: `${'x'.repeat(250)}${i}`, agentId: 'a', kind: 'run.started', summary: String(i) });
    // Keys differing only after 200 characters collapse into one event.
    expect(log.events).toHaveLength(1);
    expect(log.events[0]!.eventId).toHaveLength(200);
    await log.add({ key: 'y', agentId: 'a', kind: 'run.started', summary: 'y' });
    expect(await listEvents(ctx, 0)).toHaveLength(1);
    expect(await listEvents(ctx, -5)).toHaveLength(1);
    expect(await listEvents(ctx, 10_000)).toHaveLength(2);
  });

  it('propagates storage failures other than duplicates', async () => {
    class Broken extends InMemoryTableStore {
      override async transact(_ops: TransactOp[]): Promise<void> {
        throw new RangeError('no space');
      }
    }
    const log = new EventLog(bareCtx(new Broken()), () => new Date(EPOCH), new Map());
    await expect(log.add({ key: 'k', agentId: 'a', kind: 'run.started', summary: 's' })).rejects.toThrow('no space');
    class Dup extends InMemoryTableStore {
      override async transact(): Promise<void> {
        throw new ConditionFailedError(0);
      }
    }
    const dup = new EventLog(bareCtx(new Dup()), () => new Date(EPOCH), new Map());
    await dup.add({ key: 'k', agentId: 'a', kind: 'run.started', summary: 's' });
    expect(dup.events).toEqual([]);
  });
});

describe('state persistence', () => {
  it('creates once and then requires the expected revision', async () => {
    const ctx = bareCtx();
    const s = { virtualNow: 'x', virtualEpoch: 'x', playing: false, speed: 1 as const, lastTickReal: null, eventsGenerated: 0, nextRun: {}, revision: 0 };
    const first = await saveState(ctx, s, 0);
    expect(first.revision).toBe(1);
    await expect(saveState(ctx, s, 0)).rejects.toBeInstanceOf(ConditionFailedError);
    await expect(saveState(ctx, s, 5)).rejects.toBeInstanceOf(ConditionFailedError);
    expect((await saveState(ctx, first, 1)).revision).toBe(2);
  });
});

describe('resumeParked', () => {
  it('skips parked runs of unknown agents, runs still in human review and actions it cannot read', async () => {
    const ctx = bareCtx();
    const agents = simAgents(content());
    const [id] = [...agents.entries()].find(([, a]) => (a.profile.humanReviewDelayMinutes ?? 0) > 0)!;
    const now = ctx.clock.now().toISOString();
    await ctx.store.put('registry', { pk: 'SIM#PARKED', sk: 'ghost#00000001', agentId: 'ghost', k: 1, runId: 'run_x', step: 0, actionId: 'act_x', parkedAt: now });
    await ctx.store.put('registry', { pk: 'SIM#PARKED', sk: `${id}#00000002`, agentId: id, k: 2, runId: 'run_missing', step: 0, actionId: 'act_missing', parkedAt: '2000-01-01T00:00:00Z' });
    const log = new EventLog(ctx, () => new Date(EPOCH), new Map());
    expect(await resumeParked(ctx, agents, log, 1)).toBe(0);
    expect(log.events).toEqual([]);
    // Nothing was consumed: both records are still parked.
    expect((await ctx.store.query('registry', { pk: 'SIM#PARKED' })).items).toHaveLength(2);
    // Parked just now: still inside the agent's human review delay, so it is not even looked up.
    await ctx.store.put('registry', { pk: 'SIM#PARKED', sk: `${id}#00000003`, agentId: id, k: 3, runId: 'run_y', step: 0, actionId: 'act_y', parkedAt: now });
    expect(await resumeParked(ctx, agents, log, 1)).toBe(0);
    expect((await ctx.store.query('registry', { pk: 'SIM#PARKED' })).items).toHaveLength(3);
  });
});

describe('simAgents', () => {
  it('pairs every profile with its card and skips profiles without one', () => {
    const c = content();
    expect(simAgents(c).size).toBe(c.profiles.length);
    const orphan = { ...c, profiles: [...c.profiles, { ...c.profiles[0]!, agentId: 'orphan-agent' }] };
    expect(simAgents(orphan).has('orphan-agent')).toBe(false);
  });

  it('applies candidate profile overrides only once the candidate version is active', () => {
    const c = content();
    const cand = c.seed.candidateRelease;
    const base = simAgents(c).get(cand.agentId)!.profile;
    const promoted = simAgents(c, new Map([[cand.agentId, cand.version]])).get(cand.agentId)!.profile;
    expect(promoted).toEqual({ ...base, ...cand.profileOverrides });
    expect(simAgents(c, new Map([[cand.agentId, cand.fromVersion]])).get(cand.agentId)!.profile).toBe(base);
  });
});
