// SPDX-License-Identifier: Apache-2.0
// Direct tests of run telemetry: registration, heartbeats and events, completion, outcomes and stale runs.
import { describe, expect, it } from 'vitest';
import { workloadFromRoleArn } from '../../../scripts/local/harness';
import { governedReleaseScenario } from '../../../scripts/local/scenario';
import * as runService from '../src/services/runs';
import * as lifecycleService from '../src/services/lifecycle';
import { activateDoc, errorOf, failNext, setup, testClock } from './service-fixtures';

async function ready(opts: { queue?: boolean } = {}) {
  const clock = testClock('2026-12-02T10:00:00.000Z');
  const h = await setup({ clock });
  const published: Array<{ q: string; msg: { id: string; payload: Record<string, unknown> } }> = [];
  if (opts.queue) h.ctx.queue = { publish: async (q, msg) => void published.push({ q, msg }) };
  const s = await governedReleaseScenario(h);
  const prod = workloadFromRoleArn(s.prodRoleArn, s.prodRoleId);
  const sbx = workloadFromRoleArn(s.sandboxRoleArn, s.sandboxRoleId);
  const start = async (key: string, p = prod) => (await runService.startRun(h.ctx, p, { idempotencyKey: key })).body.runId;
  return { h, clock, s, prod, sbx, start, published };
}

describe('runs: start', () => {
  it('validates the request and identity before registering', async () => {
    const { h, prod } = await ready();
    expect(await errorOf(runService.startRun(h.ctx, prod, { idempotencyKey: '' }))).toMatchObject({ code: 'validation_failed' });
    expect(await errorOf(runService.startRun(h.ctx, prod, null as never))).toMatchObject({ code: 'validation_failed' });
    expect(await errorOf(runService.startRun(h.ctx, prod, { idempotencyKey: 'k', externalRef: 'x'.repeat(201) }))).toMatchObject({ message: 'externalRef must be a string up to 200 characters' });
    expect(await errorOf(runService.startRun(h.ctx, prod, { idempotencyKey: 'k', externalRef: 5 as never }))).toMatchObject({ code: 'validation_failed' });
    const stranger = workloadFromRoleArn('arn:aws:iam::111111111111:role/stranger', 'AROASTRANGER0000001');
    expect(await errorOf(runService.startRun(h.ctx, stranger, { idempotencyKey: 'k' }))).toMatchObject({ code: 'unregistered_principal', status: 403 });
  });

  it('registers a run against the active release and replays it for the same key', async () => {
    const { h, s, prod } = await ready();
    const r = await runService.startRun(h.ctx, prod, { idempotencyKey: 'run-1', externalRef: 'job-7' });
    expect(r).toMatchObject({ status: 201, replayed: false, body: { agentId: s.agentId, stage: 'production', releaseId: s.releaseId, limits: { maxToolCalls: 20 } } });
    const stored = await runService.getRun(h.ctx, r.body.runId);
    expect(stored).toMatchObject({ status: 'running', externalRef: 'job-7', startedAt: '2026-12-02T10:00:00.000Z', revision: 1, modelCalls: 0 });
    expect(await h.ctx.store.get('ledger', `CONC#${s.agentId}#production`, 'COUNTER')).toMatchObject({ active: 1 });
    const replay = await runService.startRun(h.ctx, prod, { idempotencyKey: 'run-1', externalRef: 'job-7' });
    expect(replay).toMatchObject({ replayed: true, body: { runId: r.body.runId } });
    expect(await errorOf(runService.startRun(h.ctx, prod, { idempotencyKey: 'run-1', externalRef: 'job-8' }))).toMatchObject({ code: 'idempotency_conflict' });
    const record = runService.toRunRecord(stored!);
    expect(record).not.toHaveProperty('limits');
    expect(record).not.toHaveProperty('revision');
    expect(record).not.toHaveProperty('pk');
    expect(await runService.getRun(h.ctx, 'not-a-run-id')).toBeUndefined();
  });

  it('enforces the concurrency limit, leaving the refused key retryable', async () => {
    const { h, s, start, prod } = await ready();
    const runs = [];
    for (let i = 0; i < 5; i++) runs.push(await start(`c-${i}`));
    expect(await errorOf(runService.startRun(h.ctx, prod, { idempotencyKey: 'c-5' }))).toMatchObject({ code: 'concurrency_limit_exceeded', status: 429 });
    await runService.completeRun(h.ctx, prod, runs[0]!, { technicalStatus: 'succeeded' });
    expect((await runService.startRun(h.ctx, prod, { idempotencyKey: 'c-5' })).replayed).toBe(false);
    expect((await h.ctx.store.get('ledger', `CONC#${s.agentId}#production`, 'COUNTER'))!.active).toBe(5);
  });

  it('records a policy denial of run.start as a definitive, replayed decision', async () => {
    const { h, prod } = await ready();
    await activateDoc(
      h,
      `---\nkind: PolicySet\nschemaVersion: 1\nid: freeze\nscope:\n  level: business_unit\n  businessUnitId: finance\nrules:\n  - id: no-prod-runs\n    action: run.start\n    match: {stage: production}\n    effect: deny\n---\n# Finance run freeze\n`,
    );
    const e = await errorOf(runService.startRun(h.ctx, prod, { idempotencyKey: 'frozen' }));
    expect(e).toMatchObject({ status: 403 });
    expect(e.message).toMatch(/run start denied \(freeze\/no-prod-runs\)/);
    const replay = await runService.startRun(h.ctx, prod, { idempotencyKey: 'frozen' });
    expect(replay).toMatchObject({ status: 403, replayed: true });
    const audit = h.ctx.store.dump().audit!.filter((a) => a.action === 'run.start');
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ outcome: 'denied' });
  });
});

describe('runs: heartbeat and telemetry', () => {
  it('validates events', async () => {
    const { h, prod, start } = await ready();
    const runId = await start('r');
    const ev = { eventId: 'e1', type: 'step' as const, at: 'now' };
    expect(await errorOf(runService.heartbeat(h.ctx, prod, runId, Array.from({ length: 51 }, (_, i) => ({ ...ev, eventId: `e${i}` }))))).toMatchObject({ message: 'events must be an array of at most 50 items' });
    expect(await errorOf(runService.heartbeat(h.ctx, prod, runId, 'x' as never))).toMatchObject({ code: 'validation_failed' });
    expect(await errorOf(runService.heartbeat(h.ctx, prod, runId, [{ ...ev, eventId: 'bad id' }]))).toMatchObject({ message: 'eventId must be 1-100 safe characters' });
    expect(await errorOf(runService.heartbeat(h.ctx, prod, runId, [{ ...ev, type: 'log' as never }]))).toMatchObject({ message: 'unsupported telemetry event type' });
    const attributes = Object.fromEntries(Array.from({ length: 21 }, (_, i) => [`k${i}`, i]));
    expect(await errorOf(runService.heartbeat(h.ctx, prod, runId, [{ ...ev, attributes }]))).toMatchObject({ message: 'at most 20 attributes per event' });
  });

  it('updates the heartbeat and stores sanitised events once', async () => {
    const { h, clock, prod, start } = await ready();
    const runId = await start('r');
    clock.advance(60_000);
    const r = await runService.heartbeat(h.ctx, prod, runId, [
      { eventId: 'e1', type: 'step', at: 'x'.repeat(60), attributes: { ok: true, n: 3, long: 'v'.repeat(300), 'bad key!': 'dropped', nested: { a: 1 } as never } },
      { eventId: 'e2', type: 'note', at: 5 as never },
    ]);
    expect(r).toEqual({ accepted: 2 });
    expect((await runService.getRun(h.ctx, runId))!.lastHeartbeatAt).toBe('2026-12-02T10:01:00.000Z');
    const e1 = await h.ctx.store.get('runs', `RUN#${runId}`, 'EVENT#e1');
    expect(e1).toMatchObject({ type: 'step', selfReported: true, receivedAt: '2026-12-02T10:01:00.000Z' });
    expect(e1!.at).toHaveLength(40);
    expect(e1!.attributes).toEqual({ ok: true, n: 3, long: 'v'.repeat(256) });
    expect((await h.ctx.store.get('runs', `RUN#${runId}`, 'EVENT#e2'))!.at).toBe('');
    // Duplicate delivery is a no-op.
    const dup = await runService.ingestTelemetryEvent(h.ctx, { runId, agentId: 'invoice-review', stage: 'production', event: { eventId: 'e1', type: 'step', at: 'changed' } });
    expect(dup).toBe('duplicate');
    expect((await h.ctx.store.get('runs', `RUN#${runId}`, 'EVENT#e1'))!.at).toHaveLength(40);
    // Defaults to no events.
    expect(await runService.heartbeat(h.ctx, prod, runId)).toEqual({ accepted: 0 });
  });

  it('publishes events to the telemetry queue when one is configured', async () => {
    const { h, prod, start, published } = await ready({ queue: true });
    const runId = await start('r');
    await runService.heartbeat(h.ctx, prod, runId, [{ eventId: 'e1', type: 'heartbeat', at: 't' }]);
    expect(published).toHaveLength(1);
    expect(published[0]).toMatchObject({ q: 'telemetry', msg: { type: 'telemetry.event', id: `${runId}:e1`, payload: { runId, stage: 'production' } } });
    expect(await h.ctx.store.get('runs', `RUN#${runId}`, 'EVENT#e1')).toBeUndefined();
  });

  it('does not let a workload touch another stage’s runs', async () => {
    const { h, sbx, start } = await ready();
    const runId = await start('r');
    expect(await errorOf(runService.heartbeat(h.ctx, sbx, runId, []))).toMatchObject({ code: 'run_not_found' });
    expect(await errorOf(runService.reportOutcome(h.ctx, sbx, runId, { outcomeId: 'o', type: 'x', success: true }))).toMatchObject({ code: 'run_not_found' });
    expect(await errorOf(runService.completeRun(h.ctx, sbx, runId, { technicalStatus: 'succeeded' }))).toMatchObject({ code: 'run_not_found' });
  });

  it('does not bump the heartbeat of a finished run', async () => {
    const { h, clock, prod, start } = await ready();
    const runId = await start('r');
    await runService.completeRun(h.ctx, prod, runId, { technicalStatus: 'failed' });
    const before = await runService.getRun(h.ctx, runId);
    clock.advance(60_000);
    await runService.heartbeat(h.ctx, prod, runId, []);
    expect(await runService.getRun(h.ctx, runId)).toEqual(before);
  });
});

describe('runs: completion', () => {
  it('validates statuses', async () => {
    const { h, prod, start } = await ready();
    const runId = await start('r');
    expect(await errorOf(runService.completeRun(h.ctx, prod, runId, { technicalStatus: 'done' as never }))).toMatchObject({ message: 'technicalStatus must be succeeded, failed or cancelled' });
    expect(await errorOf(runService.completeRun(h.ctx, prod, runId, undefined as never))).toMatchObject({ code: 'validation_failed' });
    expect(await errorOf(runService.completeRun(h.ctx, prod, runId, { technicalStatus: 'succeeded', functionalStatus: 'great' as never }))).toMatchObject({ message: 'invalid functionalStatus' });
  });

  it('completes once, releases the slot, replays the same status and rejects a different one', async () => {
    const { h, s, prod, start } = await ready();
    const runId = await start('r');
    const done = await runService.completeRun(h.ctx, prod, runId, { technicalStatus: 'succeeded', functionalStatus: 'passed' });
    expect(done).toMatchObject({ status: 'succeeded', selfReportedStatus: 'succeeded', functionalStatus: 'passed', completedAt: '2026-12-02T10:00:00.000Z' });
    expect((await h.ctx.store.get('ledger', `CONC#${s.agentId}#production`, 'COUNTER'))!.active).toBe(0);
    expect((await runService.completeRun(h.ctx, prod, runId, { technicalStatus: 'succeeded' })).status).toBe('succeeded');
    expect(await errorOf(runService.completeRun(h.ctx, prod, runId, { technicalStatus: 'cancelled' }))).toMatchObject({ code: 'conflict', message: 'run already succeeded' });
  });

  it('lets a suspended agent report completion of its own runs only', async () => {
    const { h, s, prod, start } = await ready();
    const runId = await start('r');
    await lifecycleService.suspendAgent(h.ctx, s.agentId, 'incident', 'cto');
    expect(await errorOf(runService.completeRun(h.ctx, prod, 'run_00000000000000000000000000', { technicalStatus: 'cancelled' }))).toMatchObject({ code: 'run_not_found' });
    expect(await errorOf(runService.heartbeat(h.ctx, prod, runId, []))).toMatchObject({ code: 'agent_suspended' });
    const done = await runService.completeRun(h.ctx, prod, runId, { technicalStatus: 'cancelled' });
    expect(done.status).toBe('cancelled');
    // A retired agent may not.
    await lifecycleService.retireAgent(h.ctx, s.agentId, 'cto');
    expect(await errorOf(runService.completeRun(h.ctx, prod, runId, { technicalStatus: 'cancelled' }))).toMatchObject({ code: 'agent_retired' });
  });

  it('marks stale runs unknown, releases their slots, and still accepts a late completion', async () => {
    const { h, s, clock, prod, start } = await ready();
    const stale = await start('stale');
    clock.advance(20 * 60_000);
    const fresh = await start('fresh');
    clock.advance(15 * 60_000);
    expect(await runService.markStaleRuns(h.ctx, 30)).toBe(1);
    expect((await runService.getRun(h.ctx, stale))!.status).toBe('unknown');
    expect((await runService.getRun(h.ctx, fresh))!.status).toBe('running');
    expect((await h.ctx.store.get('ledger', `CONC#${s.agentId}#production`, 'COUNTER'))!.active).toBe(1);
    expect(await runService.markStaleRuns(h.ctx, 30)).toBe(0);
    const late = await runService.completeRun(h.ctx, prod, stale, { technicalStatus: 'succeeded' });
    expect(late.status).toBe('succeeded');
    expect((await h.ctx.store.get('ledger', `CONC#${s.agentId}#production`, 'COUNTER'))!.active).toBe(1);
  });

  it('finds stale runs from previous days', async () => {
    const clock = testClock('2026-12-01T23:50:00.000Z');
    const h = await setup({ clock });
    const s = await governedReleaseScenario(h);
    const prod = workloadFromRoleArn(s.prodRoleArn, s.prodRoleId);
    const runId = (await runService.startRun(h.ctx, prod, { idempotencyKey: 'k' })).body.runId;
    clock.set('2026-12-02T01:00:00.000Z');
    expect(await runService.markStaleRuns(h.ctx, 30)).toBe(1);
    expect((await runService.getRun(h.ctx, runId))!.status).toBe('unknown');
  });
});

describe('runs: outcomes and mutation', () => {
  it('validates, stores once, replays identical content and rejects different content', async () => {
    const { h, prod, start } = await ready();
    const runId = await start('r');
    expect(await errorOf(runService.reportOutcome(h.ctx, prod, runId, { outcomeId: 'bad id', type: 'x', success: true }))).toMatchObject({ message: 'outcomeId must be 1-100 safe characters' });
    expect(await errorOf(runService.reportOutcome(h.ctx, prod, runId, null as never))).toMatchObject({ code: 'validation_failed' });
    expect(await errorOf(runService.reportOutcome(h.ctx, prod, runId, { outcomeId: 'o1', type: 'CamelCase', success: true }))).toMatchObject({ message: 'type must be a snake_case identifier' });
    expect(await errorOf(runService.reportOutcome(h.ctx, prod, runId, { outcomeId: 'o1', type: 'x', success: 'yes' as never }))).toMatchObject({ message: 'success must be boolean' });

    const first = await runService.reportOutcome(h.ctx, prod, runId, { outcomeId: 'o1', type: 'invoice_accepted', success: true, value: 3, unit: 'u'.repeat(40) });
    expect(first.status).toBe(201);
    expect(first.body).toMatchObject({ outcomeId: 'o1', type: 'invoice_accepted', success: true, value: 3, source: 'self_reported', businessUnitId: 'finance' });
    expect((first.body as { unit: string }).unit).toHaveLength(30);
    const replay = await runService.reportOutcome(h.ctx, prod, runId, { outcomeId: 'o1', type: 'invoice_accepted', success: true, value: 99 });
    expect(replay).toMatchObject({ status: 200, body: { value: 3 } });
    expect(await errorOf(runService.reportOutcome(h.ctx, prod, runId, { outcomeId: 'o1', type: 'invoice_accepted', success: false }))).toMatchObject({ code: 'idempotency_conflict', status: 409 });
    expect(await errorOf(runService.reportOutcome(h.ctx, prod, runId, { outcomeId: 'o1', type: 'other_type', success: true }))).toMatchObject({ code: 'idempotency_conflict' });
    const nonFinite = await runService.reportOutcome(h.ctx, prod, runId, { outcomeId: 'o2', type: 'x', success: false, value: Infinity, unit: 7 as never });
    expect(nonFinite.body).toMatchObject({ value: undefined, unit: undefined });
  });

  it('mutateRun reports missing runs and exhausted retries', async () => {
    const { h, start } = await ready();
    expect(await errorOf(runService.mutateRun(h.ctx, 'run_00000000000000000000000000', (r) => r))).toMatchObject({ code: 'run_not_found' });
    const runId = await start('r');
    failNext(h.ctx.store, 'put', 10, ([table, item]) => table === 'runs' && (item as { sk: string }).sk === 'META');
    expect(await errorOf(runService.mutateRun(h.ctx, runId, (r) => ({ ...r, toolCalls: 1 })))).toMatchObject({ code: 'conflict', retryable: true, message: 'run update contention' });
    expect((await runService.getRun(h.ctx, runId))!.toolCalls).toBe(0);
  });
});
