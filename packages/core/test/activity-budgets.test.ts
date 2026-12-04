// SPDX-License-Identifier: Apache-2.0
// Recorded usage and cost (one figure per use case per month, entered by people) and monthly limits compared
// with what has been recorded. Nothing here reads from a provider.
import { describe, expect, it } from 'vitest';
import * as activity from '../src/services/activity';
import { budgetSnapshots, useCaseLimit } from '../src/services/budgets';
import { errorOf, days, detail, ok, organisation, pathOf, refused, register, tick, type Org } from './domain-fixtures';

const put = (org: Org, who: string, id: string, month: string, body: unknown) => org.as(who).put(pathOf(id, `/activity/${month}`), body);
const AUD = 1_000_000;

describe('recording a month', () => {
  it('stores the figures with who entered them, when and where they came from', async () => {
    const org = await organisation();
    const u = await register(org, {}, { alreadyInUse: true });
    tick(org);
    const record = ok(await put(org, 'cfo', u.useCaseId, '2026-11', { uses: 420, activeUsers: 35, costMicros: 1_250 * AUD, note: '  From the November invoice  ' }));
    expect(record).toEqual({ useCaseId: u.useCaseId, month: '2026-11', uses: 420, activeUsers: 35, costMicros: 1_250_000_000, source: 'manual', note: 'From the November invoice', recordedBy: 'cfo', recordedAt: '2026-12-02T10:00:01.000Z', version: 1 });
    const [event] = await org.audit({ useCaseId: u.useCaseId });
    expect(event).toMatchObject({
      action: 'activity.record',
      actor: { type: 'human', id: 'cfo' },
      target: { type: 'activity', id: `${u.useCaseId}/2026-11` },
      details: { uses: 420, costMicros: 1_250_000_000, source: 'manual', previousUses: null, previousCostMicros: null },
    });
    expect(await detail(org, u.useCaseId)).toMatchObject({ lastActivityMonth: '2026-11', budget: { month: '2026-12', spentMicros: 0 } });
  });

  it('treats what is left out as nothing recorded: no uses, no cost, people not reported', async () => {
    const org = await organisation();
    const u = await register(org);
    expect(ok(await put(org, 'cto', u.useCaseId, '2026-12', {}))).toMatchObject({ uses: 0, activeUsers: null, costMicros: 0, source: 'manual', version: 1 });
    expect(ok(await put(org, 'cto', u.useCaseId, '2026-11', { costMicros: 5 * AUD, activeUsers: null, note: '   ', source: 'import' }))).toMatchObject({ uses: 0, activeUsers: null, costMicros: 5_000_000, source: 'import' });
    expect(ok(await org.as('cto').get(pathOf(u.useCaseId, '/activity')))[0]).not.toHaveProperty('note');
  });

  it('accepts the current month and the 24 before it, and nothing outside that', async () => {
    const org = await organisation();
    const u = await register(org);
    for (const month of ['2026-12', '2026-01', '2025-06', '2024-12']) expect((await put(org, 'cto', u.useCaseId, month, { uses: 1 })).status, month).toBe(200);
    expect(refused(await put(org, 'cto', u.useCaseId, '2027-01', { uses: 1 }), 422, 'validation_failed').message).toBe('figures cannot be recorded for a month that has not started');
    refused(await put(org, 'cto', u.useCaseId, '2030-06', { uses: 1 }), 422, 'validation_failed');
    expect(refused(await put(org, 'cto', u.useCaseId, '2024-11', { uses: 1 }), 422, 'validation_failed').message).toBe('figures can be recorded for the last 24 months');
    refused(await put(org, 'cto', u.useCaseId, '2019-01', { uses: 1 }), 422, 'validation_failed');
    // The window moves with the calendar: next month opens on the first, and the oldest month closes.
    days(org, 30); // 2027-01-01
    expect((await put(org, 'cto', u.useCaseId, '2027-01', { uses: 1 })).status).toBe(200);
    refused(await put(org, 'cto', u.useCaseId, '2024-12', { uses: 1 }), 422, 'validation_failed');
  });

  it('rejects a month that is not YYYY-MM', async () => {
    const org = await organisation();
    const u = await register(org);
    for (const month of ['2026-13', '2026-00', '2026-1', '26-11', 'november', '2026-11-01', '2026_11']) {
      const e = refused(await put(org, 'cto', u.useCaseId, month, { uses: 1 }), 422, 'validation_failed');
      expect(e.message, month).toBe('month must be YYYY-MM');
    }
    expect(ok(await org.as('cto').get(pathOf(u.useCaseId, '/activity')))).toEqual([]);
  });

  it('rejects figures that are negative, fractional, not numbers or absurdly large', async () => {
    const org = await organisation();
    const u = await register(org);
    const bad: Array<[Record<string, unknown>, string]> = [
      [{ uses: -1 }, 'uses must be a whole number from 0 to 1000000000'],
      [{ uses: 1.5 }, 'uses must be a whole number from 0 to 1000000000'],
      [{ uses: '12' }, 'uses must be a whole number from 0 to 1000000000'],
      [{ uses: 1_000_000_001 }, 'uses must be a whole number from 0 to 1000000000'],
      [{ activeUsers: -3 }, 'activeUsers must be a whole number from 0 to 10000000'],
      [{ activeUsers: 2.5 }, 'activeUsers must be a whole number from 0 to 10000000'],
      [{ costMicros: -1 }, 'costMicros must be a whole number from 0 to 1000000000000000'],
      [{ costMicros: 12.34 }, 'costMicros must be a whole number from 0 to 1000000000000000'],
      [{ costMicros: '1000000' }, 'costMicros must be a whole number from 0 to 1000000000000000'],
      [{ costMicros: 1e16 }, 'costMicros must be a whole number from 0 to 1000000000000000'],
      [{ uses: 1, note: 'x'.repeat(301) }, 'note must be text of at most 300 characters'],
      [{ uses: 1, note: 42 }, 'note must be text of at most 300 characters'],
    ];
    for (const [body, message] of bad) expect(refused(await put(org, 'cto', u.useCaseId, '2026-11', body), 422, 'validation_failed').message, JSON.stringify(body)).toBe(message);
    expect(ok(await org.as('cto').get(pathOf(u.useCaseId, '/activity')))).toEqual([]);
    expect(await org.audit({ action: 'activity.record' })).toEqual([]);
  });

  it('refuses synthetic figures and unknown sources through the API', async () => {
    const org = await organisation();
    const u = await register(org);
    for (const source of ['synthetic-demo', 'provider', '', 7]) {
      const e = refused(await put(org, 'cto', u.useCaseId, '2026-11', { uses: 1, source }), 422, 'validation_failed');
      expect(e.message).toBe('source must be manual or import');
    }
    // Only demo seeding, which does not go through the API, may write synthetic figures, and they are labelled.
    const seeded = await activity.putMonth(org.ctx, u.useCaseId, '2026-11', { uses: 9, source: 'synthetic-demo' }, 'demo-seed', { allowSynthetic: true });
    expect(seeded.source).toBe('synthetic-demo');
    expect((await org.audit({ useCaseId: u.useCaseId, action: 'activity.record' }))[0]!.actor).toEqual({ type: 'system', id: 'demo-seed' });
    expect(await errorOf(activity.putMonth(org.ctx, u.useCaseId, '2026-10', { uses: 9, source: 'synthetic-demo' }, 'demo-seed'))).toMatchObject({ code: 'validation_failed' });
  });

  it('answers 404 for a use case that is not there', async () => {
    const org = await organisation();
    refused(await put(org, 'cto', 'no-such-use-case', '2026-11', { uses: 1 }), 404, 'not_found');
    refused(await org.as('cto').get(pathOf('no-such-use-case', '/activity')), 404, 'not_found');
  });
});

describe('correcting a month', () => {
  it('replaces the figures, counts the version up and keeps what it said before in the audit trail', async () => {
    const org = await organisation();
    const u = await register(org);
    ok(await put(org, 'owner', u.useCaseId, '2026-11', { uses: 100, activeUsers: 10, costMicros: 300 * AUD }));
    tick(org);
    const corrected = ok(await put(org, 'cfo', u.useCaseId, '2026-11', { uses: 120, costMicros: 280 * AUD, source: 'import', note: 'Corrected from the bill' }));
    expect(corrected).toMatchObject({ uses: 120, activeUsers: null, costMicros: 280_000_000, source: 'import', note: 'Corrected from the bill', recordedBy: 'cfo', recordedAt: '2026-12-02T10:00:01.000Z', version: 2 });
    tick(org);
    expect(ok(await put(org, 'cfo', u.useCaseId, '2026-11', { uses: 0, costMicros: 0 })).version).toBe(3);
    expect(ok(await org.as('ceo').get(pathOf(u.useCaseId, '/activity')))).toMatchObject([{ month: '2026-11', uses: 0, costMicros: 0, version: 3 }]);
    const events = await org.audit({ useCaseId: u.useCaseId });
    expect(events.filter((e) => e.action.startsWith('activity.')).map((e) => [e.action, e.actor.id, e.details])).toEqual([
      ['activity.correct', 'cfo', { uses: 0, costMicros: 0, source: 'manual', previousUses: 120, previousCostMicros: 280_000_000 }],
      ['activity.correct', 'cfo', { uses: 120, costMicros: 280_000_000, source: 'import', previousUses: 100, previousCostMicros: 300_000_000 }],
      ['activity.record', 'owner', { uses: 100, costMicros: 300_000_000, source: 'manual', previousUses: null, previousCostMicros: null }],
    ]);
  });

  it('a rejected correction leaves the month as it was', async () => {
    const org = await organisation();
    const u = await register(org);
    ok(await put(org, 'cto', u.useCaseId, '2026-11', { uses: 100, costMicros: 300 * AUD }));
    refused(await put(org, 'cto', u.useCaseId, '2026-11', { uses: 100, costMicros: -300 }), 422, 'validation_failed');
    expect(ok(await org.as('ceo').get(pathOf(u.useCaseId, '/activity')))).toMatchObject([{ uses: 100, costMicros: 300_000_000, version: 1 }]);
  });

  it('two people correcting the same month at once both land, one after the other', async () => {
    const org = await organisation();
    const u = await register(org);
    const results = await Promise.all([put(org, 'cto', u.useCaseId, '2026-11', { uses: 1 }), put(org, 'cfo', u.useCaseId, '2026-11', { uses: 2 }), put(org, 'owner', u.useCaseId, '2026-11', { uses: 3 })]);
    expect(results.map((r) => r.status)).toEqual([200, 200, 200]);
    expect(results.map((r) => r.body.data.version).sort()).toEqual([1, 2, 3]);
    expect(ok(await org.as('ceo').get(pathOf(u.useCaseId, '/activity')))).toHaveLength(1);
  });
});

describe('reading figures', () => {
  async function recorded() {
    const org = await organisation();
    const a = await register(org, { name: 'Alpha' });
    const b = await register(org, { name: 'Bravo' });
    ok(await put(org, 'cto', 'alpha', '2026-10', { uses: 10, costMicros: 100 * AUD }));
    ok(await put(org, 'cto', 'alpha', '2026-12', { uses: 30, costMicros: 300 * AUD }));
    ok(await put(org, 'cto', 'alpha', '2026-11', { uses: 20, costMicros: 200 * AUD }));
    ok(await put(org, 'cto', 'bravo', '2026-11', { uses: 7, activeUsers: 3, costMicros: 70 * AUD }));
    return { org, a, b };
  }

  it('lists a use case’s months, newest first', async () => {
    const { org } = await recorded();
    const months = ok(await org.as('owner').get(pathOf('alpha', '/activity')));
    expect(months.map((r: { month: string; uses: number }) => [r.month, r.uses])).toEqual([['2026-12', 30], ['2026-11', 20], ['2026-10', 10]]);
    for (const key of ['pk', 'sk', 'gsi1pk', 'gsi1sk', 'revision']) expect(months[0]).not.toHaveProperty(key);
    expect(ok(await org.as('owner').get(pathOf('bravo', '/activity')))).toHaveLength(1);
  });

  it('lists one month across use cases, the current month unless another is asked for', async () => {
    const { org } = await recorded();
    const november = await org.as('ceo').get('/api/v1/activity?month=2026-11');
    expect(november.body.data.map((r: { useCaseId: string; costMicros: number }) => [r.useCaseId, r.costMicros])).toEqual([['alpha', 200_000_000], ['bravo', 70_000_000]]);
    expect(november.body.meta).toEqual({ count: 2, month: '2026-11' });
    const current = await org.as('ceo').get('/api/v1/activity');
    expect(current.body.meta).toEqual({ count: 1, month: '2026-12' });
    expect(current.body.data).toMatchObject([{ useCaseId: 'alpha', month: '2026-12' }]);
    expect((await org.as('ceo').get('/api/v1/activity?month=2026-09')).body).toEqual({ data: [], meta: { count: 0, month: '2026-09' } });
    refused(await org.as('ceo').get('/api/v1/activity?month=2026-9'), 422, 'validation_failed');
    refused(await org.as('ceo').get('/api/v1/activity?month=last'), 422, 'validation_failed');
  });

  it('reads ranges of months inclusively', async () => {
    const { org } = await recorded();
    const range = async (from: string, to: string) => (await activity.listRange(org.ctx, from, to)).map((r) => `${r.useCaseId}@${r.month}`);
    expect(await range('2026-11', '2026-12')).toEqual(['alpha@2026-11', 'bravo@2026-11', 'alpha@2026-12']);
    expect(await range('2026-10', '2026-10')).toEqual(['alpha@2026-10']);
    expect(await range('2025-01', '2026-09')).toEqual([]);
    expect(await activity.listAllActivity(org.ctx)).toHaveLength(4);
    expect(activity.monthsBefore('2026-12', 24)).toBe('2024-12');
    expect(activity.monthsBefore('2026-01', 1)).toBe('2025-12');
    expect(activity.monthsBefore('2026-03', 0)).toBe('2026-03');
  });
});

describe('budgets', () => {
  async function withSpend() {
    const org = await organisation();
    await register(org, { name: 'Alpha' }, { alreadyInUse: true });
    await register(org, { name: 'Bravo' }, { alreadyInUse: true });
    await register(org, { name: 'Charlie' });
    ok(await put(org, 'cfo', 'alpha', '2026-12', { costMicros: 250 * AUD }));
    ok(await put(org, 'cfo', 'bravo', '2026-12', { costMicros: 900 * AUD }));
    ok(await put(org, 'cfo', 'bravo', '2026-11', { costMicros: 5_000 * AUD })); // last month does not count
    return org;
  }
  const rows = (view: { useCases: Array<{ useCaseId: string; limitMicros: number; explicit: boolean; spentMicros: number }> }) => view.useCases.map((u) => [u.useCaseId, u.limitMicros, u.explicit, u.spentMicros]);

  it('a new workspace has no limits: 0 means none has been set', async () => {
    const org = await withSpend();
    const view = ok(await org.as('owner').get('/api/v1/budgets'));
    expect(view).toMatchObject({ month: '2026-12', organisationMonthlyLimitMicros: 0, organisationSpentMicros: 1_150_000_000, defaultUseCaseMonthlyLimitMicros: 0, alertThresholdPercent: 80, revision: 1 });
    expect(rows(view)).toEqual([['alpha', 0, false, 250_000_000], ['bravo', 0, false, 900_000_000], ['charlie', 0, false, 0]]);
    expect(view.useCases[0].name).toBe('Alpha');
    // With no limit nothing is over budget and no percentage is invented.
    const cfo = ok(await org.as('cfo').get('/api/v1/dashboards/cfo'));
    const kpi = (title: string) => cfo.widgets.find((w: { title: string }) => w.title === title).values[0].value;
    expect(kpi('Over budget this month')).toBe(0);
    expect(kpi('Budget used this month')).toBeNull();
  });

  it('the default limit applies to every use case without one of its own', async () => {
    const org = await withSpend();
    tick(org);
    const view = ok(await org.as('cfo').put('/api/v1/budgets', { organisationMonthlyLimitMicros: 5_000 * AUD, defaultUseCaseMonthlyLimitMicros: 500 * AUD, useCases: [{ useCaseId: 'alpha', monthlyLimitMicros: 1_000 * AUD }], alertThresholdPercent: 75, expectedRevision: 1 }));
    expect(view).toMatchObject({ organisationMonthlyLimitMicros: 5_000_000_000, organisationSpentMicros: 1_150_000_000, defaultUseCaseMonthlyLimitMicros: 500_000_000, alertThresholdPercent: 75, revision: 2 });
    expect(rows(view)).toEqual([['alpha', 1_000_000_000, true, 250_000_000], ['bravo', 500_000_000, false, 900_000_000], ['charlie', 500_000_000, false, 0]]);
    expect(ok(await org.as('ceo').get('/api/v1/budgets'))).toEqual(view);
    expect((await detail(org, 'alpha')).budget).toEqual({ month: '2026-12', limitMicros: 1_000_000_000, spentMicros: 250_000_000 });
    expect((await detail(org, 'bravo')).budget).toEqual({ month: '2026-12', limitMicros: 500_000_000, spentMicros: 900_000_000 });
    const [event] = await org.audit({ action: 'settings.budgets.change' });
    expect(event).toMatchObject({ actor: { type: 'human', id: 'cfo' }, target: { type: 'settings', id: 'budgets' }, details: { revision: 2 }, at: '2026-12-02T10:00:01.000Z' });
  });

  it('shows what is over its limit; the limit itself stops nothing', async () => {
    const org = await withSpend();
    ok(await org.as('cfo').put('/api/v1/budgets', { organisationMonthlyLimitMicros: 1_000 * AUD, defaultUseCaseMonthlyLimitMicros: 500 * AUD }));
    const cfo = ok(await org.as('cfo').get('/api/v1/dashboards/cfo'));
    const widget = (title: string) => cfo.widgets.find((w: { title: string }) => w.title === title);
    expect(widget('Over budget this month').values[0].value).toBe(1);
    expect(widget('Budget used this month').values[0].value).toBe(115); // 1,150 of 1,000 for the organisation
    expect(widget('Budget used this month by use case').series.map((s: { key: string; values: Array<{ value: number }> }) => [s.key, s.values[0]!.value])).toEqual([['bravo', 180], ['alpha', 50], ['charlie', 0]]);
    // Recording more cost is not refused.
    expect((await put(org, 'cfo', 'bravo', '2026-12', { costMicros: 9_000 * AUD })).status).toBe(200);
    // A limit exactly met is not over.
    ok(await put(org, 'cfo', 'bravo', '2026-12', { costMicros: 500 * AUD }));
    expect(ok(await org.as('cfo').get('/api/v1/dashboards/cfo')).widgets.find((w: { title: string }) => w.title === 'Over budget this month').values[0].value).toBe(0);
  });

  it('a change keeps the limits it does not mention, and a limit of 0 takes a use case back to the default', async () => {
    const org = await withSpend();
    ok(await org.as('cfo').put('/api/v1/budgets', { organisationMonthlyLimitMicros: 5_000 * AUD, defaultUseCaseMonthlyLimitMicros: 500 * AUD, useCases: [{ useCaseId: 'alpha', monthlyLimitMicros: 1_000 * AUD }, { useCaseId: 'bravo', monthlyLimitMicros: 2_000 * AUD }] }));
    const after = ok(await org.as('cfo').put('/api/v1/budgets', { useCases: [{ useCaseId: 'charlie', monthlyLimitMicros: 300 * AUD }] }));
    expect(after).toMatchObject({ organisationMonthlyLimitMicros: 5_000_000_000, defaultUseCaseMonthlyLimitMicros: 500_000_000, alertThresholdPercent: 80, revision: 3 });
    expect(rows(after).map(([id, limit, explicit]) => [id, limit, explicit])).toEqual([['alpha', 1_000_000_000, true], ['bravo', 2_000_000_000, true], ['charlie', 300_000_000, true]]);
    const removed = ok(await org.as('cfo').put('/api/v1/budgets', { useCases: [{ useCaseId: 'bravo', monthlyLimitMicros: 0 }], organisationMonthlyLimitMicros: 0 }));
    expect(removed.organisationMonthlyLimitMicros).toBe(0);
    expect(rows(removed).map(([id, limit, explicit]) => [id, limit, explicit])).toEqual([['alpha', 1_000_000_000, true], ['bravo', 500_000_000, false], ['charlie', 300_000_000, true]]);
    // An empty change is still a change of nothing.
    expect(rows(ok(await org.as('cfo').put('/api/v1/budgets', {})))).toEqual(rows(removed));
  });

  it('rejects limits for use cases that do not exist, and bad amounts, changing nothing', async () => {
    const org = await withSpend();
    const bad: Array<[Record<string, unknown>, string]> = [
      [{ useCases: [{ useCaseId: 'alpha', monthlyLimitMicros: 1 }, { useCaseId: 'ghost', monthlyLimitMicros: 1 }] }, 'unknown use case "ghost"'],
      [{ useCases: [{ monthlyLimitMicros: 1 }] }, 'unknown use case'],
      [{ useCases: [null] }, 'unknown use case'],
      // Only something shaped like an id is named back; free text sent in its place is not repeated.
      [{ useCases: [{ useCaseId: 'Not an id <b>', monthlyLimitMicros: 1 }] }, 'unknown use case'],
      [{ useCases: { alpha: 1 } }, 'useCases must be a list of { useCaseId, monthlyLimitMicros }'],
      [{ useCases: [{ useCaseId: 'alpha', monthlyLimitMicros: -5 }] }, 'limit for alpha must be a whole number of millionths, 0 or more'],
      [{ useCases: [{ useCaseId: 'alpha', monthlyLimitMicros: 10.5 }] }, 'limit for alpha must be a whole number of millionths, 0 or more'],
      [{ useCases: [{ useCaseId: 'alpha', monthlyLimitMicros: '100' }] }, 'limit for alpha must be a whole number of millionths, 0 or more'],
      [{ organisationMonthlyLimitMicros: -1 }, 'organisationMonthlyLimitMicros must be a whole number of millionths, 0 or more'],
      [{ defaultUseCaseMonthlyLimitMicros: 0.5 }, 'defaultUseCaseMonthlyLimitMicros must be a whole number of millionths, 0 or more'],
      [{ alertThresholdPercent: 0 }, 'alertThresholdPercent must be 1-100'],
      [{ alertThresholdPercent: 101 }, 'alertThresholdPercent must be 1-100'],
      [{ alertThresholdPercent: 50.5 }, 'alertThresholdPercent must be 1-100'],
    ];
    for (const [body, message] of bad) expect(refused(await org.as('cfo').put('/api/v1/budgets', body), 422, 'validation_failed').message, JSON.stringify(body)).toBe(message);
    expect(ok(await org.as('cfo').get('/api/v1/budgets'))).toMatchObject({ revision: 1, organisationMonthlyLimitMicros: 0 });
    expect(await org.audit({ action: 'settings.budgets.change' })).toHaveLength(1); // first set-up only
  });

  it('refuses a change made from an out-of-date page', async () => {
    const org = await withSpend();
    ok(await org.as('cfo').put('/api/v1/budgets', { organisationMonthlyLimitMicros: 1_000 * AUD, expectedRevision: 1 }));
    const stale = refused(await org.as('founder').put('/api/v1/budgets', { organisationMonthlyLimitMicros: 9_000 * AUD, expectedRevision: 1 }), 409, 'conflict');
    expect(stale.message).toBe('this was changed by someone else; reload and try again');
    expect(stale.details).toEqual({ currentRevision: 2 });
    expect(ok(await org.as('cfo').get('/api/v1/budgets')).organisationMonthlyLimitMicros).toBe(1_000_000_000);
    refused(await org.as('cfo').put('/api/v1/budgets', { expectedRevision: 1.5 }), 422, 'validation_failed');
  });

  it('leaves retired use cases out of the view and out of the count of what is over budget', async () => {
    const org = await withSpend();
    ok(await org.as('cfo').put('/api/v1/budgets', { defaultUseCaseMonthlyLimitMicros: 500 * AUD }));
    ok(await org.as('cto').post(pathOf('bravo', '/retire')));
    const view = ok(await org.as('cfo').get('/api/v1/budgets'));
    expect(view.useCases.map((u: { useCaseId: string }) => u.useCaseId)).toEqual(['alpha', 'charlie']);
    // What it cost this month is still part of what the organisation spent.
    expect(view.organisationSpentMicros).toBe(1_150_000_000);
    expect(ok(await org.as('cfo').get('/api/v1/dashboards/cfo')).widgets.find((w: { title: string }) => w.title === 'Over budget this month').values[0].value).toBe(0);
  });

  it('works out the limit that applies and the month’s snapshots', () => {
    const budgets = { kind: 'Budgets' as const, schemaVersion: 1 as const, organisationMonthlyLimitMicros: 0, defaultUseCaseMonthlyLimitMicros: 100, useCases: [{ useCaseId: 'a', monthlyLimitMicros: 900 }] };
    expect(useCaseLimit(budgets, 'a')).toEqual({ limitMicros: 900, explicit: true });
    expect(useCaseLimit(budgets, 'b')).toEqual({ limitMicros: 100, explicit: false });
    expect(useCaseLimit({ ...budgets, useCases: undefined }, 'a')).toEqual({ limitMicros: 100, explicit: false });
    const record = (useCaseId: string, costMicros: number) => ({ useCaseId, month: '2026-12', uses: 0, activeUsers: null, costMicros, source: 'manual' as const, recordedBy: 'x', recordedAt: 'x', version: 1 });
    const snap = budgetSnapshots(budgets, [{ useCaseId: 'a', state: 'live' }, { useCaseId: 'b', state: 'idea' }, { useCaseId: 'c', state: 'retired' }], [record('a', 50), record('a', 25), record('c', 1000)]);
    expect(snap.useCases).toEqual([{ useCaseId: 'a', limitMicros: 900, spentMicros: 75 }, { useCaseId: 'b', limitMicros: 100, spentMicros: 0 }]);
    expect(snap.organisation).toBeUndefined();
    expect(budgetSnapshots({ ...budgets, organisationMonthlyLimitMicros: 2000, defaultUseCaseMonthlyLimitMicros: 0 }, [{ useCaseId: 'b', state: 'live' }], [record('a', 50), record('c', 1000)])).toEqual({ useCases: [], organisation: { limitMicros: 2000, spentMicros: 1050 } });
  });
});
