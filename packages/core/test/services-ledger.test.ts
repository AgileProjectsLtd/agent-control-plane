// SPDX-License-Identifier: Apache-2.0
// Direct tests of idempotency keys, budget admission/settlement/slots, historical imports and fixed tool adapters.
import { describe, expect, it, vi } from 'vitest';
import type { BudgetsDocument } from '@acp/contracts';
import { LIMITS } from '@acp/contracts';
import { createLocalContext } from '../src/local-context';
import { AcpError, StoreUnavailableError, invalid } from '../src/errors';
import { validateIdempotencyKey, withIdempotency } from '../src/services/idempotency';
import * as budgetService from '../src/services/budgets';
import { importDailySummary, type DailySummaryImport } from '../src/services/imports';
import { adapterHasRealSideEffect, checkResourceAllowlist, executeTool, type ToolEntry } from '../src/services/tools';
import { queryAll } from '../src/store';
import { errorOf, failNext, testClock } from './service-fixtures';

const localCtx = (start = '2026-12-02T10:00:00.000Z') => {
  const clock = testClock(start);
  const warn = vi.fn();
  const ctx = createLocalContext({ clock, logger: { info: () => undefined, warn, error: () => undefined } });
  return { ctx, clock, warn };
};

// ---------------- idempotency ----------------

describe('validateIdempotencyKey', () => {
  it('accepts 1..max printable ASCII and rejects everything else', () => {
    expect(validateIdempotencyKey('abc:123/_-~')).toBe('abc:123/_-~');
    expect(validateIdempotencyKey('k'.repeat(LIMITS.idempotencyKeyMaxLength))).toHaveLength(LIMITS.idempotencyKeyMaxLength);
    for (const bad of ['', 'has space', 'tab\t', 'é', 'k'.repeat(LIMITS.idempotencyKeyMaxLength + 1), 42, undefined, null]) {
      expect(() => validateIdempotencyKey(bad)).toThrow(AcpError);
    }
    try {
      validateIdempotencyKey('');
    } catch (e) {
      expect(e).toMatchObject({ code: 'validation_failed', status: 422 });
    }
  });
});

describe('withIdempotency', () => {
  it('runs once and replays the stored result (preferring the store projection) for the same payload', async () => {
    const { ctx } = localCtx();
    const fn = vi.fn(async () => ({ status: 201, body: { id: 'x', secret: 'not stored' }, store: { id: 'x' } }));
    const first = await withIdempotency(ctx, 'scope-a', 'key-1', { a: 1 }, fn);
    expect(first).toEqual({ status: 201, body: { id: 'x', secret: 'not stored' }, replayed: false });
    const second = await withIdempotency(ctx, 'scope-a', 'key-1', { a: 1 }, fn);
    expect(second).toEqual({ status: 201, body: { id: 'x' }, replayed: true });
    expect(fn).toHaveBeenCalledTimes(1);
    // Same key in another scope is independent.
    await withIdempotency(ctx, 'scope-b', 'key-1', { a: 1 }, fn);
    expect(fn).toHaveBeenCalledTimes(2);
    const records = (ctx.store.dump().runs ?? []).filter((i) => i.sk === 'IDEM');
    expect(records).toHaveLength(2);
    expect(records[0]).toMatchObject({ status: 'complete', result: { status: 201 } });
    expect(records[0]!.ttl).toBe(Math.floor(Date.parse('2026-12-02T10:00:00.000Z') / 1000) + 7 * 86400);
  });

  it('rejects a reused key with a different payload', async () => {
    const { ctx } = localCtx();
    await withIdempotency(ctx, 's', 'k', { a: 1 }, async () => ({ status: 200, body: 1 }));
    const e = await errorOf(withIdempotency(ctx, 's', 'k', { a: 2 }, async () => ({ status: 200, body: 2 })));
    expect(e).toMatchObject({ code: 'idempotency_conflict', status: 409 });
  });

  it('returns a retryable conflict while the first request is still in progress', async () => {
    const { ctx } = localCtx();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const first = withIdempotency(ctx, 's', 'k', { a: 1 }, async () => {
      await gate;
      return { status: 200, body: 'first' };
    });
    // Let the first call claim the key.
    await new Promise((r) => setTimeout(r, 5));
    const second = await errorOf(withIdempotency(ctx, 's', 'k', { a: 1 }, async () => ({ status: 200, body: 'second' })));
    expect(second).toMatchObject({ code: 'conflict', status: 409, retryable: true, message: 'a request with this idempotency key is still in progress' });
    release();
    expect(await first).toMatchObject({ body: 'first', replayed: false });
  });

  it('replays definitive failures and unknown outcomes as stored errors', async () => {
    const { ctx } = localCtx();
    const denied = await errorOf(withIdempotency(ctx, 's', 'deny', {}, async () => {
      throw new AcpError('policy_denied', 'nope', { status: 403 });
    }));
    expect(denied).toMatchObject({ code: 'policy_denied' });
    const replay = await withIdempotency(ctx, 's', 'deny', {}, async () => ({ status: 200, body: 'should not run' }));
    expect(replay).toEqual({ status: 403, body: { error: { code: 'policy_denied', message: 'nope', retryable: false } }, replayed: true });

    await errorOf(withIdempotency(ctx, 's', 'invalid', {}, async () => {
      throw invalid('bad input');
    }));
    expect((await withIdempotency(ctx, 's', 'invalid', {}, async () => ({ status: 200, body: 0 }))).status).toBe(422);

    const unknown = await errorOf(withIdempotency(ctx, 's', 'unknown', {}, async () => {
      throw new AcpError('outcome_unknown', 'ambiguous');
    }));
    expect(unknown.status).toBe(502);
    const r = await withIdempotency(ctx, 's', 'unknown', {}, async () => ({ status: 200, body: 'retry' }));
    expect(r).toEqual({ status: 502, body: { error: { code: 'outcome_unknown', message: 'ambiguous', retryable: false } }, replayed: true });
  });

  it('deletes the key after a transient failure so the same key can be retried', async () => {
    const { ctx } = localCtx();
    const transient = [
      new AcpError('rate_limited', 'slow down'), // < 500 but retryable
      new AcpError('provider_error', 'upstream 500'), // 5xx, not outcome_unknown
      new Error('plain failure'),
    ];
    for (const [i, err] of transient.entries()) {
      const key = `t-${i}`;
      expect(await errorOf(withIdempotency(ctx, 's', key, {}, async () => {
        throw err;
      }))).toBe(err);
      const ok = await withIdempotency(ctx, 's', key, {}, async () => ({ status: 200, body: 'second try' }));
      expect(ok).toEqual({ status: 200, body: 'second try', replayed: false });
    }
  });

  it('reports contention when the record disappears between the claim and the read', async () => {
    const { ctx } = localCtx();
    failNext(ctx.store, 'put', 1);
    const get = vi.spyOn(ctx.store, 'get').mockResolvedValueOnce(undefined);
    const e = await errorOf(withIdempotency(ctx, 's', 'k', {}, async () => ({ status: 200, body: 1 })));
    expect(e).toMatchObject({ code: 'conflict', retryable: true, message: 'idempotency record changed; retry' });
    get.mockRestore();
  });

  it('propagates storage failures without running the function', async () => {
    const { ctx } = localCtx();
    ctx.store.unavailable = true;
    const fn = vi.fn(async () => ({ status: 200, body: 1 }));
    expect(await errorOf(withIdempotency(ctx, 's', 'k', {}, fn))).toBeInstanceOf(StoreUnavailableError);
    expect(fn).not.toHaveBeenCalled();
  });
});

// ---------------- budgets ----------------

const budgets = {
  kind: 'Budgets',
  schemaVersion: 1,
  confirmedByAdministrator: true,
  organisationMonthlyLimitMicroUsd: 1_000,
  defaults: { production: { monthlyLimitMicroUsd: 500 }, sandbox: { monthlyLimitMicroUsd: 100 } },
  perRun: { maxModelCalls: 1, maxToolCalls: 1, maxTotalTokens: 1, timeoutSeconds: 1 },
  maxConcurrentRunsPerAgentStage: 2,
  budgets: [{ id: 'big', production: { monthlyLimitMicroUsd: 800 } }],
} as unknown as BudgetsDocument;
const prod = { agentId: 'a1', stage: 'production' as const };
const refs = { runId: 'run_1', actionId: 'act_1' };
const usage = (eventId: string) => ({ eventId, agentId: 'a1' });

describe('budgets: limits and reservations', () => {
  it('resolves agent limits from a named budget, falling back to defaults', () => {
    expect(budgetService.agentLimit(budgets, { ...prod, budgetRef: 'big' })).toBe(800);
    expect(budgetService.agentLimit(budgets, { agentId: 'a1', stage: 'sandbox', budgetRef: 'big' })).toBe(100);
    expect(budgetService.agentLimit(budgets, { ...prod, budgetRef: 'missing' })).toBe(500);
    expect(budgetService.agentLimit(budgets, prod)).toBe(500);
  });

  it('rejects invalid amounts', async () => {
    const { ctx } = localCtx();
    for (const amount of [-1, 1.5, Number.MAX_SAFE_INTEGER + 2]) {
      expect(await errorOf(budgetService.reserve(ctx, budgets, prod, amount, refs))).toMatchObject({ code: 'internal_error' });
      expect(await errorOf(budgetService.chargeAdjustment(ctx, budgets, prod, amount, new Date(), usage('e')))).toMatchObject({ code: 'internal_error' });
    }
  });

  it('reserves against both counters and refuses reservations that would exceed either limit', async () => {
    const { ctx } = localCtx();
    const r = await budgetService.reserve(ctx, budgets, prod, 300, refs);
    expect(r).toMatchObject({ periodId: '2026-12', agentId: 'a1', stage: 'production', amountMicroUsd: 300, state: 'reserved' });
    expect(await ctx.store.get('ledger', `RES#${r.reservationId}`, 'META')).toMatchObject({ runId: 'run_1', actionId: 'act_1', revision: 1 });
    expect(await budgetService.orgCounter(ctx, '2026-12')).toEqual({ limitMicroUsd: 1000, spentMicroUsd: 0, reservedMicroUsd: 300 });
    expect(await budgetService.orgCounter(ctx, '2026-11')).toBeUndefined();
    expect(await budgetService.budgetSnapshot(ctx, '2026-12')).toEqual([{ agentId: 'a1', stage: 'production', limitMicroUsd: 500, spentMicroUsd: 0, reservedMicroUsd: 300 }]);

    const agentOver = await errorOf(budgetService.reserve(ctx, budgets, prod, 201, refs));
    expect(agentOver).toMatchObject({ code: 'budget_exceeded', status: 429, message: 'agent production monthly budget would be exceeded' });
    await budgetService.reserve(ctx, budgets, prod, 200, refs); // exactly at the agent limit
    await budgetService.reserve(ctx, budgets, { agentId: 'a2', stage: 'production', budgetRef: 'big' }, 450, refs);
    const orgOver = await errorOf(budgetService.reserve(ctx, budgets, { agentId: 'a3', stage: 'production' }, 51, refs));
    expect(orgOver).toMatchObject({ code: 'budget_exceeded', message: 'organisation monthly budget would be exceeded' });
    expect((await budgetService.orgCounter(ctx, '2026-12'))!.reservedMicroUsd).toBe(950);
  });

  it('retries under contention and gives up with budget_contention', async () => {
    const { ctx } = localCtx();
    const some = failNext(ctx.store, 'transact', 7);
    await budgetService.reserve(ctx, budgets, prod, 10, refs);
    expect(some.injected).toBe(7);
    failNext(ctx.store, 'transact', 8);
    const e = await errorOf(budgetService.reserve(ctx, budgets, prod, 10, refs));
    expect(e).toMatchObject({ code: 'budget_contention', status: 429, retryable: true });
    expect((await budgetService.orgCounter(ctx, '2026-12'))!.reservedMicroUsd).toBe(10);
  });
});

describe('budgets: settlement, release and ambiguity', () => {
  it('settles once, moving reserved to spent and writing the usage event', async () => {
    const { ctx, warn } = localCtx();
    const r = await budgetService.reserve(ctx, budgets, prod, 300, refs);
    expect(await budgetService.settle(ctx, r.reservationId, { actualMicroUsd: 120, usageEvent: usage('u1') })).toBe('settled');
    expect(await budgetService.orgCounter(ctx, '2026-12')).toEqual({ limitMicroUsd: 1000, spentMicroUsd: 120, reservedMicroUsd: 0 });
    expect(await ctx.store.get('ledger', 'USAGE#u1', 'META')).toMatchObject({ eventId: 'u1', periodId: '2026-12' });
    expect(await ctx.store.get('ledger', `RES#${r.reservationId}`, 'META')).toMatchObject({ state: 'settled', actualMicroUsd: 120, revision: 2 });
    expect(await budgetService.settle(ctx, r.reservationId, { actualMicroUsd: 999, usageEvent: usage('u1-again') })).toBe('already_settled');
    expect((await budgetService.orgCounter(ctx, '2026-12'))!.spentMicroUsd).toBe(120);
    expect(warn).not.toHaveBeenCalled();
    expect(await errorOf(budgetService.settle(ctx, 'res_missing', { actualMicroUsd: 1, usageEvent: usage('u2') }))).toMatchObject({ code: 'internal_error', message: 'reservation not found' });
  });

  it('warns when actual usage exceeds the reservation and settles into the original period across a month boundary', async () => {
    const { ctx, clock, warn } = localCtx('2026-11-30T23:59:00.000Z');
    const r = await budgetService.reserve(ctx, budgets, prod, 100, refs);
    clock.set('2026-12-01T00:01:00.000Z');
    await budgetService.settle(ctx, r.reservationId, { actualMicroUsd: 150, usageEvent: usage('u-over') });
    expect(warn).toHaveBeenCalledWith('actual usage exceeded reservation', { reservationId: r.reservationId, reserved: 100, actual: 150 });
    expect(await budgetService.orgCounter(ctx, '2026-11')).toEqual({ limitMicroUsd: 1000, spentMicroUsd: 150, reservedMicroUsd: 0 });
    expect(await budgetService.orgCounter(ctx, '2026-12')).toBeUndefined();
    expect((await ctx.store.get('ledger', 'USAGE#u-over', 'META'))!.periodId).toBe('2026-11');
  });

  it('releases idempotently and never re-releases a settled or ambiguous reservation', async () => {
    const { ctx } = localCtx();
    const a = await budgetService.reserve(ctx, budgets, prod, 100, refs);
    const b = await budgetService.reserve(ctx, budgets, prod, 50, refs);
    await budgetService.release(ctx, a.reservationId);
    await budgetService.release(ctx, a.reservationId);
    await budgetService.release(ctx, 'res_missing');
    expect(await ctx.store.get('ledger', `RES#${a.reservationId}`, 'META')).toMatchObject({ state: 'released', revision: 2 });
    expect((await budgetService.orgCounter(ctx, '2026-12'))!.reservedMicroUsd).toBe(50);
    expect(await budgetService.settle(ctx, a.reservationId, { actualMicroUsd: 1, usageEvent: usage('late') })).toBe('already_settled');

    await budgetService.markAmbiguous(ctx, b.reservationId, 'network timeout');
    expect(await ctx.store.get('ledger', `RES#${b.reservationId}`, 'META')).toMatchObject({ state: 'ambiguous', ambiguousDetail: 'network timeout', gsi1pk: 'RES#ambiguous' });
    await budgetService.release(ctx, b.reservationId);
    expect((await budgetService.orgCounter(ctx, '2026-12'))!.reservedMicroUsd).toBe(50); // retained until reconciliation
    expect(await queryAll(ctx.store, 'ledger', { index: 'gsi1', pk: 'RES#ambiguous' })).toHaveLength(1);
    // markAmbiguous is a no-op for missing or non-reserved reservations.
    await budgetService.markAmbiguous(ctx, a.reservationId, 'x');
    await budgetService.markAmbiguous(ctx, 'res_missing', 'x');
    expect((await ctx.store.get('ledger', `RES#${a.reservationId}`, 'META'))!.state).toBe('released');
  });

  it('settle and release give up with a retryable 503 after persistent contention', async () => {
    const { ctx } = localCtx();
    const r = await budgetService.reserve(ctx, budgets, prod, 10, refs);
    failNext(ctx.store, 'transact', 8);
    expect(await errorOf(budgetService.settle(ctx, r.reservationId, { actualMicroUsd: 1, usageEvent: usage('c') }))).toMatchObject({ code: 'budget_contention', status: 503, retryable: true, message: 'settlement contention' });
    failNext(ctx.store, 'transact', 8);
    expect(await errorOf(budgetService.release(ctx, r.reservationId))).toMatchObject({ code: 'budget_contention', status: 503, message: 'release contention' });
    // A duplicate usage event id makes the settlement transaction fail until exhaustion: nothing moves.
    await ctx.store.put('ledger', { pk: 'USAGE#dup', sk: 'META' });
    expect(await errorOf(budgetService.settle(ctx, r.reservationId, { actualMicroUsd: 1, usageEvent: usage('dup') }))).toMatchObject({ code: 'budget_contention' });
    expect((await ctx.store.get('ledger', `RES#${r.reservationId}`, 'META'))!.state).toBe('reserved');
    failNext(ctx.store, 'transact', 2);
    await budgetService.release(ctx, r.reservationId);
    expect((await ctx.store.get('ledger', `RES#${r.reservationId}`, 'META'))!.state).toBe('released');
  });
});

describe('budgets: run slots', () => {
  it('limits concurrent runs and releases each slot exactly once', async () => {
    const { ctx } = localCtx();
    await budgetService.acquireRunSlot(ctx, 'a1', 'production', 2, 'run_a');
    await budgetService.acquireRunSlot(ctx, 'a1', 'production', 2, 'run_b');
    expect(await errorOf(budgetService.acquireRunSlot(ctx, 'a1', 'production', 2, 'run_c'))).toMatchObject({ code: 'concurrency_limit_exceeded', status: 429, retryable: true, message: 'maximum 2 concurrent runs for this agent stage' });
    // Other stages are independent.
    await budgetService.acquireRunSlot(ctx, 'a1', 'sandbox', 2, 'run_c');
    await budgetService.releaseRunSlot(ctx, 'a1', 'production', 'run_a');
    await budgetService.releaseRunSlot(ctx, 'a1', 'production', 'run_a');
    await budgetService.releaseRunSlot(ctx, 'a1', 'production', 'run_unknown');
    expect(await ctx.store.get('ledger', 'CONC#a1#production', 'COUNTER')).toMatchObject({ active: 1 });
    await budgetService.acquireRunSlot(ctx, 'a1', 'production', 2, 'run_d');
    expect(await ctx.store.get('ledger', 'CONC#a1#production', 'COUNTER')).toMatchObject({ active: 2 });
  });

  it('retries slot release under contention, ignores a slot without a counter, and propagates storage errors', async () => {
    const { ctx } = localCtx();
    await budgetService.acquireRunSlot(ctx, 'a1', 'production', 5, 'run_a');
    failNext(ctx.store, 'transact', 3);
    await budgetService.releaseRunSlot(ctx, 'a1', 'production', 'run_a');
    expect(await ctx.store.get('ledger', 'CONC#a1#production', 'SLOT#run_a')).toBeUndefined();
    expect((await ctx.store.get('ledger', 'CONC#a1#production', 'COUNTER'))!.active).toBe(0);

    await ctx.store.put('ledger', { pk: 'CONC#a9#production', sk: 'SLOT#run_x', runId: 'run_x' });
    await budgetService.releaseRunSlot(ctx, 'a9', 'production', 'run_x');
    expect(await ctx.store.get('ledger', 'CONC#a9#production', 'SLOT#run_x')).toBeDefined();

    await budgetService.acquireRunSlot(ctx, 'a1', 'production', 5, 'run_b');
    const original = ctx.store.transact.bind(ctx.store);
    ctx.store.transact = async () => {
      throw new StoreUnavailableError();
    };
    expect(await errorOf(budgetService.releaseRunSlot(ctx, 'a1', 'production', 'run_b'))).toBeInstanceOf(StoreUnavailableError);
    ctx.store.transact = original;
  });

  it('gives up slot acquisition after persistent contention', async () => {
    const { ctx } = localCtx();
    failNext(ctx.store, 'transact', 8);
    expect(await errorOf(budgetService.acquireRunSlot(ctx, 'a1', 'production', 5, 'run_a'))).toMatchObject({ code: 'concurrency_limit_exceeded', message: 'concurrency contention' });
    expect(await ctx.store.get('ledger', 'CONC#a1#production', 'COUNTER')).toBeUndefined();
  });
});

describe('budgets: chargeAdjustment', () => {
  it('charges unreserved spend once per event, in the period of the event', async () => {
    const { ctx } = localCtx();
    const out = await budgetService.chargeAdjustment(ctx, budgets, prod, 70, new Date('2026-11-15T00:00:00Z'), usage('adj-1'));
    expect(out).toEqual({ spentMicroUsd: 70, limitMicroUsd: 500 });
    expect(await budgetService.chargeAdjustment(ctx, budgets, prod, 70, new Date('2026-11-15T00:00:00Z'), usage('adj-1'))).toBe('duplicate');
    const second = await budgetService.chargeAdjustment(ctx, budgets, prod, 30, new Date('2026-11-16T00:00:00Z'), usage('adj-2'));
    expect(second).toEqual({ spentMicroUsd: 100, limitMicroUsd: 500 });
    expect(await budgetService.orgCounter(ctx, '2026-11')).toEqual({ limitMicroUsd: 1000, spentMicroUsd: 100, reservedMicroUsd: 0 });
    expect(await ctx.store.get('ledger', 'USAGE#adj-1', 'META')).toMatchObject({ adjustment: true, periodId: '2026-11' });
    expect(await budgetService.budgetSnapshot(ctx, '2026-11')).toEqual([{ agentId: 'a1', stage: 'production', limitMicroUsd: 500, spentMicroUsd: 100, reservedMicroUsd: 0 }]);
  });

  it('gives up after persistent contention', async () => {
    const { ctx } = localCtx();
    failNext(ctx.store, 'transact', 8);
    expect(await errorOf(budgetService.chargeAdjustment(ctx, budgets, prod, 1, new Date(), usage('adj')))).toMatchObject({ code: 'budget_contention', status: 503, message: 'adjustment contention' });
  });
});

// ---------------- imports ----------------

const summary = (patch: Partial<DailySummaryImport> = {}): DailySummaryImport => ({
  agentId: 'a1',
  businessUnitId: 'finance',
  stage: 'production',
  day: '2026-12-01',
  source: 'external-import',
  runs: { started: 10, succeeded: 6, failed: 2, cancelled: 1, blocked: 1, withIntervention: 2 },
  functional: { evaluated: 5, passed: 4 },
  business: { verified: 3, success: 2 },
  usage: { modelCalls: 20, inputTokens: 1000, outputTokens: 500, costMicroUsd: 250, modelRef: 'primary-model', typicalLatencyBucket: 3 },
  policyBlocks: { policy_denied: 1 },
  approvalsRequested: 2,
  ...patch,
});

describe('imports', () => {
  it('validates the day, counts and run totals', async () => {
    const { ctx } = localCtx();
    expect(await errorOf(importDailySummary(ctx, summary({ day: '2026-12-1' })))).toMatchObject({ code: 'validation_failed', message: 'day must be YYYY-MM-DD' });
    expect(await errorOf(importDailySummary(ctx, summary({ approvalsRequested: -1 })))).toMatchObject({ message: 'all counts must be non-negative integers' });
    expect(await errorOf(importDailySummary(ctx, summary({ policyBlocks: { x: 1.5 } })))).toMatchObject({ message: 'all counts must be non-negative integers' });
    expect(await errorOf(importDailySummary(ctx, summary({ usage: { ...summary().usage, costMicroUsd: Number.NaN } })))).toMatchObject({ code: 'validation_failed' });
    expect(await errorOf(importDailySummary(ctx, summary({ runs: { ...summary().runs, started: 9 } })))).toMatchObject({ message: 'terminal runs exceed started runs' });
    expect(ctx.store.dump().runs ?? []).toEqual([]);
  });

  it('imports once, labels the source and counts current-month spend towards budgets', async () => {
    const { ctx } = localCtx();
    expect(await importDailySummary(ctx, summary(), 'admin')).toBe('imported');
    expect(await importDailySummary(ctx, summary(), 'admin')).toBe('duplicate');
    const id = 'import-a1-production-2026-12-01';
    expect(await ctx.store.get('runs', `IMPORT#${id}`, 'META')).toMatchObject({ gsi2pk: 'DAY#2026-12-01', importId: id, source: 'external-import' });
    expect(await ctx.store.get('ledger', `USAGE#${id}`, 'META')).toMatchObject({ tokensSource: 'imported', imported: true, periodId: '2026-12', calls: 20, at: '2026-12-01T23:59:59.000Z' });
    expect(await budgetService.orgCounter(ctx, '2026-12')).toEqual({ limitMicroUsd: 0, spentMicroUsd: 250, reservedMicroUsd: 0 });
    expect(await budgetService.budgetSnapshot(ctx, '2026-12')).toEqual([{ agentId: 'a1', stage: 'production', limitMicroUsd: 0, spentMicroUsd: 250, reservedMicroUsd: 0 }]);
    const auditItems = ctx.store.dump().audit!;
    expect(auditItems).toHaveLength(1);
    expect(auditItems[0]).toMatchObject({ action: 'telemetry.import', actor: { type: 'human', id: 'admin' }, details: { day: '2026-12-01', source: 'external-import', runs: 10 } });
  });

  it('does not count past-month or zero-cost imports towards budgets, and labels synthetic demo data', async () => {
    const { ctx } = localCtx();
    expect(await importDailySummary(ctx, summary({ day: '2026-11-30', source: 'synthetic-demo' }))).toBe('imported');
    expect(await importDailySummary(ctx, summary({ day: '2026-12-02', usage: { ...summary().usage, costMicroUsd: 0 } }))).toBe('imported');
    expect(await budgetService.orgCounter(ctx, '2026-11')).toBeUndefined();
    expect(await budgetService.orgCounter(ctx, '2026-12')).toBeUndefined();
    expect((await ctx.store.get('ledger', 'USAGE#import-a1-production-2026-11-30', 'META'))!.tokensSource).toBe('synthetic');
    expect(ctx.store.dump().audit![0]).toMatchObject({ actor: { type: 'system', id: 'system' } });
  });

  it('retries budget counter updates under contention and propagates storage failures', async () => {
    const { ctx } = localCtx();
    await importDailySummary(ctx, summary({ day: '2026-12-01' }));
    const injected = failNext(ctx.store, 'put', 2, ([table]) => table === 'ledger');
    await importDailySummary(ctx, summary({ day: '2026-12-02', stage: 'production' }));
    expect(injected.injected).toBe(2);
    expect((await budgetService.orgCounter(ctx, '2026-12'))!.spentMicroUsd).toBe(500);
    ctx.store.unavailable = true;
    expect(await errorOf(importDailySummary(ctx, summary({ day: '2026-12-03' })))).toBeInstanceOf(StoreUnavailableError);
  });
});

// ---------------- tools ----------------

const tool = (patch: Partial<ToolEntry>): ToolEntry =>
  ({ id: 't', name: 't', adapterVersion: 1, capability: 'read_only', inputSchemaRef: 'x', timeoutMs: 1000, risk: 'low', stages: ['sandbox', 'production'], enabled: true, idempotent: true, ...patch }) as ToolEntry;
const meta = { idempotencyKey: 'idem-1', stage: 'production', sesEnabled: true };

describe('tools: allowlists', () => {
  it('checks fixture resource ids and email recipients', () => {
    const fixture = tool({ adapter: 'fixture-read', allowedResourceIds: ['inv-1001'] });
    expect(checkResourceAllowlist(fixture, { resourceId: 'inv-1001' })).toBeNull();
    expect(checkResourceAllowlist(fixture, { resourceId: 'inv-9' })).toBe('resource inv-9 is not in the tool allowlist');
    expect(checkResourceAllowlist(tool({ adapter: 'fixture-read' }), { resourceId: 'inv-1001' })).toMatch(/not in the tool allowlist/);
    const ses = tool({ adapter: 'ses-email', allowedResourceIds: ['@Example.org', 'boss@example.net'] });
    expect(checkResourceAllowlist(ses, { recipient: 'Someone@EXAMPLE.org' })).toBeNull();
    expect(checkResourceAllowlist(ses, { recipient: 'BOSS@example.net' })).toBeNull();
    expect(checkResourceAllowlist(ses, { recipient: 'other@example.net' })).toBe('recipient is not in the tool allowlist');
    expect(checkResourceAllowlist(ses, { recipient: 'no-domain' })).toBe('recipient is not in the tool allowlist');
    expect(checkResourceAllowlist(tool({ adapter: 'draft-outbox' }), { anything: true })).toBeNull();
  });
  it('only ses-email has real side effects', () => {
    expect(adapterHasRealSideEffect('ses-email')).toBe(true);
    for (const a of ['fixture-read', 'draft-outbox', 'simulated-email', 'synthetic-read', 'synthetic-write'] as const) expect(adapterHasRealSideEffect(a)).toBe(false);
  });
});

describe('tools: adapters', () => {
  it('fixture-read returns a copy of synthetic fixtures and 404s for unknown records or sets', async () => {
    const { ctx } = localCtx();
    const t = tool({ adapter: 'fixture-read', fixtureSet: 'invoices' });
    const r = await executeTool(ctx, t, { resourceId: 'inv-1002' }, meta);
    expect(r).toMatchObject({ realSideEffect: false, result: { synthetic: true, fixture: { invoiceId: 'inv-1002', synthetic: true } } });
    (r.result as { fixture: { total: number } }).fixture.total = 0;
    expect(((await executeTool(ctx, t, { resourceId: 'inv-1002' }, meta)).result as { fixture: { total: number } }).fixture.total).toBe(480);
    expect(await errorOf(executeTool(ctx, t, { resourceId: 'inv-0' }, meta))).toMatchObject({ code: 'not_found', message: 'fixture not found' });
    expect(await errorOf(executeTool(ctx, tool({ adapter: 'fixture-read', fixtureSet: 'none' }), { resourceId: 'inv-1001' }, meta))).toMatchObject({ code: 'not_found' });
    expect(await errorOf(executeTool(ctx, tool({ adapter: 'fixture-read' }), { resourceId: 'inv-1001' }, meta))).toMatchObject({ code: 'not_found' });
  });

  it('draft-outbox and simulated-email never deliver', async () => {
    const { ctx } = localCtx();
    const draft = await executeTool(ctx, tool({ adapter: 'draft-outbox' }), { recipient: 'a@example.org', body: 'b' }, meta);
    expect(draft).toEqual({ result: { drafted: true, delivered: false, draft: { recipient: 'a@example.org', body: 'b' }, note: 'Stored as a draft inside Agent Control Plane; not delivered.' }, realSideEffect: false });
    const sim = await executeTool(ctx, tool({ adapter: 'simulated-email' }), { recipient: 'a@example.org', subject: 's', body: 'b' }, meta);
    expect(sim.result).toMatchObject({ simulated: true, delivered: false, recipient: 'a@example.org', subject: 's' });
    expect(sim.result).not.toHaveProperty('body');
    expect(ctx.email.sent).toHaveLength(0);
  });

  it('synthetic adapters work only in demo or local installations, on workspace-local records', async () => {
    const { ctx } = localCtx();
    const read = tool({ id: 'crm-read', adapter: 'synthetic-read' });
    const write = tool({ id: 'crm-read', adapter: 'synthetic-write' });
    expect(await executeTool(ctx, read, { recordType: 'lead' }, meta)).toEqual({ result: { synthetic: true, recordType: 'lead', recordId: 'latest', record: { note: 'fictional record' } }, realSideEffect: false });
    const w = await executeTool(ctx, write, { recordType: 'lead', recordId: 'l-1', fields: { score: 7 } }, meta);
    expect(w.result).toMatchObject({ synthetic: true, written: true, recordId: 'l-1' });
    expect((await executeTool(ctx, read, { recordType: 'lead', recordId: 'l-1' }, meta)).result).toMatchObject({ record: { score: 7 } });
    await executeTool(ctx, write, { recordType: 'lead' }, meta);
    expect(await ctx.store.get('runs', 'MOCK#crm-read#lead', 'latest')).toMatchObject({ fields: {}, synthetic: true });

    const customer = { ...ctx, installation: { ...ctx.installation, local: false, demo: false } };
    expect(await errorOf(executeTool(customer, read, { recordType: 'lead' }, meta))).toMatchObject({ code: 'tool_not_approved' });
    const demo = { ...ctx, installation: { ...ctx.installation, local: false, demo: true } };
    expect((await executeTool(demo, read, { recordType: 'lead' }, meta)).realSideEffect).toBe(false);
  });

  it('ses-email is production-only, requires SES and a sender, and passes the idempotency key', async () => {
    const { ctx } = localCtx();
    const ses = tool({ adapter: 'ses-email', sender: 'noreply@example.org' });
    const input = { recipient: 'a@example.org', subject: 'Hi', body: 'Body' };
    expect(await errorOf(executeTool(ctx, ses, input, { ...meta, stage: 'sandbox' }))).toMatchObject({ code: 'sandbox_real_side_effect' });
    expect(await errorOf(executeTool(ctx, ses, input, { ...meta, sesEnabled: false }))).toMatchObject({ code: 'tool_not_approved' });
    expect(await errorOf(executeTool({ ...ctx, email: undefined }, ses, input, meta))).toMatchObject({ code: 'tool_not_approved' });
    expect(await errorOf(executeTool(ctx, tool({ adapter: 'ses-email' }), input, meta))).toMatchObject({ code: 'config_invalid', status: 503 });
    const r = await executeTool(ctx, ses, input, meta);
    expect(r).toEqual({ result: { delivered: true, messageId: 'local-1' }, realSideEffect: true, externalId: 'local-1' });
    expect(ctx.email.sent).toEqual([{ sender: 'noreply@example.org', recipient: 'a@example.org', subject: 'Hi', body: 'Body', idempotencyKey: 'idem-1' }]);
  });

  it('rejects unknown adapters', async () => {
    const { ctx } = localCtx();
    expect(await errorOf(executeTool(ctx, tool({ adapter: 'http-fetch' as never }), {}, meta))).toMatchObject({ code: 'unsupported_tool', status: 404 });
  });
});
