// SPDX-License-Identifier: Apache-2.0
// The register and control desk, end to end through the HTTP API on the in-memory store.
// These do NOT certify AWS behaviour.
import { describe, expect, it } from 'vitest';
import { importService, reportingService, seedFromDirectory, lifecycleService } from '@acp/core';
import { createHarness, DEFAULTS_DIR } from '../../scripts/local/harness';
import { agentCardMarkdown, registerActiveAgent } from '../../scripts/local/scenario';
import { activateDoc, activeMarkdown, daysAgo, summary } from './helpers';

const widget = (dash: { body: { data: { widgets: Array<{ title: string; values?: Array<{ value: number | null }>; series?: Array<{ key: string; values: Array<{ value: number | null }> }> }> } } }, title: string) => {
  const w = dash.body.data.widgets.find((x) => x.title === title);
  if (!w) throw new Error(`no widget titled ${title}`);
  return w;
};

describe('seeding', () => {
  it('re-seeding inserts only missing defaults and preserves customer edits', async () => {
    const h = await createHarness();
    await activateDoc(h, 'organisation', (await activeMarkdown(h, 'organisation')).replace('name: My Organisation', 'name: Customer Org'));
    const again = await seedFromDirectory(h.ctx, DEFAULTS_DIR);
    expect(again.seeded).toEqual([]);
    expect(await activeMarkdown(h, 'organisation')).toContain('name: Customer Org');
  });
});

describe('registering an entry', () => {
  it('rejects duplicate ids, unknown owners and dangling references', async () => {
    const h = await createHarness();
    const owner = h.as('owner');
    expect((await owner.post('/api/v1/agents', { markdown: agentCardMarkdown() })).status).toBe(201);
    expect((await owner.post('/api/v1/agents', { markdown: agentCardMarkdown() })).status).toBe(409);
    expect((await h.as('cto').post('/api/v1/agents', { markdown: agentCardMarkdown({ id: 'ghost-owner', businessOwner: 'nobody' }) })).status).toBe(422);
    expect((await h.as('cto').post('/api/v1/agents', { markdown: agentCardMarkdown({ id: 'ghost-model' }).replace('modelRefs: [demo-model]', 'modelRefs: [ghost]') })).status).toBe(422);
    expect((await h.as('cto').post('/api/v1/agents', { markdown: agentCardMarkdown({ id: 'ghost-unit', businessUnitId: 'nowhere' }) })).status).toBe(422);
  });

  it('lets an owner register only what they own; a CTO can register an entry with no owners, which cannot be activated', async () => {
    const h = await createHarness();
    const noOwners = agentCardMarkdown({ id: 'no-owners' }).replace(/^businessOwnerUserId:.*\n/m, '').replace(/^technicalOwnerUserId:.*\n/m, '');
    expect((await h.as('owner').post('/api/v1/agents', { markdown: noOwners })).status).toBe(403);
    expect((await h.as('cto').post('/api/v1/agents', { markdown: noOwners })).status).toBe(201);
    const activate = await h.as('cto').post('/api/v1/agents/no-owners/activate');
    expect(activate.status).toBe(409);
    expect(activate.body.error.message).toBe('a business owner is required before activation');
    for (const role of ['ceo', 'cfo', 'compliance']) expect((await h.as(role).post('/api/v1/agents', { markdown: agentCardMarkdown({ id: `by-${role}` }) })).status, role).toBe(403);
  });

  it('returns the parsed card and a declared coverage label, and exports the Markdown unchanged', async () => {
    const h = await createHarness();
    const markdown = agentCardMarkdown();
    const created = await h.as('owner').post('/api/v1/agents', { markdown });
    expect(created.body.data).toMatchObject({ agentId: 'invoice-review', state: 'draft', coverage: 'declared', businessUnitId: 'finance', modelRefs: ['demo-model'] });
    expect(created.body.data.card).toMatchObject({ kind: 'AgentCard', id: 'invoice-review', purpose: 'Review invoice data and prepare an exception summary.' });
    expect(created.body.data.lastActivityDay).toBeUndefined();
    const card = await h.as('owner').get('/api/v1/agents/invoice-review/card');
    expect(card.text).toBe(markdown);
  });

  it('saves a draft only against the expected revision', async () => {
    const h = await createHarness();
    const owner = h.as('owner');
    const created = await owner.post('/api/v1/agents', { markdown: agentCardMarkdown() });
    const edited = agentCardMarkdown().replace('risk: medium', 'risk: high');
    const stale = await owner.patch('/api/v1/agents/invoice-review', { markdown: edited, expectedRevision: created.body.data.revision + 5 });
    expect(stale.status).toBe(409);
    const saved = await owner.patch('/api/v1/agents/invoice-review', { markdown: edited, expectedRevision: created.body.data.revision });
    expect(saved.status, saved.text).toBe(200);
    expect(saved.body.data.risk).toBe('high');
  });
});

describe('switching an entry on and off', () => {
  it('walks draft → active → suspended → active → retired, saying honestly what suspension does', async () => {
    const h = await createHarness();
    const agentId = await registerActiveAgent(h);
    expect((await h.as('owner').post(`/api/v1/agents/${agentId}/activate`)).status).toBe(409);
    // Owners cannot suspend; Compliance and the CTO can.
    expect((await h.as('owner').post(`/api/v1/agents/${agentId}/suspend`, { reason: 'not mine to decide' })).status).toBe(403);
    expect((await h.as('compliance').post(`/api/v1/agents/${agentId}/suspend`, { reason: 'x' })).status).toBe(422);
    const suspended = await h.as('compliance').post(`/api/v1/agents/${agentId}/suspend`, { reason: 'Supplier contract under review' });
    expect(suspended.status, suspended.text).toBe(200);
    expect(suspended.body.data.agent.state).toBe('suspended');
    expect(suspended.body.data.notice).toBe(lifecycleService.SUSPENSION_NOTICE);
    expect(suspended.body.data.notice).toMatch(/has not been switched off/);
    const detail = await h.as('cto').get(`/api/v1/agents/${agentId}`);
    expect(detail.body.data).toMatchObject({ state: 'suspended', suspendedReason: 'Supplier contract under review' });
    const resumed = await h.as('cto').post(`/api/v1/agents/${agentId}/resume`);
    expect(resumed.body.data.state).toBe('active');
    expect((await h.as('cto').post(`/api/v1/agents/${agentId}/resume`)).status).toBe(409);
    expect((await h.as('compliance').post(`/api/v1/agents/${agentId}/retire`)).status).toBe(403);
    expect((await h.as('cto').post(`/api/v1/agents/${agentId}/retire`)).body.data.state).toBe('retired');
    expect((await h.as('cto').post(`/api/v1/agents/${agentId}/suspend`, { reason: 'too late' })).status).toBe(409);
    const actions = (await h.as('cto').get('/api/v1/audit')).body.data.filter((e: { agentId?: string }) => e.agentId === agentId).map((e: { action: string }) => e.action);
    expect(actions).toEqual(expect.arrayContaining(['agent.register', 'agent.activate', 'agent.suspend', 'agent.resume', 'agent.retire']));
  });

  it('suspends everything in a business unit or on a model in one decision', async () => {
    const h = await createHarness();
    await registerActiveAgent(h, { agentId: 'fin-one' });
    await registerActiveAgent(h, { agentId: 'fin-two' });
    await registerActiveAgent(h, { agentId: 'ops-one', businessUnitId: 'operations' });
    expect((await h.as('cto').post('/api/v1/suspensions', { reason: 'no selector' })).status).toBe(422);
    const byUnit = await h.as('cto').post('/api/v1/suspensions', { businessUnitId: 'finance', reason: 'Finance systems freeze' });
    expect(byUnit.body.data.suspended.sort()).toEqual(['fin-one', 'fin-two']);
    expect(byUnit.body.data.notice).toBe(lifecycleService.SUSPENSION_NOTICE);
    const byModel = await h.as('cto').post('/api/v1/suspensions', { modelRef: 'demo-model', reason: 'Model withdrawn by provider' });
    expect(byModel.body.data).toMatchObject({ suspended: ['ops-one'], skipped: ['fin-one', 'fin-two'] });
    const list = await h.as('ceo').get('/api/v1/agents?state=suspended');
    expect(list.body.meta.total).toBe(3);
  });

  it('filters the register and refuses an unknown coverage value', async () => {
    const h = await createHarness();
    await registerActiveAgent(h, { agentId: 'fin-one' });
    await registerActiveAgent(h, { agentId: 'ops-one', businessUnitId: 'operations', name: 'Operations Triage' });
    const ids = async (qs: string) => (await h.as('cto').get(`/api/v1/agents?${qs}`)).body.data.map((a: { agentId: string }) => a.agentId);
    expect(await ids('coverage=declared')).toEqual(['fin-one', 'ops-one']);
    expect(await ids('coverage=connected')).toEqual([]);
    expect(await ids('businessUnitId=operations')).toEqual(['ops-one']);
    expect(await ids('search=triage')).toEqual(['ops-one']);
    expect(await ids('owner=owner&model=demo-model&state=active')).toEqual(['fin-one', 'ops-one']);
    expect((await h.as('cto').get('/api/v1/agents?coverage=managed')).status).toBe(422);
  });
});

describe('dashboards from recorded activity', () => {
  it('adds recorded summaries up exactly, by role, and keeps unverified value as N/A', async () => {
    const h = await createHarness();
    const agentId = await registerActiveAgent(h);
    for (const d of [1, 2, 3]) expect(await importService.importDailySummary(h.ctx, summary(agentId, daysAgo(d)))).toBe('imported');
    expect(await importService.importDailySummary(h.ctx, summary(agentId, daysAgo(1)))).toBe('duplicate');
    await reportingService.runAggregation(h.ctx, 5);

    const cfo = await h.as('cfo').get('/api/v1/dashboards/cfo');
    expect(cfo.status, cfo.text).toBe(200);
    expect(widget(cfo, 'AI running cost (recorded)').values![0]!.value).toBe(4_500_000);
    expect(widget(cfo, 'Validated benefit').values![0]!.value).toBeNull();
    expect(widget(cfo, 'Operating ROI').values![0]!.value).toBeNull();
    expect(widget(cfo, 'Cost per verified success').values![0]!.value).toBe(375_000);
    expect(widget(cfo, 'Spend by model').series!.map((s) => [s.key, s.values[0]!.value])).toEqual([['demo-model', 4_500_000]]);
    expect(cfo.body.data.completeness.notes[0]).toMatch(/not read from a provider/);
    expect(cfo.body.data.completeness.benefitDataAvailable).toBe(false);

    const cto = await h.as('cto').get('/api/v1/dashboards/cto');
    expect(widget(cto, 'Active agents').values![0]!.value).toBe(1);
    expect(widget(cto, 'Technical success rate').values![0]!.value).toBe(80);
    expect(widget(cto, 'Run volume and failures').series!.map((s) => s.values.map((v) => v.value))).toEqual([[10, 2], [10, 2], [10, 2]]);

    const compliance = await h.as('compliance').get('/api/v1/dashboards/compliance');
    expect(widget(compliance, 'Connected coverage of registered agents').values![0]!.value).toBe(0);
    expect(widget(compliance, 'Human intervention rate').values![0]!.value).toBe(10);

    // Each role reads its own dashboard only.
    expect((await h.as('ceo').get('/api/v1/dashboards/cfo')).status).toBe(403);
    expect((await h.as('owner').get('/api/v1/dashboards/ceo')).status).toBe(403);
    expect((await h.as('ceo').get('/api/v1/dashboards/board')).status).toBe(404);

    const detail = await h.as('owner').get(`/api/v1/agents/${agentId}`);
    expect(detail.body.data.lastActivityDay).toBe(daysAgo(1));

    const csv = await h.as('cfo').get('/api/v1/metrics-export?dashboard=cfo');
    expect(csv.status).toBe(200);
    expect(csv.text).toMatch(/AI running cost/);
    const drill = await h.as('cto').get('/api/v1/metrics/run_count?groupBy=agent');
    expect(drill.body.data.series.map((s: { key: string; values: Array<{ value: number }> }) => [s.key, s.values[0]!.value])).toEqual([[agentId, 30]]);
    expect((await h.as('cto').get('/api/v1/metrics/approvals_pending')).status).toBe(404);
  });

  it('labels synthetic activity and refuses a summary that does not add up', async () => {
    const h = await createHarness();
    const agentId = await registerActiveAgent(h);
    await importService.importDailySummary(h.ctx, summary(agentId, daysAgo(1), { source: 'synthetic-demo' }));
    await reportingService.runAggregation(h.ctx, 3);
    const notes = (await h.as('ceo').get('/api/v1/dashboards/ceo')).body.data.completeness.notes as string[];
    expect(notes).toContain('Includes synthetic demonstration data.');
    await expect(importService.importDailySummary(h.ctx, summary(agentId, daysAgo(2), { runs: { started: 1, succeeded: 2, failed: 0, cancelled: 0, withIntervention: 0 } }))).rejects.toThrow('finished runs exceed started runs');
    await expect(importService.importDailySummary(h.ctx, summary(agentId, 'yesterday'))).rejects.toThrow('day must be YYYY-MM-DD');
  });

  it('compares this month’s recorded spend with the entry’s budget', async () => {
    const h = await createHarness();
    const agentId = await registerActiveAgent(h);
    // The template's budget is 10 USD a month in production; 2.5 USD is recorded today.
    await importService.importDailySummary(h.ctx, summary(agentId, daysAgo(0), { usage: { modelCalls: 1, inputTokens: 1, outputTokens: 1, costMicroUsd: 2_500_000, modelRef: 'demo-model' } }));
    await reportingService.runAggregation(h.ctx, 2);
    const cfo = await h.as('cfo').get('/api/v1/dashboards/cfo');
    const row = widget(cfo, 'Spend and budget utilisation by agent').series!.find((s) => s.key === agentId)!;
    expect(row.values.map((v) => v.value)).toEqual([2_500_000, 25]);
  });
});

describe('benefits', () => {
  it('keeps claimed and validated value apart, and does not count hours as cash', async () => {
    const h = await createHarness();
    const agentId = await registerActiveAgent(h);
    await importService.importDailySummary(h.ctx, summary(agentId, daysAgo(1)));
    const today = daysAgo(0);
    const claim = (body: Record<string, unknown>) => h.as('owner').post(`/api/v1/agents/${agentId}/benefits`, { periodStart: `${today.slice(0, 7)}-01`, periodEnd: today, evidence: 'Time study before and after.', assumptions: 'Measured over one month.', ...body });
    const cash = await claim({ type: 'realised_cost_saving', quantity: 40, unit: 'invoices', unitValueMicroUsd: 2_500_000, attributionRef: 'ben-001' });
    expect(cash.status, cash.text).toBe(201);
    const hours = await claim({ type: 'capacity_released', quantity: 12, unit: 'hours', unitValueMicroUsd: null, attributionRef: 'ben-002' });
    expect(hours.status, hours.text).toBe(201);
    await reportingService.runAggregation(h.ctx, 3);
    const before = await h.as('cfo').get('/api/v1/dashboards/cfo');
    expect(widget(before, 'Validated benefit').values![0]!.value).toBeNull();
    // The person who entered a benefit cannot validate it; Finance can.
    expect((await h.as('owner').post(`/api/v1/benefits/${cash.body.data.benefitId}/validate`, { decision: 'approve' })).status).toBe(403);
    expect((await h.as('cfo').get('/api/v1/benefits?state=claimed')).body.data).toHaveLength(2);
    for (const b of [cash, hours]) expect((await h.as('cfo').post(`/api/v1/benefits/${b.body.data.benefitId}/validate`, { decision: 'approve', comment: 'Checked against the ledger' })).status).toBe(200);
    const after = await h.as('cfo').get('/api/v1/dashboards/cfo');
    expect(widget(after, 'Validated benefit').values![0]!.value).toBe(100_000_000);
    const pipeline = widget(after, 'Benefits pipeline').series!.find((s) => s.key === agentId)!;
    expect(pipeline.values.map((v) => v.value)).toEqual([0, 100_000_000, null, 12]);
    expect(after.body.data.completeness.benefitDataAvailable).toBe(true);
    expect((await h.as('cfo').post(`/api/v1/benefits/${cash.body.data.benefitId}/realise`, { comment: 'Seen in the accounts' })).status).toBe(200);
  });
});

describe('changing settings', () => {
  it('refuses invalid Markdown, unknown fields and dangling references', async () => {
    const h = await createHarness();
    const admin = h.as('admin');
    await registerActiveAgent(h);
    expect((await admin.post('/api/v1/config/budgets/revisions', { markdown: 'not a document' })).status).toBe(422);
    const budgets = await activeMarkdown(h, 'budgets');
    expect((await admin.post('/api/v1/config/budgets/revisions', { markdown: budgets.replace('dailyAlertThresholdPercent: 80', 'dailyAlertThresholdPercent: 80\nperRun: {maxModelCalls: 1}') })).status).toBe(422);
    expect((await admin.post('/api/v1/config/policy.enterprise-baseline/revisions', { markdown: budgets })).status).toBe(422);
    // Removing a budget an entry refers to cannot be activated.
    const up = await admin.post('/api/v1/config/budgets/revisions', { markdown: budgets.replace('id: standard-agent', 'id: renamed-budget') });
    expect(up.status, up.text).toBe(201);
    const rev = (await admin.get('/api/v1/config')).body.meta.manifest.revision;
    const act = await admin.post('/api/v1/config/budgets/activate', { revision: up.body.data.meta.revision, expectedManifestRevision: rev });
    expect(act.status).toBe(422);
    expect(JSON.stringify(act.body)).toMatch(/dangling budget reference/);
  });

  it('activates only against the expected manifest revision and audits the change', async () => {
    const h = await createHarness();
    const admin = h.as('admin');
    const md = (await activeMarkdown(h, 'organisation')).replace('name: My Organisation', 'name: Renamed');
    const up = await admin.post('/api/v1/config/organisation/revisions', { markdown: md });
    const rev = (await admin.get('/api/v1/config')).body.meta.manifest.revision;
    expect((await admin.post('/api/v1/config/organisation/activate', { revision: up.body.data.meta.revision, expectedManifestRevision: rev + 1 })).status).toBe(409);
    expect((await admin.post('/api/v1/config/organisation/activate', { revision: up.body.data.meta.revision, expectedManifestRevision: rev, reason: 'Rename' })).status).toBe(200);
    const event = (await admin.get('/api/v1/audit')).body.data.find((e: { action: string }) => e.action === 'config.activate');
    expect(event).toMatchObject({ outcome: 'success', reason: 'Rename' });
    expect(event.configRevision).toBe(rev + 1);
  });

  it('lets the CFO activate budgets and the CTO the model list, and nothing else', async () => {
    const h = await createHarness();
    const budgets = (await activeMarkdown(h, 'budgets')).replace('organisationMonthlyLimitMicroUsd: 100000000', 'organisationMonthlyLimitMicroUsd: 50000000');
    await activateDoc(h, 'budgets', budgets, 'cfo');
    const models = (await activeMarkdown(h, 'models')).replace('displayName: Example model (placeholder, no cost)', 'displayName: Example model');
    await activateDoc(h, 'models', models, 'cto');
    const org = (await activeMarkdown(h, 'organisation')).replace('name: My Organisation', 'name: Taken Over');
    for (const user of ['cfo', 'cto']) {
      const up = await h.as(user).post('/api/v1/config/organisation/revisions', { markdown: org });
      expect(up.status, up.text).toBe(201);
      const rev = (await h.as(user).get('/api/v1/config')).body.meta.manifest.revision;
      expect((await h.as(user).post('/api/v1/config/organisation/activate', { revision: up.body.data.meta.revision, expectedManifestRevision: rev })).status, user).toBe(403);
    }
    expect((await h.as('cfo').get('/api/v1/models')).body.data.map((m: { id: string }) => m.id)).toEqual(['demo-model', 'primary-model']);
    expect((await h.as('ceo').get('/api/v1/models')).status).toBe(403);
  });
});

describe('fail closed', () => {
  it('answers with a retryable error rather than guessing when storage is unavailable', async () => {
    const h = await createHarness();
    await registerActiveAgent(h);
    h.ctx.store.unavailable = true;
    for (const r of [await h.as('cto').get('/api/v1/agents'), await h.as('cto').post('/api/v1/agents/invoice-review/suspend', { reason: 'during an outage' })]) {
      expect(r.status).toBe(503);
      expect(r.body.error).toMatchObject({ code: 'config_unavailable', retryable: true });
      expect(r.text).not.toMatch(/unavailable for testing|at .*\.ts:\d+/);
    }
    h.ctx.store.unavailable = false;
    expect((await h.as('cto').get('/api/v1/agents/invoice-review')).body.data.state).toBe('active');
  });
});
