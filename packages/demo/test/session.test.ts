// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { DEMO_LIMITS } from '@acp/contracts';
import { AcpError, ConditionFailedError, InMemoryTableStore, type Condition, type Item, type TableName } from '@acp/core';
import { DemoSessions, newWorkspaceId, scopePrefix } from '../src/index';

type LimitOverrides = Partial<Record<keyof typeof DEMO_LIMITS, number>>;
const T0 = Date.parse('2026-12-02T10:00:00Z');

/** In-memory store whose conditional writes can be made to fail on demand. */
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

function setup(limits: LimitOverrides = {}) {
  const store = new FlakyStore();
  const clock = { t: T0 };
  const sessions = new DemoSessions(store, { ...DEMO_LIMITS, ...limits } as typeof DEMO_LIMITS, () => new Date(clock.t));
  return { store, clock, sessions };
}

describe('newWorkspaceId', () => {
  it('produces scope-compatible, distinct ids', () => {
    const ids = new Set(Array.from({ length: 20 }, () => newWorkspaceId()));
    expect(ids.size).toBe(20);
    for (const id of ids) expect(() => scopePrefix(id, 1)).not.toThrow();
  });
});

describe('admission', () => {
  it('admits up to the hourly quota and resets the next hour', async () => {
    const { sessions, clock } = setup({ newSessionsPerHour: 2 });
    await sessions.admit();
    await sessions.admit();
    await expect(sessions.admit()).rejects.toMatchObject({ code: 'rate_limited', message: 'The demo is at capacity. Please try again later.' });
    clock.t += 3600_000;
    await expect(sessions.admit()).resolves.toBeUndefined();
  });

  it('retries on write contention and gives up after eight attempts', async () => {
    const { sessions, store } = setup();
    store.conflictsLeft = 3;
    await expect(sessions.admit()).resolves.toBeUndefined();
    store.conflictsLeft = 8;
    await expect(sessions.admit()).rejects.toMatchObject({ code: 'rate_limited', message: 'The demo is busy. Please try again shortly.' });
  });

  it('propagates storage errors', async () => {
    const { sessions, store } = setup();
    store.failWith = new Error('disk on fire');
    await expect(sessions.admit()).rejects.toThrow('disk on fire');
  });
});

describe('workspace slots', () => {
  it('refuses new workspaces when every slot is held, and reuses expired or freed slots', async () => {
    const { sessions, clock } = setup({ maxActiveWorkspaces: 2, inactivityMinutes: 10 });
    const a = await sessions.createWorkspace(1);
    const b = await sessions.createWorkspace(1);
    expect([a.slot, b.slot]).toEqual([0, 1]);
    await expect(sessions.createWorkspace(1)).rejects.toMatchObject({ code: 'rate_limited' });
    await sessions.revokeWorkspace(a.workspaceId);
    expect((await sessions.createWorkspace(1)).slot).toBe(0);
    clock.t += 11 * 60_000;
    expect((await sessions.createWorkspace(1)).slot).toBe(0);
  });

  it('skips a slot taken concurrently', async () => {
    const { sessions, store } = setup({ maxActiveWorkspaces: 2 });
    store.conflictsLeft = 1;
    expect(await sessions.claimSlot('w'.repeat(24))).toBe(1);
  });

  it('propagates unexpected errors while claiming', async () => {
    const { sessions, store } = setup();
    store.failWith = new TypeError('boom');
    await expect(sessions.claimSlot('w'.repeat(24))).rejects.toThrow('boom');
  });

  it('only renews or releases a slot still held by the same workspace', async () => {
    const { sessions, store, clock } = setup({ inactivityMinutes: 10 });
    const ws = await sessions.createWorkspace(1);
    const slot = async () => store.get('registry', `DEMOSLOT#${ws.slot}`, 'META');
    clock.t += 60_000;
    await sessions.renewSlot(ws);
    expect((await slot())!.leaseExpiresAt).toBe(new Date(T0 + 11 * 60_000).toISOString());
    const other = { ...ws, workspaceId: 'z'.repeat(24) };
    await sessions.renewSlot(other);
    await sessions.releaseSlot(other);
    expect((await slot())!.status).toBe('held');
    await sessions.renewSlot({ ...ws, slot: 99 });
    await sessions.releaseSlot({ ...ws, slot: 99 });
    await sessions.releaseSlot(ws);
    expect((await slot())!.status).toBe('free');
  });

  it('revoking twice or revoking an unknown workspace is harmless', async () => {
    const { sessions } = setup();
    const ws = await sessions.createWorkspace(3);
    await sessions.revokeWorkspace(ws.workspaceId);
    await sessions.revokeWorkspace(ws.workspaceId);
    await sessions.revokeWorkspace('nope');
    expect(await sessions.getWorkspace(ws.workspaceId)).toMatchObject({ status: 'revoked', generation: 3, revision: 2 });
  });
});

describe('session resolution and expiry', () => {
  async function started(limits: LimitOverrides = {}) {
    const env = setup({ inactivityMinutes: 30, absoluteLifetimeMinutes: 120, ...limits });
    const ws = await env.sessions.createWorkspace(1);
    const s = await env.sessions.createSession(ws);
    return { ...env, ws, ...s };
  }

  it('resolves a fresh session with its CSRF token and default role', async () => {
    const { sessions, token, csrf, ws } = await started();
    const r = await sessions.resolve(token);
    expect(r).toMatchObject({ csrf, workspace: { workspaceId: ws.workspaceId }, session: { role: 'ceo', workspaceId: ws.workspaceId } });
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it.each([undefined, '', 'short', 'x'.repeat(65), `${'a'.repeat(42)}!`])('ignores malformed token %j', async (raw) => {
    const { sessions } = await started();
    expect(await sessions.resolve(raw)).toBeUndefined();
  });

  it('ignores unknown tokens', async () => {
    const { sessions } = await started();
    expect(await sessions.resolve('A'.repeat(43))).toBeUndefined();
  });

  it('expires after inactivity but stays alive with activity', async () => {
    const { sessions, token, clock, store } = await started();
    clock.t += 29 * 60_000;
    expect(await sessions.resolve(token)).toBeDefined();
    const rec = store.dump().registry!.find((i) => i.pk.startsWith('DEMOSESSION#'))!;
    expect(rec.lastActiveAt).toBe(new Date(clock.t).toISOString());
    expect(rec.revision).toBe(2);
    clock.t += 29 * 60_000;
    expect(await sessions.resolve(token)).toBeDefined();
    clock.t += 31 * 60_000;
    expect(await sessions.resolve(token)).toBeUndefined();
  });

  it('does not touch the session more than once a minute', async () => {
    const { sessions, token, clock, store } = await started();
    const before = store.operationCount;
    clock.t += 30_000;
    await sessions.resolve(token);
    expect(store.operationCount - before).toBe(2); // session get + workspace get, no writes
  });

  it('enforces the absolute lifetime even for active sessions', async () => {
    const { sessions, token, clock } = await started({ absoluteLifetimeMinutes: 45 });
    for (let i = 0; i < 4; i++) {
      clock.t += 10 * 60_000;
      expect(await sessions.resolve(token)).toBeDefined();
    }
    clock.t += 5 * 60_000;
    expect(await sessions.resolve(token)).toBeUndefined();
  });

  it('rejects sessions whose workspace was revoked or deleted', async () => {
    const { sessions, token, ws, store } = await started();
    await sessions.revokeWorkspace(ws.workspaceId);
    expect(await sessions.resolve(token)).toBeUndefined();
    await store.delete('registry', `DEMOWS#${ws.workspaceId}`, 'META');
    expect(await sessions.resolve(token)).toBeUndefined();
  });

  it('verifies CSRF tokens in constant time and rejects oversize headers', async () => {
    const { sessions, record, csrf } = await started();
    expect(sessions.verifyCsrf(record, csrf)).toBe(true);
    expect(sessions.verifyCsrf(record, undefined)).toBe(false);
    expect(sessions.verifyCsrf(record, '')).toBe(false);
    expect(sessions.verifyCsrf(record, `${csrf}x`)).toBe(false);
    expect(sessions.verifyCsrf(record, 'x'.repeat(101))).toBe(false);
    expect(sessions.verifyCsrf({ ...record, csrfHash: 'abcd' }, csrf)).toBe(false);
  });

  it('switches roles and rejects unknown roles', async () => {
    const { sessions, record, token } = await started();
    await expect(sessions.setRole(record, 'auditor')).rejects.toMatchObject({ code: 'validation_failed' });
    await expect(sessions.setRole(record, '')).rejects.toMatchObject({ code: 'validation_failed' });
    const next = await sessions.setRole(record, 'cfo');
    expect(next).toMatchObject({ role: 'cfo', revision: 2 });
    expect((await sessions.resolve(token))!.session.role).toBe('cfo');
    // Every role has a fictional person to act as, the administrator and a use-case owner included.
    expect(await sessions.setRole(next, 'administrator')).toMatchObject({ role: 'administrator', revision: 3 });
  });

  it('refuses role switches and rebinding after the session ended', async () => {
    const { sessions, record, token, ws } = await started();
    await sessions.endSession(record);
    expect(await sessions.resolve(token)).toBeUndefined();
    expect((await sessions.getWorkspace(ws.workspaceId))!.status).toBe('revoked');
    await expect(sessions.setRole(record, 'cto')).rejects.toMatchObject({ code: 'unauthenticated', message: 'session expired' });
    await expect(sessions.rebind(record, ws)).rejects.toMatchObject({ code: 'unauthenticated' });
    await expect(sessions.endSession(record)).resolves.toBeUndefined();
  });

  it('rebinds a session to a new workspace generation', async () => {
    const { sessions, record, token } = await started();
    const next = await sessions.createWorkspace(2);
    await sessions.rebind(record, next);
    const r = await sessions.resolve(token);
    expect(r!.workspace).toMatchObject({ workspaceId: next.workspaceId, generation: 2 });
    expect(r!.session.generation).toBe(2);
  });
});

describe('best-effort bookkeeping writes', () => {
  it('tolerates contention when renewing, releasing, touching and ending', async () => {
    const env = setup({ inactivityMinutes: 30 });
    const ws = await env.sessions.createWorkspace(1);
    const { token, record } = await env.sessions.createSession(ws);
    env.store.conflictsLeft = 1;
    await expect(env.sessions.renewSlot(ws)).resolves.toBeUndefined();
    env.store.conflictsLeft = 1;
    await expect(env.sessions.releaseSlot(ws)).resolves.toBeUndefined();
    expect((await env.store.get('registry', `DEMOSLOT#${ws.slot}`, 'META'))!.status).toBe('held');
    // A lost touch race still resolves the session (the other writer touched it).
    env.clock.t += 5 * 60_000;
    env.store.conflictsLeft = 1;
    expect(await env.sessions.resolve(token)).toBeDefined();
    // Deleting an already-deleted session is harmless and still revokes the workspace.
    class NoDelete extends FlakyStore {
      override async delete(): Promise<void> {
        throw new Error('already gone');
      }
    }
    const nd = new NoDelete();
    nd.load(env.store.dump());
    const s2 = new DemoSessions(nd, { ...DEMO_LIMITS }, () => new Date(env.clock.t));
    await expect(s2.endSession(record)).resolves.toBeUndefined();
    expect((await s2.getWorkspace(ws.workspaceId))!.status).toBe('revoked');
  });
});

describe('per-workspace rate limit', () => {
  it('keeps a per-minute request budget for each workspace', async () => {
    const { sessions, clock } = setup({ requestsPerMinutePerWorkspace: 3 });
    const ws = 'w'.repeat(24);
    for (let i = 0; i < 3; i++) await sessions.rateLimit(ws);
    const e = await sessions.rateLimit(ws).catch((x) => x);
    expect(e).toBeInstanceOf(AcpError);
    expect(e).toMatchObject({ code: 'rate_limited', status: 429, retryable: true, message: 'Too many requests; slow down.' });
    await expect(sessions.rateLimit('v'.repeat(24))).resolves.toBeUndefined();
    clock.t += 60_000;
    await expect(sessions.rateLimit(ws)).resolves.toBeUndefined();
  });

  it('retries counter contention and propagates storage errors', async () => {
    const { sessions, store } = setup();
    store.conflictsLeft = 2;
    await expect(sessions.rateLimit('w'.repeat(24))).resolves.toBeUndefined();
    expect((await store.get('registry', `DEMORATE#${'w'.repeat(24)}#${new Date(T0).toISOString().slice(0, 16)}`, 'request'))!.n).toBe(1);
    store.failWith = new Error('down');
    await expect(sessions.rateLimit('w'.repeat(24))).rejects.toThrow('down');
  });
});
