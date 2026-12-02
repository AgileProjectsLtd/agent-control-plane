// Security tests: IDOR, data minimisation, error hygiene, input limits, contract drift.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROUTES, routeKey } from '@acp/contracts';
import { handlers, redactFields } from '@acp/core';
import { createHarness, REPO_ROOT } from '../../scripts/local/harness';
import { agentCardMarkdown, externalAgentRun, governedReleaseScenario } from '../../scripts/local/scenario';
import { prompt } from '../integration/helpers';

describe('A22 IDOR and data minimisation', () => {
  it('cross-agent and cross-stage access attempts fail', async () => {
    const h = await createHarness();
    const a = await governedReleaseScenario(h);
    const b = await governedReleaseScenario(h, { agentId: 'second-agent', businessUnitId: 'operations' });
    const runA = await externalAgentRun(h, a.prodRoleArn, a.prodRoleId, 'a1');
    const agentB = h.role(b.prodRoleArn, b.prodRoleId);
    expect((await agentB.post(`/agent/v1/runs/${runA.runId}/model`, { model: 'demo-model', messages: [{ role: 'user', content: [{ text: 'x' }] }], maxOutputTokens: 10, idempotencyKey: 'k' })).status).toBe(404);
    expect((await agentB.get(`/agent/v1/runs/${runA.runId}/actions/${runA.approvalActionId}`)).status).toBe(404);
    expect((await agentB.post(`/agent/v1/runs/${runA.runId}/complete`, { technicalStatus: 'failed' })).status).toBe(404);
    // A deployer for agent B cannot fetch agent A's manifest.
    const depB = h.role('arn:aws:iam::111111111111:role/ci/second-agent-prod-deployer', h.ctx.iam.roles.get('second-agent-prod-deployer')!.roleId);
    expect((await depB.get(`/deploy/v1/agents/${a.agentId}/releases/1.0.0/manifest`)).status).toBe(403);
    // A business-unit-scoped human cannot see another unit's agent (404, not 403, to avoid disclosure).
    h.ctx.directory.add('ops-lead', 'ops@example.org', ['acp-ops-cto']);
    const roles = (await h.as('admin').get('/api/v1/config/roles')).body.data.markdown as string;
    const scoped = roles.replace('groupBindings:\n', 'groupBindings:\n  - group: acp-ops-cto\n    roles: [cto]\n    businessUnits: [operations]\n');
    const up = await h.as('admin').post('/api/v1/config/roles/revisions', { markdown: scoped });
    const rev = (await h.as('admin').get('/api/v1/config')).body.meta.manifest.revision;
    expect((await h.as('admin').post('/api/v1/config/roles/activate', { revision: up.body.data.meta.revision, expectedManifestRevision: rev })).status).toBe(200);
    const ops = h.as('ops-lead');
    expect((await ops.get(`/api/v1/agents/${a.agentId}`)).status).toBe(404);
    expect((await ops.get('/api/v1/agents/second-agent')).status).toBe(200);
    expect((await ops.get(`/api/v1/runs/${runA.runId}`)).status).toBe(404);
    const list = await ops.get('/api/v1/agents');
    expect(list.body.data.map((x: any) => x.agentId)).toEqual(['second-agent']);
    // Owner-scoped user sees only owned agents.
    h.ctx.directory.add('other-owner', 'o2@example.org', ['acp-agent-owners']);
    expect((await h.as('other-owner').get('/api/v1/agents')).body.data).toEqual([]);
    expect((await h.as('other-owner').get(`/api/v1/agents/${a.agentId}`)).status).toBe(404);
  });

  it('never persists or logs raw prompts or model output by default', async () => {
    const logs: string[] = [];
    const h = await createHarness();
    h.ctx.log = { info: (m, f) => logs.push(m + JSON.stringify(f)), warn: (m, f) => logs.push(m + JSON.stringify(f)), error: (m, f) => logs.push(m + JSON.stringify(f)) };
    const s = await governedReleaseScenario(h);
    await externalAgentRun(h, s.prodRoleArn, s.prodRoleId, 'p');
    const dump = JSON.stringify(h.ctx.store.dump());
    expect(dump).not.toContain(prompt);
    expect(dump).not.toContain('synthetic: purchase order check required');
    expect(logs.join('\n')).not.toContain(prompt);
  });

  it('redacts sensitive structured log fields', () => {
    expect(redactFields({ prompt: 'secret', nested: { authorization: 'Bearer x', ok: 1 }, count: 2 })).toEqual({ prompt: '[redacted]', nested: { authorization: '[redacted]', ok: 1 }, count: 2 });
  });
});

describe('API hygiene', () => {
  it('uses the stable error shape, no stack traces, bounded inputs', async () => {
    const h = await createHarness();
    const admin = { claims: { sub: 'admin', username: 'admin', token_use: 'access', groups: ['acp-administrators'] } };
    const bad = await h.handle({ method: 'POST', path: '/api/v1/agents', query: {}, headers: {}, rawBody: '{not json', ...admin });
    expect(bad.status).toBe(422);
    const body = JSON.parse(bad.body);
    expect(Object.keys(body.error).sort()).toEqual(['code', 'message', 'requestId', 'retryable']);
    expect(bad.body).not.toMatch(/at .*\.ts:\d+/);
    const huge = await h.handle({ method: 'POST', path: '/api/v1/agents', query: {}, headers: {}, rawBody: JSON.stringify({ markdown: 'x'.repeat(600 * 1024) }), ...admin });
    expect(huge.status).toBe(413);
    const unknown = await h.handle({ method: 'GET', path: '/api/v1/nope', query: {}, headers: {}, ...admin });
    expect(unknown.status).toBe(404);
    const noAuth = await h.handle({ method: 'GET', path: '/api/v1/agents', query: {}, headers: {} });
    expect(noAuth.status).toBe(401);
    const idToken = await h.handle({ method: 'GET', path: '/api/v1/agents', query: {}, headers: {}, claims: { sub: 'admin', token_use: 'id', groups: ['acp-administrators'] } });
    expect(idToken.status).toBe(401);
    const expired = await h.handle({ method: 'GET', path: '/api/v1/agents', query: {}, headers: {}, claims: { sub: 'admin', token_use: 'access', exp: 1, groups: ['acp-administrators'] } });
    expect(expired.status).toBe(401);
    expect(bad.headers['x-content-type-options']).toBe('nosniff');
  });

  it('Agent Card Markdown with HTML is stored verbatim and served as JSON/text, never as HTML', async () => {
    const h = await createHarness();
    const md = agentCardMarkdown({ id: 'xss-agent' }).replace('permissionsRef: invoice-review-permissions\n', '') + '\n<script>alert(1)</script>\n';
    expect((await h.as('cto').post('/api/v1/agents', { markdown: md })).status).toBe(201);
    const card = await h.handle({ method: 'GET', path: '/api/v1/agents/xss-agent/card', query: {}, headers: {}, claims: { sub: 'cto', username: 'cto', token_use: 'access', groups: ['acp-cto'] } });
    expect(card.headers['content-type']).toMatch(/^text\/markdown/);
    expect(card.headers['content-disposition']).toMatch(/attachment/);
  });
});

describe('contract drift', () => {
  it('every route in the canonical table has a handler and vice versa', () => {
    const keys = ROUTES.map(routeKey).sort();
    expect(Object.keys(handlers).sort()).toEqual(keys);
  });
  it('generated schemas, types and OpenAPI are up to date', async () => {
    const { renderAll } = await import('../../packages/contracts/scripts/generate-types');
    const files = await renderAll();
    for (const [rel, content] of Object.entries(files)) {
      expect(readFileSync(join(REPO_ROOT, 'packages/contracts', rel), 'utf8'), `${rel} is stale; run pnpm generate`).toBe(content);
    }
  });
  it('machine routes never use JWT auth and human routes never use IAM', () => {
    for (const r of ROUTES) {
      if (r.path.startsWith('/agent/v1') ) expect(r.auth).toBe('iam-workload');
      if (r.path.startsWith('/deploy/v1')) expect(r.auth).toBe('iam-deployer');
      if (r.path.startsWith('/api/v1')) expect(r.auth).toBe('jwt');
    }
  });
});
