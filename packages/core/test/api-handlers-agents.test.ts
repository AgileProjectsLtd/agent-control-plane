// SPDX-License-Identifier: Apache-2.0
// Route-handler tests for the register and lifecycle routes, driven through the in-process
// router with simulated identities (not AWS evidence).
import { beforeAll, describe, expect, it } from 'vitest';
import { importService, lifecycleService } from '@acp/core';
import { activeMarkdown, addScopedUsers, agentCardMarkdown, createHarness, summary, type Harness } from './api-fixtures';

/** Three draft agents in three business units with different owners and names. */
async function registryHarness(): Promise<Harness> {
  const h = await createHarness();
  await addScopedUsers(h);
  expect((await h.as('owner').post('/api/v1/agents', { markdown: agentCardMarkdown() })).status).toBe(201);
  const ops = await h.as('cto').post('/api/v1/agents', { markdown: agentCardMarkdown({ id: 'ops-bot', businessUnitId: 'operations', businessOwner: 'techowner', technicalOwner: 'owner' }) });
  expect(ops.status, ops.text).toBe(201);
  const alpha = agentCardMarkdown({ id: 'alpha-agent', name: 'Alpha Helper', businessUnitId: 'technology', businessOwner: 'cto', technicalOwner: 'cto' });
  expect((await h.as('cto').post('/api/v1/agents', { markdown: alpha })).status).toBe(201);
  return h;
}

const ids = (r: { body: { data: Array<{ agentId: string }> } }) => r.body.data.map((a) => a.agentId);

describe('GET /api/v1/agents filters and pagination', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await registryHarness();
    expect((await h.as('cto').post('/api/v1/agents/ops-bot/suspend', { reason: 'paused for review' })).status).toBe(200);
  });

  it('lists all visible agents sorted by id with count and total', async () => {
    const r = await h.as('cto').get('/api/v1/agents');
    expect(r.status).toBe(200);
    expect(ids(r)).toEqual(['alpha-agent', 'invoice-review', 'ops-bot']);
    expect(r.body.meta).toMatchObject({ count: 3, total: 3 });
    expect(r.body.meta.nextCursor).toBeUndefined();
    expect(r.body.data[0]).toMatchObject({ agentId: 'alpha-agent', name: 'Alpha Helper', state: 'draft', coverage: 'declared', modelRefs: ['demo-model'] });
    // Storage keys and internal fields never leave the API.
    for (const k of ['pk', 'sk', 'gsi1pk', 'gsi1sk', 'createdBy', 'previousState', 'suspendedAt']) expect(r.body.data[2]).not.toHaveProperty(k);
  });

  it('filters by state, business unit, owner, model, search and coverage', async () => {
    const cto = h.as('cto');
    expect(ids(await cto.get('/api/v1/agents?state=suspended'))).toEqual(['ops-bot']);
    expect(ids(await cto.get('/api/v1/agents?state=draft'))).toEqual(['alpha-agent', 'invoice-review']);
    expect(ids(await cto.get('/api/v1/agents?businessUnitId=technology'))).toEqual(['alpha-agent']);
    // Matches either the business owner (invoice-review) or the technical owner (ops-bot).
    expect(ids(await cto.get('/api/v1/agents?owner=owner'))).toEqual(['invoice-review', 'ops-bot']);
    expect(ids(await cto.get('/api/v1/agents?model=demo-model'))).toHaveLength(3);
    expect(ids(await cto.get('/api/v1/agents?model=primary-model'))).toEqual([]);
    expect(ids(await cto.get('/api/v1/agents?search=OPS-'))).toEqual(['ops-bot']);
    expect(ids(await cto.get('/api/v1/agents?search=alpha%20helper'))).toEqual(['alpha-agent']);
    // Nothing is connected to a provider yet, so every entry is declared.
    expect(ids(await cto.get('/api/v1/agents?coverage=declared'))).toHaveLength(3);
    for (const level of ['connected', 'enforced']) {
      const none = await cto.get(`/api/v1/agents?coverage=${level}`);
      expect(none.body.data).toEqual([]);
      expect(none.body.meta.total).toBe(0);
    }
    const bogus = await cto.get('/api/v1/agents?coverage=managed');
    expect(bogus.status).toBe(422);
    expect(bogus.body.error.message).toBe('coverage must be one of enforced, connected, declared');
  });

  it('pages with an opaque cursor', async () => {
    const cto = h.as('cto');
    const p1 = await cto.get('/api/v1/agents?limit=2');
    expect(ids(p1)).toEqual(['alpha-agent', 'invoice-review']);
    expect(p1.body.meta).toMatchObject({ count: 2, total: 3 });
    expect(typeof p1.body.meta.nextCursor).toBe('string');
    const p2 = await cto.get(`/api/v1/agents?limit=2&cursor=${p1.body.meta.nextCursor}`);
    expect(ids(p2)).toEqual(['ops-bot']);
    expect(p2.body.meta.nextCursor).toBeUndefined();
    // A cursor that does not decode to a number restarts at the first page; malformed cursors are ignored.
    expect(ids(await cto.get('/api/v1/agents?limit=1&cursor=bm90LWEtbnVtYmVy'))).toEqual(['alpha-agent']);
    expect(ids(await cto.get('/api/v1/agents?limit=1&cursor=a.b'))).toEqual(['alpha-agent']);
  });

  it('rejects out-of-range page sizes', async () => {
    for (const limit of ['0', '201', 'abc', '1.5']) {
      const r = await h.as('cto').get(`/api/v1/agents?limit=${limit}`);
      expect(r.status).toBe(422);
      expect(r.body.error.code).toBe('validation_failed');
    }
  });

  it('applies business-unit and owner scope to the list', async () => {
    expect(ids(await h.as('ops-cto').get('/api/v1/agents'))).toEqual(['ops-bot']);
    expect(ids(await h.as('owner').get('/api/v1/agents'))).toEqual(['invoice-review', 'ops-bot']);
    expect(ids(await h.as('admin').get('/api/v1/agents'))).toHaveLength(3);
    expect((await h.as('nobody').get('/api/v1/agents')).status).toBe(403);
  });

  it('hides out-of-scope agents as not found on detail routes', async () => {
    expect((await h.as('ops-cto').get('/api/v1/agents/invoice-review')).status).toBe(404);
    expect((await h.as('owner').get('/api/v1/agents/alpha-agent')).status).toBe(404);
    expect((await h.as('cto').get('/api/v1/agents/no-such-agent')).status).toBe(404);
    const ok = await h.as('ops-cto').get('/api/v1/agents/ops-bot');
    expect(ok.status).toBe(200);
    expect(ok.body.data).toMatchObject({ agentId: 'ops-bot', businessUnitId: 'operations', state: 'suspended', suspendedReason: 'paused for review', coverage: 'declared' });
    expect(ok.body.data.purpose).toBe('Review invoice data and prepare an exception summary.');
    expect(ok.body.data.card).toMatchObject({ kind: 'AgentCard', id: 'ops-bot', budgetRef: 'standard-agent' });
    expect(ok.body.data.cardMarkdown).toContain('id: ops-bot');
    expect(ok.body.data.lastActivityDay).toBeUndefined();
  });

  it('reports the latest day with recorded activity on the detail', async () => {
    await importService.importDailySummary(h.ctx, summary('invoice-review', '2026-11-20'));
    await importService.importDailySummary(h.ctx, summary('invoice-review', '2026-11-22'));
    await importService.importDailySummary(h.ctx, summary('invoice-review', '2026-11-21'));
    expect((await h.as('cto').get('/api/v1/agents/invoice-review')).body.data.lastActivityDay).toBe('2026-11-22');
    expect((await h.as('cto').get('/api/v1/agents/alpha-agent')).body.data.lastActivityDay).toBeUndefined();
  });

  it('exports the raw Agent Card as a Markdown attachment', async () => {
    const res = await h.handle({ method: 'GET', path: '/api/v1/agents/invoice-review/card', query: {}, headers: {}, claims: { sub: 'cto', username: 'cto', token_use: 'access', groups: ['acp-cto'] } });
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('text/markdown; charset=utf-8');
    expect(res.headers['content-disposition']).toBe('attachment; filename="invoice-review.md"');
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body.startsWith('---\nkind: AgentCard')).toBe(true);
    expect(res.body).toContain('businessOwnerUserId: owner');
    expect((await h.as('ops-cto').get('/api/v1/agents/invoice-review/card')).status).toBe(404);
  });

  it('reports scoped identity on /me', async () => {
    const me = await h.as('ops-cto').get('/api/v1/me');
    expect(me.status).toBe(200);
    expect(me.body.data).toMatchObject({ userId: 'ops-cto', roles: ['cto'], businessUnits: ['operations'] });
    expect(me.body.data.permissions).toContain('agents.activate');
    expect(me.body.data.installation).toMatchObject({ installationName: 'acp', demoMode: false });
    const nobody = await h.as('nobody').get('/api/v1/me');
    expect(nobody.body.data).toMatchObject({ roles: [], permissions: [], businessUnits: [] });
    expect((await h.as('cto').get('/api/v1/me')).body.data.businessUnits).toBe('*');
  });
});

describe('POST /api/v1/agents and PATCH /api/v1/agents/{id}', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await registryHarness();
  });

  it('validates the registration body', async () => {
    const cto = h.as('cto');
    const missing = await cto.post('/api/v1/agents', {});
    expect(missing.status).toBe(422);
    expect(missing.body.error.message).toBe('markdown is required');
    expect((await cto.post('/api/v1/agents', { markdown: 42 })).status).toBe(422);
    const broken = await cto.post('/api/v1/agents', { markdown: '---\nkind: AgentCard\n---\n' });
    expect(broken.status).toBe(422);
    expect(broken.body.error.message).toBe('Agent Card failed validation');
    expect(Array.isArray(broken.body.error.details.issues)).toBe(true);
    // A valid document of another kind is not an Agent Card.
    const org = await cto.post('/api/v1/agents', { markdown: await activeMarkdown(h, 'organisation') });
    expect(org.status).toBe(422);
    expect(org.body.error.message).toBe('Agent Card failed validation');
  });

  it('refuses unknown references, unknown owners and duplicates', async () => {
    const cto = h.as('cto');
    const unknownModel = await cto.post('/api/v1/agents', { markdown: agentCardMarkdown({ id: 'bad-model' }).replace('modelRefs: [demo-model]', 'modelRefs: [no-such-model]') });
    expect(unknownModel.status).toBe(422);
    expect(unknownModel.body.error.message).toBe('Agent Card references are invalid');
    const unknownUnit = await cto.post('/api/v1/agents', { markdown: agentCardMarkdown({ id: 'bad-unit', businessUnitId: 'marketing' }) });
    expect(unknownUnit.status).toBe(422);
    const unknownOwner = await cto.post('/api/v1/agents', { markdown: agentCardMarkdown({ id: 'bad-owner', businessOwner: 'ghost' }) });
    expect(unknownOwner.status).toBe(422);
    expect(unknownOwner.body.error.message).toBe('businessOwnerUserId does not resolve to an active user');
    const dup = await cto.post('/api/v1/agents', { markdown: agentCardMarkdown() });
    expect(dup.status).toBe(409);
    expect(dup.body.error.message).toBe('agent invoice-review already exists');
  });

  it('refuses registration outside the actor business units', async () => {
    const r = await h.as('ops-cto').post('/api/v1/agents', { markdown: agentCardMarkdown({ id: 'fin-two', businessUnitId: 'finance' }) });
    expect(r.status).toBe(403);
    expect(r.body.error).toMatchObject({ code: 'forbidden', message: 'not permitted to register agents in this business unit' });
    const ok = await h.as('ops-cto').post('/api/v1/agents', { markdown: agentCardMarkdown({ id: 'ops-two', businessUnitId: 'operations' }) });
    expect(ok.status, ok.text).toBe(201);
    expect(ok.body.data).toMatchObject({ agentId: 'ops-two', state: 'draft', revision: 1, coverage: 'declared' });
    // An owner may register only entries that name them as an owner.
    expect((await h.as('owner').post('/api/v1/agents', { markdown: agentCardMarkdown({ id: 'not-mine', businessOwner: 'cto', technicalOwner: 'cto' }) })).status).toBe(403);
    // Roles without agents.write are stopped by the route permission.
    expect((await h.as('ceo').post('/api/v1/agents', { markdown: agentCardMarkdown({ id: 'ceo-agent' }) })).status).toBe(403);
    expect((await h.as('admin').post('/api/v1/agents', { markdown: agentCardMarkdown({ id: 'admin-agent' }) })).status).toBe(403);
  });

  it('requires an integer expectedRevision and the current revision', async () => {
    const owner = h.as('owner');
    const md = agentCardMarkdown().replace('purpose: Review invoice data and prepare an exception summary.', 'purpose: Review invoices and summarise exceptions.');
    for (const body of [{ markdown: md }, { markdown: md, expectedRevision: '1' }, { markdown: md, expectedRevision: 1.5 }]) {
      const r = await owner.patch('/api/v1/agents/invoice-review', body);
      expect(r.status).toBe(422);
      expect(r.body.error.message).toBe('expectedRevision is required');
    }
    expect((await owner.patch('/api/v1/agents/invoice-review', { expectedRevision: 1 })).status).toBe(422);
    const stale = await owner.patch('/api/v1/agents/invoice-review', { markdown: md, expectedRevision: 7 });
    expect(stale.status).toBe(409);
    expect(stale.body.error.details).toEqual({ currentRevision: 1 });
    const ok = await owner.patch('/api/v1/agents/invoice-review', { markdown: md, expectedRevision: 1 });
    expect(ok.status, ok.text).toBe(200);
    expect(ok.body.data).toMatchObject({ agentId: 'invoice-review', revision: 2, cardRevision: 2, purpose: 'Review invoices and summarise exceptions.' });
    const renamed = await owner.patch('/api/v1/agents/invoice-review', { markdown: md.replace('id: invoice-review', 'id: other-id'), expectedRevision: 2 });
    expect(renamed.status).toBe(422);
    expect(renamed.body.error.message).toBe('Agent Card id cannot change');
    // Out-of-scope edits look like a missing agent.
    expect((await owner.patch('/api/v1/agents/alpha-agent', { markdown: md, expectedRevision: 1 })).status).toBe(404);
  });

  it('moves an edited entry to its new business unit and refuses edits once retired', async () => {
    const cto = h.as('cto');
    const moved = await cto.patch('/api/v1/agents/alpha-agent', { markdown: agentCardMarkdown({ id: 'alpha-agent', name: 'Alpha Helper', businessUnitId: 'operations', businessOwner: 'cto', technicalOwner: 'cto' }), expectedRevision: 1 });
    expect(moved.status, moved.text).toBe(200);
    expect(ids(await h.as('ops-cto').get('/api/v1/agents'))).toContain('alpha-agent');
    expect((await cto.post('/api/v1/agents/alpha-agent/retire')).status).toBe(200);
    const after = await cto.patch('/api/v1/agents/alpha-agent', { markdown: agentCardMarkdown({ id: 'alpha-agent', businessOwner: 'cto', technicalOwner: 'cto' }), expectedRevision: 3 });
    expect(after.status).toBe(409);
    expect(after.body.error.message).toBe('retired agents cannot be edited');
  });
});

describe('lifecycle decisions', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await registryHarness();
  });

  it('activates a draft entry once, for owners and the CTO only', async () => {
    expect((await h.as('ceo').post('/api/v1/agents/invoice-review/activate')).status).toBe(403);
    expect((await h.as('compliance').post('/api/v1/agents/invoice-review/activate')).status).toBe(403);
    expect((await h.as('ops-cto').post('/api/v1/agents/invoice-review/activate')).status).toBe(404);
    expect((await h.as('owner').post('/api/v1/agents/alpha-agent/activate')).status).toBe(404);
    const ok = await h.as('owner').post('/api/v1/agents/invoice-review/activate');
    expect(ok.status, ok.text).toBe(200);
    expect(ok.body.data).toMatchObject({ agentId: 'invoice-review', state: 'active', revision: 2, coverage: 'declared' });
    const again = await h.as('cto').post('/api/v1/agents/invoice-review/activate');
    expect(again.status).toBe(409);
    expect(again.body.error.message).toBe('only a draft entry can be activated; this one is active');
    const events = await h.as('cto').get('/api/v1/audit?agentId=invoice-review&action=agent.activate');
    expect(events.body.data).toEqual([expect.objectContaining({ action: 'agent.activate', actor: { type: 'human', id: 'owner' }, outcome: 'success' })]);
  });

  it('refuses to activate an entry with no business owner', async () => {
    const md = agentCardMarkdown({ id: 'ownerless', businessUnitId: 'technology' }).replace('businessOwnerUserId: owner\n', '');
    const reg = await h.as('cto').post('/api/v1/agents', { markdown: md });
    expect(reg.status, reg.text).toBe(201);
    const r = await h.as('cto').post('/api/v1/agents/ownerless/activate');
    expect(r.status).toBe(409);
    expect(r.body.error.message).toBe('a business owner is required before activation');
    expect((await h.as('cto').get('/api/v1/agents/ownerless')).body.data.state).toBe('draft');
  });

  it('records a suspension with an honest notice, then resumes to the earlier state', async () => {
    const cto = h.as('cto');
    expect((await cto.post('/api/v1/agents/alpha-agent/activate')).status).toBe(200);
    for (const body of [{}, { reason: 'x' }, { reason: 42 }, { reason: 'r'.repeat(501) }]) {
      const bad = await cto.post('/api/v1/agents/alpha-agent/suspend', body);
      expect(bad.status).toBe(422);
      expect(bad.body.error.message).toBe('a suspension reason (3-500 characters) is required');
    }
    const s = await cto.post('/api/v1/agents/alpha-agent/suspend', { reason: 'investigating cost' });
    expect(s.status).toBe(200);
    expect(s.body.data.agent).toMatchObject({ agentId: 'alpha-agent', state: 'suspended', suspendedReason: 'investigating cost', coverage: 'declared' });
    expect(s.body.data.notice).toBe(lifecycleService.SUSPENSION_NOTICE);
    expect(s.body.data.notice).toMatch(/has not been switched off/);
    expect(s.body.data.agent.previousState).toBeUndefined();
    // Suspending again keeps the first reason.
    const again = await cto.post('/api/v1/agents/alpha-agent/suspend', { reason: 'second time' });
    expect(again.status).toBe(200);
    expect(again.body.data.agent.suspendedReason).toBe('investigating cost');
    expect((await cto.post('/api/v1/agents/alpha-agent/activate')).status).toBe(409);
    const resumed = await cto.post('/api/v1/agents/alpha-agent/resume');
    expect(resumed.status).toBe(200);
    expect(resumed.body.data.state).toBe('active');
    expect(resumed.body.data.suspendedReason).toBeUndefined();
    const notSuspended = await cto.post('/api/v1/agents/alpha-agent/resume');
    expect(notSuspended.status).toBe(409);
    expect(notSuspended.body.error.message).toBe('agent is not suspended');
  });

  it('resumes a suspended draft as a draft, and lets compliance suspend but not retire', async () => {
    const compliance = h.as('compliance');
    expect((await compliance.post('/api/v1/agents/ops-bot/suspend', { reason: 'no owner sign-off' })).status).toBe(200);
    const resumed = await compliance.post('/api/v1/agents/ops-bot/resume');
    expect(resumed.status).toBe(200);
    expect(resumed.body.data.state).toBe('draft');
    expect((await compliance.post('/api/v1/agents/ops-bot/retire')).status).toBe(403);
    expect((await h.as('owner').post('/api/v1/agents/ops-bot/suspend', { reason: 'owner cannot suspend' })).status).toBe(403);
  });

  it('retires an entry, keeps it readable and refuses later decisions', async () => {
    const cto = h.as('cto');
    const retired = await cto.post('/api/v1/agents/alpha-agent/retire');
    expect(retired.status).toBe(200);
    expect(retired.body.data.state).toBe('retired');
    expect((await cto.post('/api/v1/agents/alpha-agent/retire')).body.data.state).toBe('retired');
    const tooLate = await cto.post('/api/v1/agents/alpha-agent/suspend', { reason: 'too late' });
    expect(tooLate.status).toBe(409);
    expect(tooLate.body.error.message).toBe('agent is retired');
    expect((await cto.post('/api/v1/agents/alpha-agent/resume')).status).toBe(409);
    expect((await cto.post('/api/v1/agents/alpha-agent/activate')).status).toBe(409);
    expect((await cto.get('/api/v1/agents/alpha-agent')).body.data.state).toBe('retired');
    expect(ids(await cto.get('/api/v1/agents?state=retired'))).toEqual(['alpha-agent']);
  });
});

describe('POST /api/v1/suspensions', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await registryHarness();
  });

  it('requires exactly one selector', async () => {
    const none = await h.as('cto').post('/api/v1/suspensions', { reason: 'incident' });
    expect(none.status).toBe(422);
    expect(none.body.error.message).toBe('exactly one of businessUnitId or modelRef is required');
    expect((await h.as('cto').post('/api/v1/suspensions', { businessUnitId: 'finance', modelRef: 'demo-model', reason: 'incident' })).status).toBe(422);
    expect((await h.as('owner').post('/api/v1/suspensions', { businessUnitId: 'finance', reason: 'incident' })).status).toBe(403);
  });

  it('suspends only agents the actor may suspend, with the same notice', async () => {
    const scoped = await h.as('ops-cto').post('/api/v1/suspensions', { modelRef: 'demo-model', reason: 'model incident' });
    expect(scoped.status, scoped.text).toBe(200);
    expect(scoped.body.data.suspended).toEqual(['ops-bot']);
    expect([...scoped.body.data.skipped].sort()).toEqual(['alpha-agent', 'invoice-review']);
    expect(scoped.body.data.notice).toBe(lifecycleService.SUSPENSION_NOTICE);
    // Already suspended agents are skipped, not suspended twice.
    const byUnit = await h.as('cto').post('/api/v1/suspensions', { businessUnitId: 'operations', reason: 'unit incident' });
    expect(byUnit.body.data).toMatchObject({ suspended: [], skipped: ['ops-bot'] });
    const finance = await h.as('cto').post('/api/v1/suspensions', { businessUnitId: 'finance', reason: 'unit incident' });
    expect(finance.body.data).toMatchObject({ suspended: ['invoice-review'], skipped: [] });
    expect((await h.as('cto').get('/api/v1/agents/invoice-review')).body.data).toMatchObject({ state: 'suspended', suspendedReason: 'unit incident' });
  });

  it('never matches retired agents, and needs a reason only when something is suspended', async () => {
    expect((await h.as('cto').post('/api/v1/agents/alpha-agent/retire')).status).toBe(200);
    const none = await h.as('cto').post('/api/v1/suspensions', { businessUnitId: 'technology' });
    expect(none.status).toBe(200);
    expect(none.body.data).toMatchObject({ suspended: [], skipped: [] });
    expect((await h.as('cto').post('/api/v1/agents/invoice-review/resume')).status).toBe(200);
    const noReason = await h.as('cto').post('/api/v1/suspensions', { businessUnitId: 'finance' });
    expect(noReason.status).toBe(422);
    expect((await h.as('cto').get('/api/v1/agents/invoice-review')).body.data.state).toBe('draft');
  });
});
