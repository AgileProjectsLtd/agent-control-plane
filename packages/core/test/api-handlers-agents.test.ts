// SPDX-License-Identifier: Apache-2.0
// Route-handler tests for the agent registry, bindings, versions, lifecycle and permissions routes,
// driven through the in-process router with simulated identities (not AWS evidence).
import { beforeAll, describe, expect, it } from 'vitest';
import { createLocalContext, createRouter, handlers, seedFromDirectory } from '@acp/core';
import { DEFAULTS_DIR } from '../../../scripts/local/harness';
import { activeMarkdown, addScopedUsers, agentCardMarkdown, createHarness, extraCard, type Harness } from './api-fixtures';

/** Three agents in three business units with different owners and names. */
async function registryHarness(): Promise<Harness> {
  const h = await createHarness();
  await addScopedUsers(h);
  expect((await h.as('owner').post('/api/v1/agents', { markdown: agentCardMarkdown() })).status).toBe(201);
  const ops = await h.as('cto').post('/api/v1/agents', { markdown: extraCard('ops-bot', { businessUnitId: 'operations', businessOwner: 'techowner', technicalOwner: 'owner' }) });
  expect(ops.status, ops.text).toBe(201);
  const alpha = extraCard('alpha-agent', { businessUnitId: 'technology', businessOwner: 'cto', technicalOwner: 'cto' }).replace('name: Invoice Review Agent', 'name: Alpha Helper');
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
    expect(r.body.data[0].coverage.overall).toBe('unverified');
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
    expect(ids(await cto.get('/api/v1/agents?coverage=unverified'))).toHaveLength(3);
    const managed = await cto.get('/api/v1/agents?coverage=managed');
    expect(managed.body.data).toEqual([]);
    expect(managed.body.meta.total).toBe(0);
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
    expect((await h.as('nobody').get('/api/v1/agents')).status).toBe(403);
    expect((await h.as('approver').get('/api/v1/agents')).status).toBe(403);
  });

  it('hides out-of-scope agents as not found on detail routes', async () => {
    expect((await h.as('ops-cto').get('/api/v1/agents/invoice-review')).status).toBe(404);
    expect((await h.as('owner').get('/api/v1/agents/alpha-agent')).status).toBe(404);
    expect((await h.as('cto').get('/api/v1/agents/no-such-agent')).status).toBe(404);
    const ok = await h.as('ops-cto').get('/api/v1/agents/ops-bot');
    expect(ok.status).toBe(200);
    expect(ok.body.data).toMatchObject({ agentId: 'ops-bot', businessUnitId: 'operations', state: 'suspended' });
    expect(ok.body.data.cardMarkdown).toContain('id: ops-bot');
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
    expect(me.body.data.permissions).toContain('agents.suspend');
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

  it('refuses registration outside the actor business units', async () => {
    const r = await h.as('ops-cto').post('/api/v1/agents', { markdown: extraCard('fin-two', { businessUnitId: 'finance' }) });
    expect(r.status).toBe(403);
    expect(r.body.error).toMatchObject({ code: 'forbidden', message: 'not permitted to register agents in this business unit' });
    const ok = await h.as('ops-cto').post('/api/v1/agents', { markdown: extraCard('ops-two', { businessUnitId: 'operations' }) });
    expect(ok.status, ok.text).toBe(201);
    expect(ok.body.data).toMatchObject({ agentId: 'ops-two', state: 'draft', revision: 1 });
    // Roles without agents.write are stopped by the route permission.
    expect((await h.as('ceo').post('/api/v1/agents', { markdown: extraCard('ceo-agent') })).status).toBe(403);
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
    expect(ok.body.data).toMatchObject({ agentId: 'invoice-review', revision: 2, purpose: 'Review invoices and summarise exceptions.' });
    const renamed = await owner.patch('/api/v1/agents/invoice-review', { markdown: md.replace('id: invoice-review', 'id: other-id'), expectedRevision: 2 });
    expect(renamed.status).toBe(422);
    // Out-of-scope edits look like a missing agent.
    expect((await owner.patch('/api/v1/agents/alpha-agent', { markdown: md, expectedRevision: 1 })).status).toBe(404);
  });
});

describe('bindings', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await registryHarness();
  });

  it('validates stage, role ARN and kind', async () => {
    const admin = h.as('admin');
    const role = h.ctx.iam.createCustomerRole('deployer-a', '/ci/');
    const badStage = await admin.post('/api/v1/agents/alpha-agent/bindings', { kind: 'deployer', stage: 'staging', roleArn: role });
    expect(badStage.status).toBe(422);
    expect(badStage.body.error.message).toBe('stage must be sandbox or production');
    const noArn = await admin.post('/api/v1/agents/alpha-agent/bindings', { kind: 'deployer', stage: 'sandbox' });
    expect(noArn.body.error.message).toBe('roleArn is required');
    const badKind = await admin.post('/api/v1/agents/alpha-agent/bindings', { kind: 'reader', stage: 'sandbox', roleArn: role });
    expect(badKind.status).toBe(422);
    expect(badKind.body.error.message).toBe('kind must be workload or deployer');
    const malformed = await admin.post('/api/v1/agents/alpha-agent/bindings', { kind: 'deployer', stage: 'sandbox', roleArn: 'not-an-arn' });
    expect(malformed.status).toBe(422);
    const missingRole = await admin.post('/api/v1/agents/alpha-agent/bindings', { kind: 'deployer', stage: 'sandbox', roleArn: 'arn:aws:iam::111111111111:role/ci/does-not-exist' });
    expect(missingRole.status).toBe(422);
    expect(missingRole.body.error.message).toBe('deployment role not found');
    // Owners cannot bind roles (no permissions.apply).
    expect((await h.as('owner').post('/api/v1/agents/invoice-review/bindings', { kind: 'deployer', stage: 'sandbox', roleArn: role })).status).toBe(403);
  });

  it('binds a deployer with its observed role id, then revokes it idempotently', async () => {
    const admin = h.as('admin');
    const role = h.ctx.iam.createCustomerRole('deployer-b', '/ci/');
    const b = await admin.post('/api/v1/agents/alpha-agent/bindings', { kind: 'deployer', stage: 'production', roleArn: role });
    expect(b.status, b.text).toBe(201);
    expect(b.body.data).toMatchObject({ kind: 'deployer', stage: 'production', status: 'active', roleArn: role, roleId: h.ctx.iam.roles.get('deployer-b')!.roleId });
    const again = await admin.post('/api/v1/agents/alpha-agent/bindings', { kind: 'deployer', stage: 'production', roleArn: role });
    expect(again.status).toBe(409);
    const id = b.body.data.bindingId as string;
    const revoked = await admin.del(`/api/v1/agents/alpha-agent/bindings/${id}`);
    expect(revoked.status).toBe(200);
    expect(revoked.body.data.status).toBe('revoked');
    const twice = await admin.del(`/api/v1/agents/alpha-agent/bindings/${id}`);
    expect(twice.status).toBe(200);
    expect(twice.body.data.status).toBe('revoked');
    expect((await admin.del('/api/v1/agents/alpha-agent/bindings/bnd_missing')).status).toBe(404);
    const detail = await h.as('cto').get('/api/v1/agents/alpha-agent');
    expect(detail.body.data.bindings).toEqual([expect.objectContaining({ bindingId: id, status: 'revoked' })]);
  });

  it('adopts an existing workload role through the bindings route', async () => {
    const roleArn = h.ctx.iam.createCustomerRole('ops-existing', '/apps/');
    const r = await h.as('admin').post('/api/v1/agents/ops-bot/bindings', { kind: 'workload', stage: 'sandbox', roleArn });
    expect(r.status, r.text).toBe(201);
    expect(r.body.data.binding).toMatchObject({ kind: 'workload', stage: 'sandbox', roleArn });
    expect(r.body.data.state.adopted).toBe(true);
    // An adopted customer role does not match the compiled desired state: binding stays unverified.
    expect(r.body.data.drift.critical).toBe(true);
    expect(r.body.data.binding.status).toBe('pending_verification');
  });

  it('binds a deployer without observation when no IAM controller is configured', async () => {
    const ctx = createLocalContext();
    for (const u of ['admin', 'cto', 'owner', 'techowner']) ctx.directory.add(u, `${u}@example.org`, u === 'admin' ? ['acp-administrators'] : u === 'cto' ? ['acp-cto'] : ['acp-agent-owners']);
    await seedFromDirectory(ctx, DEFAULTS_DIR);
    const handle = createRouter({ ...ctx, iam: undefined }, { handlers });
    const call = (user: string, groups: string[], method: string, path: string, body?: unknown) =>
      handle({ method, path, query: {}, headers: {}, rawBody: body === undefined ? undefined : JSON.stringify(body), claims: { sub: user, username: user, token_use: 'access', groups } });
    expect((await call('owner', ['acp-agent-owners'], 'POST', '/api/v1/agents', { markdown: agentCardMarkdown() })).status).toBe(201);
    const res = await call('admin', ['acp-administrators'], 'POST', '/api/v1/agents/invoice-review/bindings', { kind: 'deployer', stage: 'sandbox', roleArn: 'arn:aws:iam::111111111111:role/ci/unobserved' });
    expect(res.status, res.body).toBe(201);
    const data = JSON.parse(res.body).data;
    expect(data).toMatchObject({ kind: 'deployer', status: 'active', roleName: 'unobserved' });
    expect(data.roleId).toBeUndefined();
    // Permission apply and reconcile fail closed without an IAM controller.
    const apply = await call('admin', ['acp-administrators'], 'POST', '/api/v1/agents/invoice-review/permissions/apply', { stage: 'sandbox', mode: 'create' });
    expect(apply.status).toBe(503);
    expect(JSON.parse(apply.body).error).toMatchObject({ code: 'dependency_unavailable', retryable: true });
  });
});

describe('versions', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await registryHarness();
  });

  it('creates, lists, reads and withdraws a version', async () => {
    const owner = h.as('owner');
    const bad = await owner.post('/api/v1/agents/invoice-review/versions', { version: '1.0.0', artifactDigest: 'XYZ', sourceCommit: 'abc1234' });
    expect(bad.status).toBe(422);
    const v = await owner.post('/api/v1/agents/invoice-review/versions', { version: '1.0.0', artifactDigest: 'a'.repeat(64), sourceCommit: 'abc1234' });
    expect(v.status, v.text).toBe(201);
    expect(v.body.data).toMatchObject({ agentId: 'invoice-review', version: '1.0.0', state: 'draft' });
    expect((await owner.post('/api/v1/agents/invoice-review/versions', { version: '1.0.0', artifactDigest: 'a'.repeat(64), sourceCommit: 'abc1234' })).status).toBe(409);
    const list = await h.as('ceo').get('/api/v1/agents/invoice-review/versions');
    expect(list.status).toBe(200);
    expect(list.body.data.map((x: any) => x.version)).toEqual(['1.0.0']);
    const detail = await h.as('ceo').get('/api/v1/agents/invoice-review/versions/1.0.0');
    expect(detail.status).toBe(200);
    expect(detail.body.data).toMatchObject({ version: '1.0.0', evaluationResults: [] });
    expect((await h.as('ceo').get('/api/v1/agents/invoice-review/versions/9.9.9')).status).toBe(404);
    // No sandbox workload binding yet: a test request is refused.
    const test = await owner.post('/api/v1/agents/invoice-review/versions/1.0.0/test');
    expect(test.status).toBe(409);
    expect(test.body.error.message).toBe('agent has no verified sandbox workload binding');
    const submit = await owner.post('/api/v1/agents/invoice-review/versions/1.0.0/submit');
    expect(submit.status).toBe(409);
    const rollback = await h.as('cto').post('/api/v1/agents/invoice-review/versions/1.0.0/rollback', { comment: 'x' });
    expect(rollback.status).toBe(409);
    const approve = await h.as('cto').post('/api/v1/agents/invoice-review/versions/1.0.0/approve', { decision: 'maybe' });
    expect(approve.status).toBe(422);
    const activate = await h.as('cto').post('/api/v1/agents/invoice-review/versions/1.0.0/activate');
    expect(activate.status).toBe(409);
    const w = await owner.post('/api/v1/agents/invoice-review/versions/1.0.0/withdraw');
    expect(w.status).toBe(200);
    expect(w.body.data.state).toBe('withdrawn');
    expect((await owner.post('/api/v1/agents/invoice-review/versions/1.0.0/withdraw')).status).toBe(409);
    // Owners cannot create versions for agents they do not own.
    expect((await owner.post('/api/v1/agents/alpha-agent/versions', { version: '1.0.0', artifactDigest: 'a'.repeat(64), sourceCommit: 'abc1234' })).status).toBe(404);
  });
});

describe('lifecycle, model breaker and permissions', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await registryHarness();
  });

  it('reports and validates the model breaker', async () => {
    const r = await h.as('ceo').get('/api/v1/agents/invoice-review/model-breaker');
    expect(r.status).toBe(200);
    expect(r.body.data.sandbox).toMatchObject({ agentId: 'invoice-review', stage: 'sandbox', tripped: false });
    expect(r.body.data.production).toMatchObject({ stage: 'production', tripped: false });
    const badStage = await h.as('cto').post('/api/v1/agents/invoice-review/model-breaker/reset', { stage: 'qa', reason: 'checked' });
    expect(badStage.status).toBe(422);
    const notTripped = await h.as('cto').post('/api/v1/agents/invoice-review/model-breaker/reset', { stage: 'sandbox', reason: 'checked' });
    expect(notTripped.status).toBe(409);
    expect(notTripped.body.error.message).toBe('model access is not suspended for this stage');
  });

  it('suspends, resumes and retires with state checks', async () => {
    const cto = h.as('cto');
    expect((await cto.post('/api/v1/agents/alpha-agent/suspend', {})).status).toBe(422);
    const s = await cto.post('/api/v1/agents/alpha-agent/suspend', { reason: 'investigating cost' });
    expect(s.status).toBe(200);
    expect(s.body.data.agent).toMatchObject({ agentId: 'alpha-agent', state: 'suspended', suspendedReason: 'investigating cost' });
    expect(s.body.data.cancelledApprovals).toBe(0);
    expect(s.body.data.notice).toMatch(/cannot terminate external runtimes/);
    expect(s.body.data.agent.previousState).toBeUndefined();
    const again = await cto.post('/api/v1/agents/alpha-agent/suspend', { reason: 'second time' });
    expect(again.body.data.agent.suspendedReason).toBe('investigating cost');
    const resumed = await cto.post('/api/v1/agents/alpha-agent/resume');
    expect(resumed.status).toBe(200);
    expect(resumed.body.data.state).toBe('draft');
    const notSuspended = await cto.post('/api/v1/agents/alpha-agent/resume');
    expect(notSuspended.status).toBe(409);
    const retired = await cto.post('/api/v1/agents/alpha-agent/retire');
    expect(retired.status).toBe(200);
    expect(retired.body.data.state).toBe('retired');
    expect((await cto.post('/api/v1/agents/alpha-agent/suspend', { reason: 'too late' })).status).toBe(409);
    // Compliance can suspend but not retire.
    expect((await h.as('compliance').post('/api/v1/agents/invoice-review/retire')).status).toBe(403);
  });

  it('bulk-suspends only agents the actor may suspend', async () => {
    const bad = await h.as('cto').post('/api/v1/suspensions', { reason: 'incident' });
    expect(bad.status).toBe(422);
    const two = await h.as('cto').post('/api/v1/suspensions', { businessUnitId: 'finance', toolId: 'record-write', reason: 'incident' });
    expect(two.status).toBe(422);
    const scoped = await h.as('ops-cto').post('/api/v1/suspensions', { modelRef: 'demo-model', reason: 'model incident' });
    expect(scoped.status).toBe(200);
    expect(scoped.body.data.suspended).toEqual(['ops-bot']);
    expect(scoped.body.data.skipped).toEqual(['invoice-review']);
    expect(scoped.body.data.notice).toMatch(/Suspension stops new controlled actions/);
    const byTool = await h.as('cto').post('/api/v1/suspensions', { toolId: 'record-write', reason: 'tool incident' });
    expect(byTool.body.data).toMatchObject({ suspended: ['invoice-review'], skipped: ['ops-bot'] });
    // Retired agents are never matched, so an empty selection succeeds without a reason check.
    const none = await h.as('cto').post('/api/v1/suspensions', { businessUnitId: 'technology' });
    expect(none.status).toBe(200);
    expect(none.body.data).toMatchObject({ suspended: [], skipped: [] });
  });

  it('shows, reconciles and applies permissions', async () => {
    const admin = h.as('admin');
    const view = await h.as('owner').get('/api/v1/agents/invoice-review/permissions');
    expect(view.status).toBe(200);
    expect(view.body.data.coverage).toMatchObject({ overall: 'unverified', networkNonBypass: 'not_claimed' });
    const rec = await admin.post('/api/v1/agents/invoice-review/permissions/reconcile');
    expect(rec.status).toBe(202);
    expect(rec.body.data).toMatchObject({ sandbox: { status: 'not_configured' }, production: { status: 'not_configured' } });
    const badMode = await admin.post('/api/v1/agents/invoice-review/permissions/apply', { stage: 'sandbox', mode: 'replace' });
    expect(badMode.status).toBe(422);
    const noStage = await admin.post('/api/v1/agents/invoice-review/permissions/apply', { mode: 'create' });
    expect(noStage.status).toBe(422);
    const adoptNoArn = await admin.post('/api/v1/agents/invoice-review/permissions/apply', { stage: 'sandbox', mode: 'adopt' });
    expect(adoptNoArn.body.error.message).toBe('roleArn is required to adopt an existing role');
    const applied = await admin.post('/api/v1/agents/invoice-review/permissions/apply', { stage: 'sandbox', mode: 'create' });
    expect(applied.status, applied.text).toBe(202);
    expect(applied.body.data.binding).toMatchObject({ kind: 'workload', stage: 'sandbox', status: 'active' });
    expect(applied.body.data.drift.critical).toBe(false);
    const rec2 = await admin.post('/api/v1/agents/invoice-review/permissions/reconcile');
    expect(rec2.body.data.production).toEqual({ status: 'not_configured' });
    expect(rec2.body.data.sandbox.status).not.toBe('not_configured');
    // Owners may read but not apply; out-of-scope readers get 404.
    expect((await h.as('owner').post('/api/v1/agents/invoice-review/permissions/apply', { stage: 'sandbox', mode: 'create' })).status).toBe(403);
    expect((await h.as('ops-cto').get('/api/v1/agents/invoice-review/permissions')).status).toBe(404);
  });
});
