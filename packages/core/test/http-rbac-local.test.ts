// SPDX-License-Identifier: Apache-2.0
// Router transport behaviour, RBAC helpers and the in-memory adapters (local only, not AWS evidence).
import { beforeAll, describe, expect, it } from 'vitest';
import { ROUTES, type RolesDocument } from '@acp/contracts';
import {
  AcpError,
  InMemoryBlobStore,
  InMemoryDirectory,
  StoreUnavailableError,
  can,
  checkClaims,
  createRouter,
  handlers,
  hasRole,
  matchRoute,
  pageParams,
  require as requirePermission,
  resolveHumanPrincipal,
  visibleUnits,
  type HttpRequest,
  type RouteContext,
  type RouteHandler,
} from '@acp/core';
import { createHarness, type Harness } from './api-fixtures';

const adminClaims = { sub: 'admin', username: 'admin', token_use: 'access', groups: ['acp-administrators'] };
const req = (over: Partial<HttpRequest>): HttpRequest => ({ method: 'GET', path: '/api/v1/me', query: {}, headers: {}, claims: adminClaims, ...over });
const parse = (body: string) => JSON.parse(body) as { data?: unknown; meta?: Record<string, unknown>; error?: Record<string, any> };

describe('router', () => {
  let h: Harness;
  const logged: Array<{ msg: string; fields?: Record<string, unknown> }> = [];
  beforeAll(async () => {
    h = await createHarness();
    h.ctx.log = { info: () => undefined, warn: () => undefined, error: (msg: string, fields?: Record<string, unknown>) => logged.push({ msg, fields }) };
  });
  const routerWith = (overrides: Partial<Record<string, RouteHandler>>, opts: { service?: 'reporting-api' } = {}) => createRouter(h.ctx, { handlers: { ...handlers, ...overrides }, ...opts });

  it('answers 405 for a known path with another method and 404 for unknown paths', async () => {
    const r = await h.handle(req({ method: 'DELETE' }));
    expect(r.status).toBe(405);
    expect(parse(r.body).error).toMatchObject({ code: 'not_found', message: 'method not allowed' });
    expect(r.headers['content-type']).toBe('application/json; charset=utf-8');
    const missing = await h.handle(req({ path: '/api/v1/nothing-here' }));
    expect(missing.status).toBe(404);
    expect(parse(missing.body).error!.message).toBe('route not found');
    // Lower-case methods are normalised.
    expect((await h.handle(req({ method: 'get' }))).status).toBe(200);
  });

  it('serves only the routes of its own service, and only implemented ones', async () => {
    const reportingOnly = routerWith({}, { service: 'reporting-api' });
    const me = await reportingOnly(req({}));
    expect(me.status).toBe(404);
    expect(parse(me.body).error!.message).toBe('route not found');
    expect((await reportingOnly(req({ path: '/api/v1/audit' }))).status).toBe(200);
    const controlOnly = createRouter(h.ctx, { handlers, service: 'control-api' });
    expect((await controlOnly(req({}))).status).toBe(200);
    expect((await controlOnly(req({ path: '/api/v1/audit' }))).status).toBe(404);
    const empty = createRouter(h.ctx, { handlers: {} });
    const r = await empty(req({}));
    expect(r.status).toBe(404);
    expect(parse(r.body).error!.message).toBe('route not implemented');
  });

  it('rejects oversize and non-object bodies', async () => {
    const big = await h.handle(req({ method: 'POST', path: '/api/v1/agents', rawBody: JSON.stringify({ markdown: 'x'.repeat(600 * 1024) }) }));
    expect(big.status).toBe(413);
    expect(parse(big.body).error!.code).toBe('payload_too_large');
    for (const rawBody of ['[1,2]', '"text"', 'null', '42', '{not json']) {
      const r = await h.handle(req({ method: 'POST', path: '/api/v1/agents', rawBody }));
      expect(r.status).toBe(422);
      expect(parse(r.body).error!.message).toBe('request body must be a JSON object');
    }
    // An empty body is treated as {}.
    const empty = await h.handle(req({ method: 'POST', path: '/api/v1/agents', rawBody: '', claims: { ...adminClaims, sub: 'cto', username: 'cto', groups: ['acp-cto'] } }));
    expect(parse(empty.body).error!.message).toBe('markdown is required');
  });

  it('requires a valid access token and the route permission', async () => {
    const none = await h.handle(req({ claims: undefined }));
    expect(none.status).toBe(401);
    expect(parse(none.body).error).toMatchObject({ code: 'unauthenticated', message: 'authentication required', retryable: false });
    const idToken = await h.handle(req({ claims: { ...adminClaims, token_use: 'id' } }));
    expect(parse(idToken.body).error!.message).toBe('access token required');
    const expired = await h.handle(req({ claims: { ...adminClaims, exp: 1 } }));
    expect(parse(expired.body).error!.message).toBe('token expired');
    const strict = createRouter(h.ctx, { handlers, claimsExpectation: { clientId: 'console', issuer: 'https://issuer.example' } });
    expect(parse((await strict(req({ claims: { ...adminClaims, client_id: 'other' } }))).body).error!.message).toBe('token issued for another client');
    expect(parse((await strict(req({ claims: { ...adminClaims, client_id: 'console', iss: 'https://evil.example' } }))).body).error!.message).toBe('unexpected token issuer');
    expect((await strict(req({ claims: { ...adminClaims, client_id: 'console', iss: 'https://issuer.example' } }))).status).toBe(200);
    const unmapped = await h.handle(req({ claims: { ...adminClaims, groups: ['acp-unmapped'] } }));
    expect(unmapped.status).toBe(200);
    expect((await h.handle(req({ path: '/api/v1/agents', claims: { ...adminClaims, groups: ['acp-unmapped'] } }))).status).toBe(403);
    const noPerm = await h.handle(req({ path: '/api/v1/users', claims: { ...adminClaims, sub: 'ceo', username: 'ceo', groups: ['acp-ceo'] } }));
    expect(noPerm.status).toBe(403);
    expect(parse(noPerm.body).error).toMatchObject({ code: 'forbidden', message: 'missing permission users.admin' });
  });

  it('wraps handler results with request id, meta and defaults', async () => {
    const router = routerWith({
      'GET /api/v1/me': async () => ({ meta: { note: 'x' } }),
      'GET /api/v1/health': async () => ({ status: 202, data: { ok: true } }),
    });
    const r = await router(req({ requestId: 'req-123' }));
    expect(r.status).toBe(200);
    expect(r.headers['x-request-id']).toBe('req-123');
    expect(r.headers).toMatchObject({ 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' });
    expect(parse(r.body)).toEqual({ data: null, meta: { note: 'x' } });
    const h2 = await router(req({ path: '/api/v1/health' }));
    expect(h2.status).toBe(202);
    expect(parse(h2.body)).toEqual({ data: { ok: true } });
    expect(h2.headers['x-request-id']).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
  });

  it('serves raw bodies with sanitised attachment names', async () => {
    const router = routerWith({
      'GET /api/v1/me': async () => ({ raw: { body: 'a,b\r\n', contentType: 'text/csv; charset=utf-8' } }),
      'GET /api/v1/health': async () => ({ status: 201, raw: { body: '# x', contentType: 'text/markdown', filename: 'my file/../"x".md' } }),
    });
    const plain = await router(req({}));
    expect(plain.status).toBe(200);
    expect(plain.body).toBe('a,b\r\n');
    expect(plain.headers['content-type']).toBe('text/csv; charset=utf-8');
    expect(plain.headers['content-disposition']).toBeUndefined();
    const named = await router(req({ path: '/api/v1/health' }));
    expect(named.status).toBe(201);
    expect(named.headers['content-disposition']).toBe('attachment; filename="my_file_..__x_.md"');
  });

  it('maps errors to the stable shape without leaking messages', async () => {
    logged.length = 0;
    const router = routerWith({
      'GET /api/v1/me': async () => {
        throw new Error('secret detail from request');
      },
      'GET /api/v1/health': async () => {
        throw 'a string';
      },
      'GET /api/v1/setup': async () => {
        throw new StoreUnavailableError(new Error('timeout'));
      },
      'GET /api/v1/users': async () => {
        throw new AcpError('conflict', 'nope', { details: { a: 1 } });
      },
    });
    const crash = await router(req({ requestId: 'req-err' }));
    expect(crash.status).toBe(500);
    expect(parse(crash.body).error).toEqual({ code: 'internal_error', message: 'internal error', requestId: 'req-err', retryable: false });
    expect(crash.body).not.toContain('secret detail');
    expect(logged[0]!.msg).toBe('unhandled error');
    expect(logged[0]!.fields).toMatchObject({ requestId: 'req-err', error: 'Error' });
    expect(JSON.stringify(logged[0]!.fields)).not.toContain('secret detail');
    const str = await router(req({ path: '/api/v1/health' }));
    expect(str.status).toBe(500);
    expect(logged[1]!.fields).toMatchObject({ error: 'unknown', where: '' });
    const store = await router(req({ path: '/api/v1/setup' }));
    expect(store.status).toBe(503);
    expect(parse(store.body).error).toMatchObject({ code: 'dependency_unavailable', retryable: true });
    const conflict = await router(req({ path: '/api/v1/users' }));
    expect(conflict.status).toBe(409);
    expect(parse(conflict.body).error).toMatchObject({ code: 'conflict', message: 'nope', details: { a: 1 } });
  });

  it('rejects over-long path parameters', () => {
    expect(matchRoute('GET', `/api/v1/agents/${'a'.repeat(129)}`)).toBeUndefined();
    expect(matchRoute('GET', `/api/v1/agents/${'a'.repeat(128)}`)).toMatchObject({ params: { id: 'a'.repeat(128) } });
    expect(matchRoute('GET', '/api/v1/agents/a%20b')).toMatchObject({ params: { id: 'a b' } });
  });

  it('parses page parameters', () => {
    expect(pageParams({})).toEqual({ limit: 50, cursor: undefined });
    expect(pageParams({ limit: '200', cursor: 'abc_-1' })).toEqual({ limit: 200, cursor: 'abc_-1' });
    expect(pageParams({ cursor: 'a/b' }).cursor).toBeUndefined();
    expect(pageParams({ cursor: 'x'.repeat(2001) }).cursor).toBeUndefined();
    expect(() => pageParams({ limit: '0' })).toThrow(/limit must be 1-200/);
  });

  it('handlers refuse to run without the principal their route needs', async () => {
    const rc = (path: string, method = 'GET'): RouteContext => ({ ctx: h.ctx, req: req({ path, method }), route: ROUTES.find((r) => r.path === path && r.method === method)!, params: {}, body: {}, requestId: 'direct' });
    await expect(handlers['GET /api/v1/me']!(rc('/api/v1/me'))).rejects.toMatchObject({ code: 'unauthenticated', status: 401 });
    await expect(handlers['GET /api/v1/dashboards/{role}']!(rc('/api/v1/dashboards/{role}'))).rejects.toMatchObject({ code: 'unauthenticated', status: 401 });
  });
});

describe('rbac helpers', () => {
  const roles: RolesDocument = {
    kind: 'Roles',
    schemaVersion: 1,
    roles: [
      { id: 'cto', permissions: ['agents.read', 'agents.suspend'] },
      { id: 'agent_owner', ownedAgentsOnly: true, permissions: ['agents.read', 'agents.write'] },
    ],
    groupBindings: [
      { group: 'ops-cto', roles: ['cto'], businessUnits: ['operations'] },
      { group: 'fin-cto', roles: ['cto'], businessUnits: ['finance'] },
      { group: 'owners', roles: ['agent_owner'], businessUnits: ['*'] },
      { group: 'ghost', roles: ['ceo'], businessUnits: ['*'] },
    ],
  };
  const claims = (groups: string[]) => ({ sub: 'u1', token_use: 'access', groups });

  it('validates subject, token use and expiry', () => {
    const now = new Date('2026-12-02T00:00:00Z');
    expect(() => checkClaims({ sub: '', token_use: 'access', groups: [] }, { now })).toThrow('missing subject');
    expect(() => checkClaims({ sub: 'u', token_use: 'id', groups: [] }, { now })).toThrow('access token required');
    expect(() => checkClaims({ sub: 'u', token_use: 'access', exp: now.getTime() / 1000, groups: [] }, { now })).toThrow('token expired');
    expect(() => checkClaims({ sub: 'u', token_use: 'access', exp: now.getTime() / 1000 + 1, groups: [] }, { now, clientId: '' })).not.toThrow();
  });

  it('skips bindings to undefined roles and falls back to sub for the user id', () => {
    const p = resolveHumanPrincipal(claims(['ghost', 'ops-cto']), roles);
    expect(p.userId).toBe('u1');
    expect(p.roles).toEqual(['cto']);
    expect([...p.permissions].sort()).toEqual(['agents.read', 'agents.suspend']);
  });

  it('checks permissions with and without a resource', () => {
    const p = resolveHumanPrincipal(claims(['ops-cto', 'owners']), roles);
    expect(can(p, 'agents.suspend')).toBe(true);
    expect(can(p, 'agents.write')).toBe(true);
    expect(can(p, 'agents.retire')).toBe(false);
    expect(can(p, 'agents.suspend', { businessUnitId: 'finance' })).toBe(false);
    expect(can(p, 'agents.write', { businessUnitId: 'finance' })).toBe(false);
    expect(can(p, 'agents.write', { businessUnitId: 'finance', ownerUserIds: [undefined, 'u1'] })).toBe(true);
    expect(() => requirePermission(p, 'agents.suspend', { businessUnitId: 'operations' })).not.toThrow();
    expect(() => requirePermission(p, 'agents.retire')).toThrow(expect.objectContaining({ status: 403, message: 'missing permission agents.retire' }));
    expect(() => requirePermission(p, 'agents.suspend', { businessUnitId: 'finance' })).toThrow(expect.objectContaining({ status: 404 }));
  });

  it('checks roles in scope', () => {
    const p = resolveHumanPrincipal(claims(['ops-cto', 'owners']), roles);
    expect(hasRole(p, 'cto')).toBe(true);
    expect(hasRole(p, 'cto', { businessUnitId: 'operations' })).toBe(true);
    expect(hasRole(p, 'cto', { businessUnitId: 'finance' })).toBe(false);
    expect(hasRole(p, 'agent_owner', { businessUnitId: 'finance' })).toBe(true);
    expect(hasRole(p, 'cfo')).toBe(false);
  });

  it('computes visible business units per permission', () => {
    const scoped = resolveHumanPrincipal(claims(['ops-cto', 'fin-cto', 'owners']), roles);
    expect(visibleUnits(scoped, 'agents.suspend')).toEqual(new Set(['operations', 'finance']));
    expect(visibleUnits(scoped, 'agents.read')).toEqual(new Set(['operations', 'finance', '*owned']));
    expect(visibleUnits(scoped, 'agents.retire')).toEqual(new Set());
    const admin = resolveHumanPrincipal(claims(['acp-administrators']), roles);
    expect(visibleUnits(admin, 'config.read')).toBe('*');
  });

});

describe('local in-memory adapters', () => {
  it('keeps blobs immutable', async () => {
    const blobs = new InMemoryBlobStore();
    await blobs.putImmutable('k', 'v1');
    await blobs.putImmutable('k', 'v1');
    await expect(blobs.putImmutable('k', 'v2')).rejects.toThrow('refusing to overwrite immutable object k');
    expect(await blobs.get('k')).toBe('v1');
    expect(await blobs.get('missing')).toBeUndefined();
  });

  it('manages directory users', async () => {
    const dir = new InMemoryDirectory();
    dir.add('u1', 'u1@example.org', ['g1']);
    const invited = await dir.invite('new@example.org', ['g2']);
    expect(invited).toMatchObject({ userId: 'user-2', status: 'FORCE_CHANGE_PASSWORD', groups: ['g2'] });
    expect((await dir.listUsers()).map((u) => u.userId)).toEqual(['u1', 'user-2']);
    expect(await dir.setGroups('u1', ['g3'])).toMatchObject({ groups: ['g3'] });
    await expect(dir.setGroups('ghost', [])).rejects.toThrow('user not found');
    expect(await dir.getUser('ghost')).toBeUndefined();
  });
});
