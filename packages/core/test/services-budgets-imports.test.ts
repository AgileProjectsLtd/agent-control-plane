// SPDX-License-Identifier: Apache-2.0
// Direct tests of budget counters (monthly limit against recorded spend) and daily activity summaries.
import { describe, expect, it } from 'vitest';
import type { BudgetsDocument } from '@acp/contracts';
import { createLocalContext } from '../src/local-context';
import { StoreUnavailableError } from '../src/errors';
import * as budgetService from '../src/services/budgets';
import { importDailySummary } from '../src/services/imports';
import { listAudit } from '../src/services/audit';
import { queryAll } from '../src/store';
import { editDoc, errorOf, failNext, registerAgent, setup, summary, testClock } from './service-fixtures';

const budgets = {
  kind: 'Budgets',
  schemaVersion: 1,
  organisationMonthlyLimitMicroUsd: 1_000,
  defaults: { production: { monthlyLimitMicroUsd: 500 }, sandbox: { monthlyLimitMicroUsd: 100 } },
  budgets: [{ id: 'big', production: { monthlyLimitMicroUsd: 800 } }],
} as unknown as BudgetsDocument;
const prod = { agentId: 'a1', stage: 'production' as const };
const localCtx = () => createLocalContext({ clock: testClock() });

describe('budgets: limits', () => {
  it('resolves agent limits from a named budget, falling back to defaults', () => {
    expect(budgetService.agentLimit(budgets, { ...prod, budgetRef: 'big' })).toBe(800);
    expect(budgetService.agentLimit(budgets, { agentId: 'a1', stage: 'sandbox', budgetRef: 'big' })).toBe(100);
    expect(budgetService.agentLimit(budgets, { ...prod, budgetRef: 'missing' })).toBe(500);
    expect(budgetService.agentLimit(budgets, prod)).toBe(500);
  });
});

describe('budgets: recorded spend', () => {
  it('rejects invalid amounts without writing', async () => {
    const ctx = localCtx();
    for (const amount of [-1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 2]) {
      expect(await errorOf(budgetService.recordSpend(ctx, budgets, prod, '2026-12', amount))).toMatchObject({ code: 'internal_error', message: 'invalid spend amount' });
    }
    expect(await budgetService.orgCounter(ctx, '2026-12')).toBeUndefined();
    expect(await budgetService.budgetSnapshot(ctx, '2026-12')).toEqual([]);
  });

  it('adds spend to the organisation and agent-stage counters for the month', async () => {
    const ctx = localCtx();
    await budgetService.recordSpend(ctx, budgets, prod, '2026-12', 40);
    await budgetService.recordSpend(ctx, budgets, prod, '2026-12', 60);
    await budgetService.recordSpend(ctx, budgets, { agentId: 'a1', stage: 'sandbox' }, '2026-12', 5);
    await budgetService.recordSpend(ctx, budgets, { agentId: 'a2', stage: 'production', budgetRef: 'big' }, '2026-12', 700);
    await budgetService.recordSpend(ctx, budgets, prod, '2026-11', 9);
    expect(await budgetService.orgCounter(ctx, '2026-12')).toEqual({ limitMicroUsd: 1_000, spentMicroUsd: 805 });
    expect(await budgetService.orgCounter(ctx, '2026-11')).toEqual({ limitMicroUsd: 1_000, spentMicroUsd: 9 });
    expect(await budgetService.orgCounter(ctx, '2026-10')).toBeUndefined();
    expect(await budgetService.budgetSnapshot(ctx, '2026-12')).toEqual([
      { agentId: 'a1', stage: 'production', limitMicroUsd: 500, spentMicroUsd: 100 },
      { agentId: 'a1', stage: 'sandbox', limitMicroUsd: 100, spentMicroUsd: 5 },
      { agentId: 'a2', stage: 'production', limitMicroUsd: 800, spentMicroUsd: 700 },
    ]);
    expect(await budgetService.budgetSnapshot(ctx, '2026-11')).toEqual([{ agentId: 'a1', stage: 'production', limitMicroUsd: 500, spentMicroUsd: 9 }]);
  });

  it('does not refuse spend beyond the limit: the counters report it', async () => {
    const ctx = localCtx();
    await budgetService.recordSpend(ctx, budgets, prod, '2026-12', 5_000);
    expect(await budgetService.orgCounter(ctx, '2026-12')).toEqual({ limitMicroUsd: 1_000, spentMicroUsd: 5_000 });
    expect(await budgetService.budgetSnapshot(ctx, '2026-12')).toEqual([{ agentId: 'a1', stage: 'production', limitMicroUsd: 500, spentMicroUsd: 5_000 }]);
  });

  it('carries the limit in force at the latest recording', async () => {
    const ctx = localCtx();
    await budgetService.recordSpend(ctx, budgets, prod, '2026-12', 10);
    const raised = { ...budgets, organisationMonthlyLimitMicroUsd: 2_000, defaults: { ...budgets.defaults, production: { monthlyLimitMicroUsd: 900 } } } as BudgetsDocument;
    await budgetService.recordSpend(ctx, raised, prod, '2026-12', 0);
    expect(await budgetService.orgCounter(ctx, '2026-12')).toEqual({ limitMicroUsd: 2_000, spentMicroUsd: 10 });
    expect(await budgetService.budgetSnapshot(ctx, '2026-12')).toEqual([{ agentId: 'a1', stage: 'production', limitMicroUsd: 900, spentMicroUsd: 10 }]);
  });

  it('retries under contention and gives up with a retryable conflict', async () => {
    const ctx = localCtx();
    const some = failNext(ctx.store, 'transact', 7);
    await budgetService.recordSpend(ctx, budgets, prod, '2026-12', 10);
    expect(some.injected).toBe(7);
    expect(await budgetService.orgCounter(ctx, '2026-12')).toEqual({ limitMicroUsd: 1_000, spentMicroUsd: 10 });
    failNext(ctx.store, 'transact', 8);
    expect(await errorOf(budgetService.recordSpend(ctx, budgets, prod, '2026-12', 10))).toMatchObject({ code: 'conflict', status: 409, retryable: true, message: 'budget counter contention; retry' });
    expect((await budgetService.orgCounter(ctx, '2026-12'))!.spentMicroUsd).toBe(10);
    ctx.store.unavailable = true;
    expect(await errorOf(budgetService.recordSpend(ctx, budgets, prod, '2026-12', 10))).toBeInstanceOf(StoreUnavailableError);
  });
});

const TODAY = '2026-12-02';
const seeded = async () => {
  const h = await setup({ clock: testClock(`${TODAY}T10:00:00.000Z`) });
  await registerAgent(h);
  return h;
};
const imports = async (h: Awaited<ReturnType<typeof setup>>) => (await listAudit(h.ctx, { from: TODAY, to: TODAY, action: 'activity.import', limit: 100 }, () => true)).items;

describe('daily summaries', () => {
  it('validates the day, counts and run totals', async () => {
    const h = await seeded();
    const s = summary('invoice-review', '2026-12-01');
    expect(await errorOf(importDailySummary(h.ctx, { ...s, day: '2026-12-1' }))).toMatchObject({ code: 'validation_failed', message: 'day must be YYYY-MM-DD' });
    expect(await errorOf(importDailySummary(h.ctx, { ...s, runs: { ...s.runs, failed: -1 } }))).toMatchObject({ message: 'all counts must be non-negative integers' });
    expect(await errorOf(importDailySummary(h.ctx, { ...s, functional: { evaluated: 1.5, passed: 1 } }))).toMatchObject({ message: 'all counts must be non-negative integers' });
    expect(await errorOf(importDailySummary(h.ctx, { ...s, business: { verified: 1, success: '1' as never } }))).toMatchObject({ message: 'all counts must be non-negative integers' });
    expect(await errorOf(importDailySummary(h.ctx, { ...s, usage: { ...s.usage, costMicroUsd: Number.NaN } }))).toMatchObject({ code: 'validation_failed' });
    expect(await errorOf(importDailySummary(h.ctx, { ...s, runs: { ...s.runs, started: 9 } }))).toMatchObject({ message: 'finished runs exceed started runs' });
    expect(h.ctx.store.dump().runs ?? []).toEqual([]);
    expect(await queryAll(h.ctx.store, 'ledger', { index: 'gsi1', pk: 'DAY#2026-12-01' })).toEqual([]);
    expect(await imports(h)).toEqual([]);
  });

  it('records a day once per agent stage, with its source, usage and audit event', async () => {
    const h = await seeded();
    expect(await importDailySummary(h.ctx, summary('invoice-review', '2026-12-01'), 'admin')).toBe('imported');
    expect(await importDailySummary(h.ctx, summary('invoice-review', '2026-12-01', { runs: { started: 99, succeeded: 0, failed: 0, cancelled: 0, withIntervention: 0 } }), 'admin')).toBe('duplicate');
    const id = 'import-invoice-review-production-2026-12-01';
    expect(await h.ctx.store.get('runs', `IMPORT#${id}`, 'META')).toMatchObject({
      gsi2pk: 'DAY#2026-12-01',
      gsi2sk: 'IMPORT#invoice-review#production',
      importId: id,
      source: 'external-import',
      runs: { started: 10 },
      importedAt: `${TODAY}T10:00:00.000Z`,
    });
    expect(await h.ctx.store.get('ledger', `USAGE#${id}`, 'META')).toMatchObject({
      gsi1pk: 'DAY#2026-12-01',
      eventId: id,
      at: '2026-12-01T23:59:59.000Z',
      agentId: 'invoice-review',
      businessUnitId: 'finance',
      stage: 'production',
      modelRef: 'demo-model',
      calls: 20,
      inputTokens: 1000,
      outputTokens: 400,
      costMicroUsd: 250_000,
      synthetic: false,
    });
    // The duplicate changed nothing: one spend, one audit event.
    expect(await budgetService.orgCounter(h.ctx, '2026-12')).toEqual({ limitMicroUsd: 100_000_000, spentMicroUsd: 250_000 });
    expect(await budgetService.budgetSnapshot(h.ctx, '2026-12')).toEqual([{ agentId: 'invoice-review', stage: 'production', limitMicroUsd: 10_000_000, spentMicroUsd: 250_000 }]);
    const events = await imports(h);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ actor: { type: 'human', id: 'admin' }, target: { type: 'agent', id: 'invoice-review' }, agentId: 'invoice-review', stage: 'production', outcome: 'success', details: { day: '2026-12-01', source: 'external-import' } });
    // The same day in the other stage is a separate record.
    expect(await importDailySummary(h.ctx, summary('invoice-review', '2026-12-01', { stage: 'sandbox' }))).toBe('imported');
    expect((await budgetService.budgetSnapshot(h.ctx, '2026-12')).map((b) => [b.stage, b.limitMicroUsd, b.spentMicroUsd])).toEqual([
      ['production', 10_000_000, 250_000],
      ['sandbox', 2_000_000, 250_000],
    ]);
  });

  it('counts only current-month, non-zero spend towards budgets and labels synthetic data', async () => {
    const h = await seeded();
    expect(await importDailySummary(h.ctx, summary('invoice-review', '2026-11-30', { source: 'synthetic-demo' }))).toBe('imported');
    const free = summary('invoice-review', '2026-12-02');
    expect(await importDailySummary(h.ctx, { ...free, usage: { ...free.usage, costMicroUsd: 0 } })).toBe('imported');
    expect(await budgetService.orgCounter(h.ctx, '2026-11')).toBeUndefined();
    expect(await budgetService.orgCounter(h.ctx, '2026-12')).toBeUndefined();
    expect(await h.ctx.store.get('ledger', 'USAGE#import-invoice-review-production-2026-11-30', 'META')).toMatchObject({ synthetic: true });
    expect((await imports(h)).map((e) => [e.actor, e.details])).toEqual(expect.arrayContaining([[{ type: 'system', id: 'system' }, { day: '2026-11-30', source: 'synthetic-demo' }]]));
  });

  it('uses the limit of the budget the Agent Card names, and the stage default for an unregistered agent', async () => {
    const h = await seeded();
    await editDoc(h, 'budgets', (md) => md.replace('  - id: standard-agent\n    production:\n      monthlyLimitMicroUsd: 10000000', '  - id: standard-agent\n    production:\n      monthlyLimitMicroUsd: 7000000'));
    await importDailySummary(h.ctx, summary('invoice-review', '2026-12-01'));
    await importDailySummary(h.ctx, summary('not-registered', '2026-12-01'));
    expect(await budgetService.budgetSnapshot(h.ctx, '2026-12')).toEqual([
      { agentId: 'invoice-review', stage: 'production', limitMicroUsd: 7_000_000, spentMicroUsd: 250_000 },
      { agentId: 'not-registered', stage: 'production', limitMicroUsd: 10_000_000, spentMicroUsd: 250_000 },
    ]);
  });

  it('moves the last activity day forward only', async () => {
    const h = await seeded();
    const lastDay = async () => (await h.ctx.store.get('registry', 'AGENT#invoice-review', 'ACTIVITY'))?.lastDay;
    expect(await lastDay()).toBeUndefined();
    await importDailySummary(h.ctx, summary('invoice-review', '2026-11-20'));
    expect(await lastDay()).toBe('2026-11-20');
    await importDailySummary(h.ctx, summary('invoice-review', '2026-11-10'));
    expect(await lastDay()).toBe('2026-11-20');
    await importDailySummary(h.ctx, summary('invoice-review', '2026-12-01', { stage: 'sandbox' }));
    expect(await lastDay()).toBe('2026-12-01');
  });

  it('retries budget counter updates under contention and propagates storage failures', async () => {
    const h = await seeded();
    await importDailySummary(h.ctx, summary('invoice-review', '2026-12-01'));
    const injected = failNext(h.ctx.store, 'transact', 2);
    await importDailySummary(h.ctx, summary('invoice-review', '2026-12-02'));
    expect(injected.injected).toBe(2);
    expect((await budgetService.orgCounter(h.ctx, '2026-12'))!.spentMicroUsd).toBe(500_000);
    h.ctx.store.unavailable = true;
    expect(await errorOf(importDailySummary(h.ctx, summary('invoice-review', '2026-12-03')))).toBeInstanceOf(StoreUnavailableError);
  });

  it('records a summary and its spend together or not at all, so a retry after a failure is not a duplicate', async () => {
    const h = await seeded();
    failNext(h.ctx.store, 'transact', 8);
    expect(await errorOf(importDailySummary(h.ctx, summary('invoice-review', '2026-12-01')))).toMatchObject({ code: 'conflict', retryable: true });
    expect(await h.ctx.store.get('runs', 'IMPORT#import-invoice-review-production-2026-12-01', 'META')).toBeUndefined();
    expect(await budgetService.orgCounter(h.ctx, '2026-12')).toBeUndefined();
    expect(await importDailySummary(h.ctx, summary('invoice-review', '2026-12-01'))).toBe('imported');
    expect((await budgetService.orgCounter(h.ctx, '2026-12'))!.spentMicroUsd).toBe(250_000);
    expect(await importDailySummary(h.ctx, summary('invoice-review', '2026-12-01'))).toBe('duplicate');
    expect((await budgetService.orgCounter(h.ctx, '2026-12'))!.spentMicroUsd).toBe(250_000);
  });
});
