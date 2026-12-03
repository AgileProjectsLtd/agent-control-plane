// SPDX-License-Identifier: Apache-2.0
// Simulation control and tick guards on a bare workspace context (no configuration needed).
import { describe, expect, it } from 'vitest';
import { DEMO_LIMITS } from '@acp/contracts';

type LimitOverrides = Partial<Record<keyof typeof DEMO_LIMITS, number>>;
import { AcpError, ConditionFailedError, InMemoryBlobStore, InMemoryTableStore, silentLogger, type Condition, type Item, type TableName } from '@acp/core';
import { advance, control, loadState, saveState, scopePrefix, stateView, workspaceContext, type SimEnv, type SimState } from '../src/index';

const REAL = Date.parse('2026-12-02T10:00:00Z');

class FlakyStore extends InMemoryTableStore {
  conflictsLeft = 0;
  failWith?: Error;
  override async put(table: TableName, item: Item, condition?: Condition): Promise<void> {
    if (this.failWith) throw this.failWith;
    if (condition && this.conflictsLeft > 0) {
      this.conflictsLeft--;
      throw new ConditionFailedError(0);
    }
    return super.put(table, item, condition);
  }
}

const baseState = (p: Partial<SimState> = {}): SimState => ({
  virtualNow: '2026-11-01T00:00:00.000Z',
  virtualEpoch: '2026-11-01T00:00:00.000Z',
  playing: true,
  speed: 5,
  lastTickReal: null,
  eventsGenerated: 0,
  nextRun: {},
  revision: 0,
  ...p,
});

async function env(state?: Partial<SimState>, limits: LimitOverrides = {}) {
  const store = new FlakyStore();
  const ctx = workspaceContext({ store, blobs: new InMemoryBlobStore(), log: silentLogger, prefix: scopePrefix('s'.repeat(24), 1), virtualNow: new Date(REAL), people: [], release: { version: 't', sourceCommit: null } });
  if (state) await saveState(ctx, baseState(state), 0);
  const e: SimEnv = { ctx, agents: new Map(), realNow: () => new Date(REAL), limits: { ...DEMO_LIMITS, ...limits } as typeof DEMO_LIMITS };
  return { store, ctx, env: e };
}

describe('stateView', () => {
  it('reports remaining events, never below zero', () => {
    expect(stateView(baseState({ eventsGenerated: 10, revision: 3 }), DEMO_LIMITS)).toEqual({
      virtualNow: '2026-11-01T00:00:00.000Z',
      playing: true,
      speed: 5,
      lastTickAt: null,
      eventsGenerated: 10,
      eventsRemaining: DEMO_LIMITS.eventsPerWorkspace - 10,
      revision: 3,
      timeScale: '5 simulated second(s) per real second',
    });
    expect(stateView(baseState({ eventsGenerated: 99_999 }), DEMO_LIMITS).eventsRemaining).toBe(0);
  });
});

describe('control', () => {
  it('fails when the workspace has no simulation state', async () => {
    const { env: e } = await env();
    await expect(control(e, { action: 'pause' })).rejects.toMatchObject({ code: 'not_found', message: 'simulation state missing' });
    await expect(advance(e, 'tick')).rejects.toMatchObject({ code: 'not_found' });
  });

  it('pauses, plays and changes speed, stamping the real clock and bumping the revision', async () => {
    const { env: e } = await env({ playing: true });
    const paused = await control(e, { action: 'pause' });
    expect(paused).toMatchObject({ playing: false, lastTickReal: new Date(REAL).toISOString(), revision: 2 });
    const fast = await control(e, { action: 'speed', speed: 20 });
    expect(fast).toMatchObject({ speed: 20, playing: false, revision: 3 });
    expect((await control(e, { action: 'play' })).playing).toBe(true);
  });

  it('will not play once the workspace event budget is spent', async () => {
    const { env: e } = await env({ playing: false, eventsGenerated: 10 }, { eventsPerWorkspace: 10 });
    expect((await control(e, { action: 'play' })).playing).toBe(false);
  });

  it.each([0, 2, 10, '5', undefined])('rejects speed %j', async (speed) => {
    const { env: e } = await env({});
    await expect(control(e, { action: 'speed', speed: speed as number })).rejects.toMatchObject({ code: 'validation_failed', message: 'speed must be 1, 5 or 20' });
  });

  it.each([undefined, 'stop', 'PLAY'])('rejects action %j', async (action) => {
    const { env: e } = await env({});
    await expect(control(e, { action })).rejects.toMatchObject({ code: 'validation_failed', message: 'action must be play, pause or speed' });
  });

  it('retries concurrent changes and reports contention after five attempts', async () => {
    const ok = await env({});
    ok.store.conflictsLeft = 4;
    expect((await control(ok.env, { action: 'pause' })).playing).toBe(false);
    const busy = await env({});
    busy.store.conflictsLeft = 5;
    const err = await control(busy.env, { action: 'pause' }).catch((x) => x);
    expect(err).toBeInstanceOf(AcpError);
    expect(err).toMatchObject({ code: 'conflict', status: 409, retryable: true });
  });

  it('propagates storage errors', async () => {
    const { env: e, store } = await env({});
    store.failWith = new Error('offline');
    await expect(control(e, { action: 'pause' })).rejects.toThrow('offline');
  });
});

describe('advance guards', () => {
  it('does nothing on tick while paused', async () => {
    const { env: e, ctx } = await env({ playing: false });
    const r = await advance(e, 'tick');
    expect(r).toMatchObject({ events: 0, busy: false, state: { playing: false, revision: 1 } });
    expect((await loadState(ctx))!.revision).toBe(1);
  });

  it('refuses to step while playing', async () => {
    const { env: e } = await env({ playing: true });
    await expect(advance(e, 'step')).rejects.toMatchObject({ code: 'conflict', status: 409, message: 'pause the simulation before stepping' });
  });

  it('reports busy while another tick holds the lease, and proceeds once it expires', async () => {
    const leaseUntil = new Date(REAL + 1000).toISOString();
    const { env: e } = await env({ leaseUntil, eventsGenerated: 5 }, { eventsPerWorkspace: 5 });
    expect(await advance(e, 'tick')).toMatchObject({ events: 0, busy: true });
    const later = { ...e, realNow: () => new Date(REAL + 2000) };
    expect(await advance(later, 'tick')).toMatchObject({ events: 0, busy: false, state: { playing: false } });
  });

  it('stops playing once the workspace event budget is spent', async () => {
    const { env: e, ctx } = await env({ eventsGenerated: 7 }, { eventsPerWorkspace: 7 });
    const r = await advance(e, 'tick');
    expect(r).toMatchObject({ events: 0, busy: false, state: { playing: false, revision: 2 } });
    expect((await loadState(ctx))!.playing).toBe(false);
  });

  it('still answers when persisting the stop fails', async () => {
    const { env: e, store } = await env({ playing: false, eventsGenerated: 7 }, { eventsPerWorkspace: 7 });
    store.conflictsLeft = 1;
    const r = await advance(e, 'step');
    expect(r).toMatchObject({ events: 0, busy: false, state: { revision: 1 } });
  });

  it('treats a lost lease race as busy and propagates other errors', async () => {
    const raced = await env({});
    raced.store.conflictsLeft = 1;
    expect(await advance(raced.env, 'tick')).toMatchObject({ events: 0, busy: true, state: { revision: 1 } });
    const broken = await env({});
    broken.store.failWith = new TypeError('io');
    await expect(advance(broken.env, 'tick')).rejects.toThrow('io');
  });
});
