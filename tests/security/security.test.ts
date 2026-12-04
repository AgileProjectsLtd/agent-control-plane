// Security tests: IDOR, data minimisation, error hygiene, input limits, contract drift.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROUTES, routeKey } from '@acp/contracts';
import { handlers, redactFields } from '@acp/core';
import { createHarness, REPO_ROOT } from '../../scripts/local/harness';
import { agentCardMarkdown, registerActiveAgent } from '../../scripts/local/scenario';

describe('object-level access and data minimisation', () => {
  it('scopes entries by business unit and by owner, answering 404 rather than disclosing', async () => {
    const h = await createHarness();
    const a = await registerActiveAgent(h);
    await registerActiveAgent(h, { agentId: 'second-agent', businessUnitId: 'operations' });
    // A business-unit-scoped human cannot see another unit's entry (404, not 403, to avoid disclosure).
    h.ctx.directory.add('ops-lead', 'ops@example.org', ['acp-ops-cto']);
    const roles = (await h.as('admin').get('/api/v1/config/roles')).body.data.markdown as string;
    const scoped = roles.replace('groupBindings:\n', 'groupBindings:\n  - group: acp-ops-cto\n    roles: [cto]\n    businessUnits: [operations]\n');
    const up = await h.as('admin').post('/api/v1/config/roles/revisions', { markdown: scoped });
    const rev = (await h.as('admin').get('/api/v1/config')).body.meta.manifest.revision;
    expect((await h.as('admin').post('/api/v1/config/roles/activate', { revision: up.body.data.meta.revision, expectedManifestRevision: rev })).status).toBe(200);
    const ops = h.as('ops-lead');
    expect((await ops.get(`/api/v1/agents/${a}`)).status).toBe(404);
    expect((await ops.get(`/api/v1/agents/${a}/card`)).status).toBe(404);
    expect((await ops.post(`/api/v1/agents/${a}/suspend`, { reason: 'outside my unit' })).status).toBe(404);
    expect((await ops.get(`/api/v1/agents/${a}/benefits`)).status).toBe(404);
    expect((await ops.get('/api/v1/agents/second-agent')).status).toBe(200);
    const list = await ops.get('/api/v1/agents');
    expect(list.body.data.map((x: any) => x.agentId)).toEqual(['second-agent']);
    const bulk = await ops.post('/api/v1/suspensions', { modelRef: 'demo-model', reason: 'Only what I may suspend' });
    expect(bulk.body.data).toMatchObject({ suspended: ['second-agent'], skipped: [a] });
    // Owner-scoped user sees only owned entries.
    h.ctx.directory.add('other-owner', 'o2@example.org', ['acp-agent-owners']);
    expect((await h.as('other-owner').get('/api/v1/agents')).body.data).toEqual([]);
    expect((await h.as('other-owner').get(`/api/v1/agents/${a}`)).status).toBe(404);
    expect((await h.as('other-owner').post(`/api/v1/agents/${a}/activate`)).status).toBe(404);
  });

  it('logs no request bodies', async () => {
    const logs: string[] = [];
    const h = await createHarness();
    h.ctx.log = { info: (m, f) => logs.push(m + JSON.stringify(f)), warn: (m, f) => logs.push(m + JSON.stringify(f)), error: (m, f) => logs.push(m + JSON.stringify(f)) };
    await registerActiveAgent(h);
    await h.as('compliance').post('/api/v1/agents/invoice-review/suspend', { reason: 'A reason that belongs in the audit trail only' });
    expect(logs.join('\n')).not.toContain('A reason that belongs in the audit trail only');
    expect(logs.join('\n')).not.toContain('exception summary');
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
    const md = agentCardMarkdown({ id: 'xss-agent' }) + '\n<script>alert(1)</script>\n';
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
  it('exposes only the human API, authenticated by JWT', () => {
    for (const r of ROUTES) {
      expect(r.path.startsWith('/api/v1/'), r.path).toBe(true);
      expect(r.auth).toBe('jwt');
    }
  });
});
