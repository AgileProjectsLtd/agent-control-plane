// SPDX-License-Identifier: Apache-2.0
// Route-handler tests for configuration, model and tool catalogue routes (in-process, simulated adapters).
import { beforeAll, describe, expect, it } from 'vitest';
import { activateDoc, activeMarkdown, addScopedUsers, createHarness, type Harness } from './api-fixtures';

const FIXED = new Date('2026-12-02T10:00:00Z');

describe('configuration read routes', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness({ clock: { now: () => FIXED } });
  });

  it('lists active documents with the manifest and latest draft revision', async () => {
    const org = (await activeMarkdown(h, 'organisation')).replace('name: My Organisation', 'name: Draft Org');
    expect((await h.as('admin').post('/api/v1/config/organisation/revisions', { markdown: org })).status).toBe(201);
    const r = await h.as('cto').get('/api/v1/config');
    expect(r.status).toBe(200);
    expect(r.body.meta.count).toBe(r.body.data.length);
    expect(r.body.meta.manifest).toMatchObject({ revision: 1, activatedBy: 'system', activatedAt: FIXED.toISOString() });
    const orgMeta = r.body.data.find((d: any) => d.docId === 'organisation');
    expect(orgMeta).toMatchObject({ docId: 'organisation', kind: 'Organisation', revision: 1, status: 'active', latestRevision: 2 });
    const roles = r.body.data.find((d: any) => d.docId === 'roles');
    expect(roles).toMatchObject({ revision: 1, latestRevision: 1, status: 'active' });
    expect(r.body.data.map((d: any) => d.docId)).toEqual(expect.arrayContaining(['models', 'tools', 'budgets', 'dashboard.cfo']));
    // Roles without config.read are refused by the route permission.
    expect((await h.as('owner').get('/api/v1/config')).status).toBe(403);
  });

  it('returns active content and 404 for unknown documents', async () => {
    const r = await h.as('cfo').get('/api/v1/config/organisation');
    expect(r.status).toBe(200);
    expect(r.body.data.meta).toMatchObject({ docId: 'organisation', revision: 1, status: 'active' });
    expect(r.body.data.markdown).toContain('name: My Organisation');
    expect(r.body.data.data.businessUnits.map((u: any) => u.id)).toEqual(['operations', 'finance', 'technology']);
    expect(r.body.data.manifestRevision).toBe(1);
    const missing = await h.as('cfo').get('/api/v1/config/no-such-doc');
    expect(missing.status).toBe(404);
    expect(missing.body.error.message).toBe('document not found');
  });

  it('lists revisions with statuses and reads a specific revision', async () => {
    const list = await h.as('admin').get('/api/v1/config/organisation/revisions');
    expect(list.status).toBe(200);
    expect(list.body.data.map((m: any) => [m.revision, m.status])).toEqual([
      [2, 'draft'],
      [1, 'active'],
    ]);
    const rev = await h.as('admin').get('/api/v1/config/organisation/revisions/2');
    expect(rev.status).toBe(200);
    expect(rev.body.data.meta).toMatchObject({ docId: 'organisation', revision: 2, author: 'admin' });
    expect(rev.body.data.markdown).toContain('name: Draft Org');
    expect(rev.body.data.data.name).toBe('Draft Org');
    expect(Array.isArray(rev.body.data.issues)).toBe(true);
    for (const bad of ['0', '-1', 'abc', '1.5']) {
      const r = await h.as('admin').get(`/api/v1/config/organisation/revisions/${bad}`);
      expect(r.status).toBe(422);
      expect(r.body.error.message).toBe('revision must be a positive integer');
    }
    expect((await h.as('admin').get('/api/v1/config/organisation/revisions/99')).status).toBe(404);
    expect((await h.as('admin').get('/api/v1/config/unknown/revisions')).body.data).toEqual([]);
  });

  it('exports active configuration as Markdown and JSON', async () => {
    const res = await h.handle({ method: 'GET', path: '/api/v1/config-export', query: {}, headers: {}, claims: { sub: 'admin', username: 'admin', token_use: 'access', groups: ['acp-administrators'] } });
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('text/markdown; charset=utf-8');
    expect(res.headers['content-disposition']).toBe('attachment; filename="acp-config-2026-12-02.md"');
    expect(res.body).toMatch(/^<!-- acp:document budgets revision=1 sha256=[0-9a-f]{64} -->\n---\nkind: Budgets/);
    expect(res.body).toContain('<!-- acp:document organisation revision=1 sha256=');
    expect(res.body).not.toContain('Draft Org');
    const json = await h.as('admin').get('/api/v1/config-export?format=json');
    expect(json.status).toBe(200);
    const docIds = json.body.data.map((d: any) => d.docId);
    expect(docIds).toEqual([...docIds].sort((a: string, b: string) => a.localeCompare(b)));
    expect(json.body.data.find((d: any) => d.docId === 'roles')).toMatchObject({ revision: 1, hash: expect.stringMatching(/^[0-9a-f]{64}$/), markdown: expect.stringContaining('kind: Roles') });
  });
});

describe('configuration upload and validation', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
  });

  it('rejects missing markdown, unsupported ids and mismatched documents', async () => {
    const admin = h.as('admin');
    expect((await admin.post('/api/v1/config/organisation/revisions', {})).body.error.message).toBe('markdown is required');
    const org = await activeMarkdown(h, 'organisation');
    for (const id of ['mystery', 'agent-card.invoice-review']) {
      const r = await admin.post(`/api/v1/config/${id}/revisions`, { markdown: org });
      expect(r.status).toBe(422);
      expect(r.body.error.message).toBe('unsupported document id');
    }
    const mismatch = await admin.post('/api/v1/config/budgets/revisions', { markdown: org });
    expect(mismatch.status).toBe(422);
    expect(mismatch.body.error.message).toBe('document id organisation does not match budgets');
    // CEO has no config.write.
    expect((await h.as('ceo').post('/api/v1/config/organisation/revisions', { markdown: org })).status).toBe(403);
  });

  it('validates Markdown without storing it', async () => {
    const org = await activeMarkdown(h, 'organisation');
    const ok = await h.as('cto').post('/api/v1/config/organisation/validate', { markdown: org });
    expect(ok.status).toBe(200);
    expect(ok.body.data).toMatchObject({ valid: true, note: expect.stringContaining('syntax and schema only') });
    const wrongDoc = await h.as('cto').post('/api/v1/config/budgets/validate', { markdown: org });
    expect(wrongDoc.status).toBe(200);
    expect(wrongDoc.body.data).toEqual({ valid: false, issues: [{ path: '/', message: 'document id organisation does not match budgets', severity: 'error' }] });
    const broken = await h.as('cto').post('/api/v1/config/organisation/validate', { markdown: '---\nkind: Organisation\nschemaVersion: 1\n---\n' });
    expect(broken.body.data.valid).toBe(false);
    expect(broken.body.data.issues.length).toBeGreaterThan(0);
    expect(broken.body.data.issues.every((i: any) => typeof i.message === 'string')).toBe(true);
    expect((await h.as('cto').post('/api/v1/config/organisation/validate', { markdown: '' })).status).toBe(422);
    // No revisions stored by validation.
    expect((await h.as('cto').get('/api/v1/config/organisation/revisions')).body.data).toHaveLength(1);
  });

  it('validates a stored revision with a diff and impact preview', async () => {
    const org = (await activeMarkdown(h, 'organisation')).replace('name: My Organisation', 'name: Renamed Org');
    const up = await h.as('admin').post('/api/v1/config/organisation/revisions', { markdown: org });
    expect(up.status).toBe(201);
    expect(up.body.data.meta).toMatchObject({ docId: 'organisation', revision: 2, status: 'draft' });
    const v = await h.as('cto').post('/api/v1/config/organisation/validate', { revision: 2 });
    expect(v.status).toBe(200);
    expect(v.body.data.valid).toBe(true);
    expect(v.body.data.diff[0].docId).toBe('organisation');
    expect(v.body.data.diff[0].lines).toEqual(expect.arrayContaining([{ op: '-', text: 'name: My Organisation' }, { op: '+', text: 'name: Renamed Org' }]));
    expect(v.body.data.impact.summary[0]).toMatch(/Organisation change applies to all registered agents/);
    for (const body of [{}, { revision: '2' }, { revision: 2.5 }]) {
      const r = await h.as('cto').post('/api/v1/config/organisation/validate', body);
      expect(r.status).toBe(422);
      expect(r.body.error.message).toBe('revision or markdown is required');
    }
    expect((await h.as('cto').post('/api/v1/config/organisation/validate', { revision: 42 })).status).toBe(404);
  });
});

describe('configuration activation', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
    await addScopedUsers(h);
  });

  const manifestRevision = async () => (await h.as('admin').get('/api/v1/config')).body.meta.manifest.revision as number;

  it('requires an activation permission for the document kind', async () => {
    const ceo = await h.as('ceo').post('/api/v1/config/organisation/activate', { revision: 1, expectedManifestRevision: 1 });
    expect(ceo.status).toBe(403);
    expect(ceo.body.error.message).toBe('activation requires config.activate');
    const policy = await h.as('approver').post('/api/v1/config/policy.baseline/activate', { revision: 1, expectedManifestRevision: 1 });
    expect(policy.status).toBe(403);
    expect(policy.body.error.message).toBe('activation requires config.activate or config.activate.policy');
    // CFO may activate budgets but not models.
    const models = await h.as('cfo').post('/api/v1/config/models/activate', { revision: 1, expectedManifestRevision: 1 });
    expect(models.body.error.message).toBe('activation requires config.activate or config.activate.models');
  });

  it('requires integer revision and expected manifest revision, and detects stale manifests', async () => {
    for (const body of [{}, { revision: 1 }, { expectedManifestRevision: 1 }, { revision: '1', expectedManifestRevision: 1 }]) {
      const r = await h.as('admin').post('/api/v1/config/organisation/activate', body);
      expect(r.status).toBe(422);
      expect(r.body.error.message).toBe('revision and expectedManifestRevision are required');
    }
    const budgets = (await activeMarkdown(h, 'budgets')).replace(/\n$/, '\n\nRevised.\n');
    const up = await h.as('admin').post('/api/v1/config/budgets/revisions', { markdown: budgets });
    const stale = await h.as('cfo').post('/api/v1/config/budgets/activate', { revision: up.body.data.meta.revision, expectedManifestRevision: 0 });
    expect(stale.status).toBe(409);
    expect(stale.body.error.details).toEqual({ currentRevision: await manifestRevision() });
    const current = await manifestRevision();
    const act = await h.as('cfo').post('/api/v1/config/budgets/activate', { revision: up.body.data.meta.revision, expectedManifestRevision: current, reason: 'quarterly review' });
    expect(act.status, act.text).toBe(200);
    expect(act.body.data).toMatchObject({ revision: current + 1, activatedBy: 'cfo' });
    expect(act.body.data.documents.budgets.revision).toBe(up.body.data.meta.revision);
  });

  it('enforces an independent activator when the organisation requires it', async () => {
    const org = (await activeMarkdown(h, 'organisation')).replace('requireIndependentConfigApprover: false', 'requireIndependentConfigApprover: true');
    await activateDoc(h, 'organisation', org);
    const budgets = (await activeMarkdown(h, 'budgets')).replace(/\n$/, '\n\nSecond revision.\n');
    const up = await h.as('cfo').post('/api/v1/config/budgets/revisions', { markdown: budgets });
    expect(up.status).toBe(201);
    const self = await h.as('cfo').post('/api/v1/config/budgets/activate', { revision: up.body.data.meta.revision, expectedManifestRevision: await manifestRevision() });
    expect(self.status).toBe(403);
    expect(self.body.error).toMatchObject({ code: 'self_approval_forbidden', message: 'configuration must be activated by someone other than its author' });
    const other = await h.as('admin').post('/api/v1/config/budgets/activate', { revision: up.body.data.meta.revision, expectedManifestRevision: await manifestRevision() });
    expect(other.status, other.text).toBe(200);
    expect(other.body.data.activatedBy).toBe('admin');
  });
});

describe('models and tools', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
  });

  it('lists the model catalogue and runs a synthetic preflight', async () => {
    const before = await h.as('ceo').get('/api/v1/models');
    expect(before.status).toBe(403);
    const list = await h.as('cto').get('/api/v1/models');
    expect(list.status).toBe(200);
    expect(list.body.data.models.map((m: any) => m.id)).toEqual(['demo-model', 'primary-model']);
    expect(list.body.data.models[0].preflight).toBeNull();
    expect(list.body.data.models[1]).toMatchObject({ usable: false, blockedReason: expect.any(String) });
    const pf = await h.as('cto').post('/api/v1/models/demo-model/preflight');
    expect(pf.status).toBe(200);
    expect(pf.body.data).toMatchObject({ ok: true, modelId: 'acp-synthetic-v1', checks: [{ name: 'synthetic', ok: true }] });
    const after = await h.as('cto').get('/api/v1/models');
    expect(after.body.data.models[0].preflight).toMatchObject({ ok: true, modelId: 'acp-synthetic-v1', stale: false });
    expect((await h.as('cto').post('/api/v1/models/nope/preflight')).status).toBe(404);
    const placeholder = await h.as('cto').post('/api/v1/models/primary-model/preflight');
    expect(placeholder.status).toBe(422);
    expect(placeholder.body.error.message).toBe('configure a verified model ID before preflight');
    // Admins hold config.read but not models.manage.
    expect((await h.as('admin').post('/api/v1/models/demo-model/preflight')).status).toBe(403);
  });

  it('reports the simulated inspector result for a configured Bedrock model', async () => {
    const models = (await activeMarkdown(h, 'models')).replace('REPLACE_WITH_VERIFIED_REGION_MODEL_ID', 'example.model-v1:0');
    await activateDoc(h, 'models', models);
    const pf = await h.as('cto').post('/api/v1/models/primary-model/preflight');
    expect(pf.status, pf.text).toBe(200);
    expect(pf.body.data.ok).toBe(false);
    expect(pf.body.data.checks).toEqual([
      { name: 'simulated', ok: false, detail: 'local mode cannot verify Bedrock model access' },
      { name: 'pricing', ok: false, detail: 'pricing unknown: budget-controlled inference blocked' },
    ]);
    const audit = await h.as('admin').get('/api/v1/audit?action=model.preflight');
    expect(audit.body.data.map((e: any) => e.outcome)).toEqual(['failed', 'success']);
  });

  it('lists tools without revealing secrets', async () => {
    const r = await h.as('compliance').get('/api/v1/tools');
    expect(r.status).toBe(200);
    expect(r.body.data.map((t: any) => t.id)).toEqual(['fixture-invoices', 'draft-email', 'simulated-email', 'record-write']);
    for (const t of r.body.data) {
      expect(t.realSideEffect).toBe(false);
      expect(t.secretArn).toBeNull();
    }
  });

  it('flags real side effects and masks configured secret ARNs', async () => {
    const tools = (await activeMarkdown(h, 'tools')).replace(
      'tools:\n',
      'tools:\n  - id: real-email\n    name: Real email\n    adapter: ses-email\n    adapterVersion: 1\n    capability: external_email\n    inputSchemaRef: email-input\n    timeoutMs: 2000\n    risk: high\n    stages: [production]\n    enabled: false\n    idempotent: false\n    sender: noreply@example.org\n    secretArn: arn:aws:secretsmanager:us-east-1:111111111111:secret:acp/acp/connector-AbCdEf\n    allowedResourceIds: ["@example.org"]\n    approval: {approverRole: approver}\n',
    );
    await activateDoc(h, 'tools', tools);
    const r = await h.as('cto').get('/api/v1/tools');
    const real = r.body.data.find((t: any) => t.id === 'real-email');
    expect(real).toMatchObject({ realSideEffect: true, secretArn: '[configured]' });
    expect(r.text).not.toContain('connector-AbCdEf');
  });
});

describe('identity, health, setup and user routes', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
  });

  it('reports health and setup status to administrators only', async () => {
    const health = await h.as('admin').get('/api/v1/health');
    expect(health.status).toBe(200);
    expect(health.body.data).toBeTypeOf('object');
    expect((await h.as('cto').get('/api/v1/health')).status).toBe(403);
    const setup = await h.as('admin').get('/api/v1/setup');
    expect(setup.status).toBe(200);
    expect(setup.body.data.steps.map((s: any) => s.id)).toContain('confirm-organisation');
    const step = await h.as('admin').post('/api/v1/setup/steps/confirm-organisation');
    expect(step.status).toBe(200);
    const after = await h.as('admin').get('/api/v1/setup');
    expect(after.body.data.steps.find((s: any) => s.id === 'confirm-organisation')).toMatchObject({ completed: true, by: 'admin' });
    expect((await h.as('admin').post('/api/v1/setup/steps/not-a-step')).status).toBe(422);
  });

  it('lists, invites and regroups users', async () => {
    const list = await h.as('admin').get('/api/v1/users');
    expect(list.status).toBe(200);
    expect(list.body.data.map((u: any) => u.userId)).toEqual(expect.arrayContaining(['admin', 'cfo']));
    const invited = await h.as('admin').post('/api/v1/users', { email: 'new.person@example.org', groups: ['acp-ceo'] });
    expect(invited.status, invited.text).toBe(201);
    expect(invited.body.data).toMatchObject({ email: 'new.person@example.org', groups: ['acp-ceo'] });
    expect((await h.as('admin').post('/api/v1/users', { email: 'new.person@example.org', groups: [] })).status).toBe(409);
    expect((await h.as('admin').post('/api/v1/users', { email: 'not-an-email', groups: [] })).status).toBe(422);
    const regroup = await h.as('admin').put('/api/v1/users/cfo/groups', { groups: ['acp-cfo', 'acp-ceo'] });
    expect(regroup.status, regroup.text).toBe(200);
    expect(regroup.body.data.groups).toEqual(['acp-cfo', 'acp-ceo']);
    expect((await h.as('admin').put('/api/v1/users/ghost/groups', { groups: [] })).status).toBe(404);
    expect((await h.as('admin').put('/api/v1/users/admin/groups', { groups: [] })).status).toBe(409);
    expect((await h.as('cfo').get('/api/v1/users')).status).toBe(403);
  });
});
