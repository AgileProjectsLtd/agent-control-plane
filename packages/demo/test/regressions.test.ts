// SPDX-License-Identifier: Apache-2.0
// Regression tests for demo defects found while raising coverage. Each test fails on the code before its fix.
import { describe, expect, it } from 'vitest';
import { DEMO_LIMITS } from '@acp/contracts';
import { ConditionFailedError, InMemoryBlobStore, InMemoryTableStore, StoreUnavailableError, silentLogger, type Condition, type Item, type TableName } from '@acp/core';
import { advance, createDemoApp, DemoSessions, loadState, saveState, scopePrefix, workspaceContext, type SimEnv } from '../src/index';
import { browser, content } from './helpers';

const REAL = Date.parse('2026-12-02T10:00:00Z');

/** Store whose conditional writes always lose the race, or which can be made unavailable for reads. */
class HostileStore extends InMemoryTableStore {
  alwaysConflict = false;
  outage = false;
  override async put(table: TableName, item: Item, condition?: Condition): Promise<void> {
    if (this.alwaysConflict && condition) throw new ConditionFailedError(0);
    return super.put(table, item, condition);
  }
  override async get(table: TableName, pk: string, sk: string) {
    if (this.outage) throw new StoreUnavailableError();
    return super.get(table, pk, sk);
  }
}

describe('demo rate limit', () => {
  it('fails closed when the counter cannot be updated', async () => {
    const store = new HostileStore();
    const sessions = new DemoSessions(store, DEMO_LIMITS, () => new Date(REAL));
    store.alwaysConflict = true;
    await expect(sessions.rateLimit('ws', 'request')).rejects.toMatchObject({ code: 'rate_limited', message: 'The demo is busy. Please try again shortly.' });
    await expect(sessions.rateLimit('ws', 'tick')).rejects.toMatchObject({ code: 'rate_limited' });
  });
});

describe('simulation lease', () => {
  it('is released, without advancing time, when tick setup fails', async () => {
    const store = new InMemoryTableStore();
    const ctx = workspaceContext({ store, blobs: new InMemoryBlobStore(), log: silentLogger, prefix: scopePrefix('s'.repeat(24), 1), virtualNow: new Date(REAL), people: [], release: { version: 't', sourceCommit: null } });
    const virtualNow = '2026-11-01T00:00:00.000Z';
    await saveState(ctx, { virtualNow, virtualEpoch: virtualNow, playing: true, speed: 5, lastTickReal: new Date(REAL - 10_000).toISOString(), eventsGenerated: 0, nextRun: {}, revision: 0 }, 0);
    const e: SimEnv = { ctx, agents: new Map(), realNow: () => new Date(REAL), limits: DEMO_LIMITS };

    // No configuration was seeded, so loading it fails after the lease is taken.
    await expect(advance(e, 'tick')).rejects.toMatchObject({ code: 'config_unavailable' });
    const after = (await loadState(ctx))!;
    expect(after.leaseUntil ?? null).toBeNull();
    expect(after.virtualNow).toBe(virtualNow);
    // The next tick is not reported as busy.
    await expect(advance(e, 'tick')).rejects.toMatchObject({ code: 'config_unavailable' });
  });
});

describe('demo gateway', () => {
  it('reports a storage outage as 503 dependency_unavailable, not a 500', async () => {
    const store = new HostileStore();
    const errors: string[] = [];
    const app = createDemoApp({
      store,
      blobs: new InMemoryBlobStore(),
      log: { info() {}, warn() {}, error: (msg) => void errors.push(msg) },
      content: content(),
      release: { version: '0.1.0-test', sourceCommit: null },
      allowedOrigins: ['https://demo.example.org'],
      secureCookies: false,
      killSwitch: async () => false,
      now: () => new Date(REAL),
    });
    const b = browser(app);
    await b.post('/demo/v1/session');
    store.outage = true;
    const res = await b.get('/api/v1/agents');
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('dependency_unavailable');
    expect(errors).toEqual([]);
  }, 60_000);
});
