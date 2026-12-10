// SPDX-License-Identifier: Apache-2.0
// The HTTP layer itself: matching routes, reading bodies, checking who is asking and which workspace they mean,
// the shape of every answer, and what an error may and may not say. In-memory only; not AWS evidence.
import { describe, expect, it } from 'vitest';
import { ROUTES, WORKSPACE_HEADER, routeKey } from '@acp/contracts';
import { AcpError, StoreUnavailableError } from '../src/errors';
import { asClientError, createRouter, errorResponse, matchRoute, pageParams, requestedWorkspace, singleWorkspace, type HttpRequest, type RouteContext, type RouteHandler, type RouterOptions } from '../src/http';
import { handlers } from '../src/api/handlers';
import { InMemoryBlobStore, InMemoryDirectory } from '../src/adapters/local';
import { createLocalContext } from '../src/local-context';
import { checkClaims, userIdOf } from '../src/rbac';
import { hostedTenancy } from '../src/tenancy';
import { testClock, world, type World } from './workspace-fixtures';

const claimsOf = (userId: string) => ({ sub: userId, username: userId, token_use: 'access' });
const parse = (body: string) => JSON.parse(body) as { data?: any; meta?: Record<string, unknown>; error?: Record<string, any> };

interface Setup {
  w: World;
  workspaceId: string;
  req(over?: Partial<HttpRequest>): HttpRequest;
  /** A request to a workspace route, as the founder, naming the workspace. */
  inWorkspace(over?: Partial<HttpRequest>): HttpRequest;
  router(overrides?: Partial<Record<string, RouteHandler>>, opts?: Partial<RouterOptions>): (req: HttpRequest) => Promise<{ status: number; headers: Record<string, string>; body: string }>;
  logged: Array<{ msg: string; fields?: Record<string, unknown> }>;
}

async function setup(): Promise<Setup> {
  const w = world();
  const workspaceId = await w.workspace('ana');
  await w.join(workspaceId, 'ana', 'olive', ['owner']);
  const logged: Setup['logged'] = [];
  w.root.log = { info: () => undefined, warn: () => undefined, error: (msg: string, fields?: Record<string, unknown>) => void logged.push({ msg, fields }) };
  const req = (over: Partial<HttpRequest> = {}): HttpRequest => ({ method: 'GET', path: '/api/v1/me', query: {}, headers: {}, claims: claimsOf('ana'), ...over });
  return {
    w,
    workspaceId,
    logged,
    req,
    inWorkspace: (over = {}) => req({ path: '/api/v1/workspace', headers: { [WORKSPACE_HEADER]: workspaceId }, ...over }),
    router: (overrides = {}, opts = {}) => createRouter(w.root, { handlers: { ...handlers, ...overrides }, tenancy: hostedTenancy(), ...opts }),
  };
}

describe('matching a request to a route', () => {
  it('answers 405 for a known path with another method and 404 for a path nobody serves', async () => {
    const s = await setup();
    const handle = s.router();
    const wrongMethod = await handle(s.req({ method: 'DELETE' }));
    expect(wrongMethod.status).toBe(405);
    expect(parse(wrongMethod.body).error).toMatchObject({ code: 'not_found', message: 'method not allowed', retryable: false });
    expect(wrongMethod.headers['content-type']).toBe('application/json; charset=utf-8');
    const missing = await handle(s.req({ path: '/api/v1/nothing-here' }));
    expect(missing.status).toBe(404);
    expect(parse(missing.body).error).toMatchObject({ code: 'not_found', message: 'route not found' });
    for (const path of ['/api/v1/me/', '/api/v1', '/API/V1/ME', '/api/v2/me', '/api/v1/use-cases/a/b/c/d', '/api/v1/config', '/api/v1/users', '']) {
      expect((await handle(s.req({ path }))).status, path).toBe(404);
    }
    // The method is not case-sensitive.
    expect((await handle(s.req({ method: 'get' }))).status).toBe(200);
  });

  it('says so when a route in the table has no handler', async () => {
    const s = await setup();
    const r = await createRouter(s.w.root, { handlers: {}, tenancy: hostedTenancy() })(s.req());
    expect(r.status).toBe(404);
    expect(parse(r.body).error!.message).toBe('route not implemented');
  });

  it('every route in the table is served, and nothing is served that is not in the table', () => {
    expect(Object.keys(handlers).sort()).toEqual(ROUTES.map(routeKey).sort());
  });

  it('takes path parameters as text, decoded, and refuses over-long, control-character and malformed ones', () => {
    const found = (m: ReturnType<typeof matchRoute>) => (m && m !== 'method_not_allowed' ? { key: routeKey(m.route), params: m.params } : m);
    expect(found(matchRoute('GET', '/api/v1/use-cases/visit-notes'))).toEqual({ key: 'GET /api/v1/use-cases/{id}', params: { id: 'visit-notes' } });
    expect(found(matchRoute('PUT', '/api/v1/use-cases/visit-notes/activity/2026-11'))).toEqual({ key: 'PUT /api/v1/use-cases/{id}/activity/{month}', params: { id: 'visit-notes', month: '2026-11' } });
    expect(found(matchRoute('GET', '/api/v1/use-cases/a%20b'))).toMatchObject({ params: { id: 'a b' } });
    expect(matchRoute('DELETE', '/api/v1/me')).toBe('method_not_allowed');
    expect(matchRoute('POST', '/agent/v1/runs')).toBeUndefined();
    expect(matchRoute('GET', `/api/v1/use-cases/${'a'.repeat(129)}`)).toBeUndefined();
    expect(found(matchRoute('GET', `/api/v1/use-cases/${'a'.repeat(128)}`))).toMatchObject({ params: { id: 'a'.repeat(128) } });
    expect(matchRoute('GET', '/api/v1/use-cases/%00x')).toBeUndefined();
    expect(matchRoute('GET', '/api/v1/use-cases/a%0Ab')).toBeUndefined();
    expect(matchRoute('GET', '/api/v1/use-cases/a%7Fb')).toBeUndefined();
    expect(matchRoute('GET', '/api/v1/use-cases/%E0%A4%A')).toBeUndefined();
    // An encoded slash is part of the id, never another path segment.
    expect(found(matchRoute('GET', '/api/v1/use-cases/a%2Fcard'))).toEqual({ key: 'GET /api/v1/use-cases/{id}', params: { id: 'a/card' } });
  });

  it('a malformed or unknown id in a path is a 404, not an error', async () => {
    const s = await setup();
    const handle = s.router();
    for (const path of ['/api/v1/use-cases/%E0%A4%A', `/api/v1/use-cases/${'a'.repeat(129)}`, '/api/v1/use-cases/%00', '/api/v1/use-cases/..%2F..%2Fetc', '/api/v1/use-cases/__proto__', '/api/v1/use-cases/constructor']) {
      const r = await handle(s.inWorkspace({ path }));
      expect(r.status, path).toBe(404);
      expect(parse(r.body).error!.code).toBe('not_found');
    }
    expect(s.logged).toEqual([]);
  });
});

describe('reading the request body', () => {
  it('refuses a body that is too large or is not a JSON object', async () => {
    const s = await setup();
    const handle = s.router();
    const big = await handle(s.req({ method: 'POST', path: '/api/v1/workspaces', rawBody: JSON.stringify({ name: 'x'.repeat(600 * 1024) }) }));
    expect(big.status).toBe(413);
    expect(parse(big.body).error).toMatchObject({ code: 'payload_too_large', message: 'request body too large' });
    // Size is counted in bytes, not characters.
    const multibyte = JSON.stringify({ name: 'é'.repeat(300 * 1024) });
    expect(multibyte.length).toBeLessThan(512 * 1024);
    expect((await handle(s.req({ method: 'POST', path: '/api/v1/workspaces', rawBody: multibyte }))).status).toBe(413);
    for (const rawBody of ['[1,2]', '"text"', 'null', '42', 'true', '{not json', '{"a":1}{"b":2}']) {
      const r = await handle(s.req({ method: 'POST', path: '/api/v1/workspaces', rawBody }));
      expect(r.status, rawBody).toBe(422);
      expect(parse(r.body).error).toMatchObject({ code: 'validation_failed', message: 'request body must be a JSON object' });
      expect(r.body).not.toContain('not json');
    }
  });

  it('treats no body and an empty body as an empty object', async () => {
    const s = await setup();
    let seen: unknown;
    const handle = s.router({ 'POST /api/v1/workspaces': async (rc) => ((seen = rc.body), { status: 201, data: null }) });
    expect((await handle(s.req({ method: 'POST', path: '/api/v1/workspaces', rawBody: '' }))).status).toBe(201);
    expect(seen).toEqual({});
    expect((await handle(s.req({ method: 'POST', path: '/api/v1/workspaces' }))).status).toBe(201);
    expect(seen).toEqual({});
    await handle(s.req({ method: 'POST', path: '/api/v1/workspaces', rawBody: '{"name":"Wattlebrook","nested":{"a":[1]}}' }));
    expect(seen).toEqual({ name: 'Wattlebrook', nested: { a: [1] } });
  });

  it('a body key called __proto__ does not change what an object is', async () => {
    const s = await setup();
    const r = await s.router()(s.inWorkspace({ method: 'POST', path: '/api/v1/use-cases', rawBody: '{"__proto__":{"alreadyInUse":true},"card":{"__proto__":{"risk":"low"},"name":"Probe"}}' }));
    expect(r.status).toBe(422);
    expect(({} as Record<string, unknown>).alreadyInUse).toBeUndefined();
    expect(({} as Record<string, unknown>).risk).toBeUndefined();
  });
});

describe('who is asking', () => {
  it('needs verified claims from an access token that has not expired', async () => {
    const s = await setup();
    const handle = s.router();
    const none = await handle(s.req({ claims: undefined }));
    expect(none.status).toBe(401);
    expect(parse(none.body).error).toMatchObject({ code: 'unauthenticated', message: 'authentication required', retryable: false });
    const message = async (claims: HttpRequest['claims']) => {
      const r = await handle(s.req({ claims }));
      expect(r.status).toBe(401);
      return parse(r.body).error!.message as string;
    };
    expect(await message({ ...claimsOf('ana'), sub: '' })).toBe('missing subject');
    expect(await message({ ...claimsOf('ana'), token_use: 'id' })).toBe('access token required');
    expect(await message({ sub: 'ana' })).toBe('access token required');
    expect(await message({ ...claimsOf('ana'), exp: 1 })).toBe('token expired');
    const now = s.w.clock.now().getTime() / 1000;
    expect(await message({ ...claimsOf('ana'), exp: now })).toBe('token expired');
    expect((await handle(s.req({ claims: { ...claimsOf('ana'), exp: now + 1 } }))).status).toBe(200);
  });

  it('identity never comes from a header, a query parameter or the body', async () => {
    const s = await setup();
    const handle = s.router();
    const headers = { authorization: 'Bearer anything', 'x-user': 'ana', 'x-acp-user': 'ana', 'x-forwarded-user': 'ana', cookie: 'session=ana' };
    expect((await handle(s.req({ claims: undefined, headers, query: { userId: 'ana', sub: 'ana' } }))).status).toBe(401);
    expect((await handle(s.inWorkspace({ claims: undefined, headers: { ...headers, [WORKSPACE_HEADER]: s.workspaceId } }))).status).toBe(401);
    const asOlive = await handle(s.req({ claims: claimsOf('olive'), headers, query: { userId: 'ana' }, rawBody: '{"userId":"ana","sub":"ana"}' }));
    expect(parse(asOlive.body).data).toMatchObject({ userId: 'olive', email: 'olive@example.org' });
  });

  it('when told which client and issuer to expect, accepts no other', async () => {
    const s = await setup();
    const strict = s.router({}, { claimsExpectation: { clientId: 'console', issuer: 'https://issuer.example.org' } });
    const message = async (extra: Record<string, unknown>) => parse((await strict(s.req({ claims: { ...claimsOf('ana'), ...extra } }))).body).error?.message;
    expect(await message({ client_id: 'other', iss: 'https://issuer.example.org' })).toBe('token issued for another client');
    expect(await message({ iss: 'https://issuer.example.org' })).toBe('token issued for another client');
    expect(await message({ client_id: 'console', iss: 'https://elsewhere.example.org' })).toBe('unexpected token issuer');
    expect(await message({ client_id: 'console' })).toBe('unexpected token issuer');
    expect((await strict(s.req({ claims: { ...claimsOf('ana'), client_id: 'console', iss: 'https://issuer.example.org' } }))).status).toBe(200);
  });

  it('checkClaims: subject, token use, client, issuer and expiry', () => {
    const now = new Date('2026-12-02T00:00:00Z');
    const base = { sub: 'u', token_use: 'access' };
    expect(() => checkClaims({ sub: '', token_use: 'access' }, { now })).toThrow('missing subject');
    expect(() => checkClaims({ sub: 'u', token_use: 'id' }, { now })).toThrow('access token required');
    expect(() => checkClaims({ ...base, exp: now.getTime() / 1000 }, { now })).toThrow('token expired');
    expect(() => checkClaims({ ...base, exp: now.getTime() / 1000 + 1 }, { now, clientId: '' })).not.toThrow();
    expect(() => checkClaims({ ...base, client_id: 'c', iss: 'i', exp: 2e9 }, { clientId: 'c', issuer: 'i', now })).not.toThrow();
    expect(() => checkClaims({ ...base, client_id: 'other' }, { clientId: 'c', now })).toThrow(/another client/);
    // The optional automation client is accepted alongside the console client; nothing else is.
    expect(() => checkClaims({ ...base, client_id: 'auto' }, { clientId: ['c', 'auto'], now })).not.toThrow();
    expect(() => checkClaims({ ...base, client_id: 'other' }, { clientId: ['c', 'auto'], now })).toThrow(/another client/);
    expect(() => checkClaims(base, { clientId: ['c'], now })).toThrow(/another client/);
    expect(() => checkClaims({ ...base, iss: 'evil' }, { issuer: 'i', now })).toThrow(/issuer/);
    try {
      checkClaims({ sub: '' }, { now });
      expect.unreachable();
    } catch (e) {
      expect(e).toMatchObject({ code: 'unauthenticated', status: 401 });
    }
    expect(userIdOf({ sub: 'abc-123', username: 'ana' })).toBe('ana');
    expect(userIdOf({ sub: 'abc-123' })).toBe('abc-123');
  });
});

describe('which workspace', () => {
  it('account routes run without one; workspace routes run inside the one named', async () => {
    const s = await setup();
    const seen: RouteContext[] = [];
    const spy: RouteHandler = async (rc) => (seen.push(rc), { data: null });
    const handle = s.router({ 'GET /api/v1/me': spy, 'GET /api/v1/workspace': spy });
    await handle(s.req({ requestId: 'req-a' }));
    expect(seen[0]).toMatchObject({ requestId: 'req-a', account: { userId: 'ana' }, params: {}, body: {}, route: { scope: 'account', path: '/api/v1/me' } });
    expect(seen[0]!.ctx).toBe(s.w.root);
    expect(seen[0]!.human).toBeUndefined();
    expect(seen[0]!.binding).toBeUndefined();
    await handle(s.inWorkspace({ claims: claimsOf('olive') }));
    const rc = seen[1]!;
    expect(rc.ctx).not.toBe(s.w.root);
    expect(rc.root).toBe(s.w.root);
    expect((rc.ctx as { workspace?: { workspaceId: string } }).workspace!.workspaceId).toBe(s.workspaceId);
    expect(rc.human).toMatchObject({ kind: 'human', userId: 'olive', email: 'olive@example.org', roles: ['owner'] });
    expect(rc.binding!.roles).toEqual(['owner']);
  });

  it('uses a person’s only workspace when none is named, and asks when that is not one', async () => {
    const s = await setup();
    const handle = s.router();
    const only = await handle(s.inWorkspace({ headers: {} }));
    expect(only.status).toBe(200);
    expect(parse(only.body).data.workspaceId).toBe(s.workspaceId);
    expect((await handle(s.inWorkspace({ headers: { [WORKSPACE_HEADER]: '' } }))).status).toBe(200);

    s.w.person('nobody');
    const none = await handle(s.inWorkspace({ headers: {}, claims: claimsOf('nobody') }));
    expect(none.status).toBe(400);
    expect(parse(none.body).error).toMatchObject({ code: 'workspace_required', message: 'choose a workspace: send its id in the x-acp-workspace header', retryable: false });
    const second = await s.w.workspace('ana', 'Second organisation');
    const two = await handle(s.inWorkspace({ headers: {} }));
    expect(two.status).toBe(400);
    expect(parse(two.body).error!.code).toBe('workspace_required');
    expect(parse((await handle(s.inWorkspace({ headers: { [WORKSPACE_HEADER]: second } }))).body).data.name).toBe('Second organisation');
  });

  it('a workspace that is not yours, does not exist or is badly named is not there', async () => {
    const s = await setup();
    const handle = s.router();
    s.w.person('nobody');
    const stranger = await handle(s.inWorkspace({ claims: claimsOf('nobody') }));
    expect(stranger.status).toBe(404);
    expect(parse(stranger.body).error).toMatchObject({ code: 'not_found', message: 'workspace not found' });
    const other = await s.w.workspace('ben');
    const notMine = await handle(s.inWorkspace({ headers: { [WORKSPACE_HEADER]: other } }));
    const missing = await handle(s.inWorkspace({ headers: { [WORKSPACE_HEADER]: other.replace(/.$/, (c) => (c === 'a' ? 'b' : 'a')) } }));
    expect(notMine.status).toBe(404);
    // Someone else's workspace and one that does not exist answer identically.
    expect({ ...parse(notMine.body).error, requestId: '' }).toEqual({ ...parse(missing.body).error, requestId: '' });
    for (const bad of ['../' + s.workspaceId, 'a'.repeat(200), 'abc', 'WORKSPACE#x', s.workspaceId.toUpperCase(), s.workspaceId + ' ', '*']) {
      const r = await handle(s.inWorkspace({ headers: { [WORKSPACE_HEADER]: bad } }));
      expect(r.status, bad).toBe(422);
      expect(parse(r.body).error).toMatchObject({ code: 'validation_failed', message: 'invalid workspace id' });
      expect(r.body).not.toContain(bad.slice(0, 12));
    }
    expect(requestedWorkspace(s.req({ headers: {} }))).toBeUndefined();
    expect(requestedWorkspace(s.req({ headers: { [WORKSPACE_HEADER]: s.workspaceId } }))).toBe(s.workspaceId);
    // The header is the only place it is read from.
    expect((await handle(s.inWorkspace({ headers: { [WORKSPACE_HEADER]: s.workspaceId }, query: { workspaceId: other, workspace: other }, rawBody: JSON.stringify({ workspaceId: other }), claims: claimsOf('ana') }))).status).toBe(200);
    expect(parse((await handle(s.inWorkspace({ query: { workspaceId: other } }))).body).data.workspaceId).toBe(s.workspaceId);
  });

  it('checks the permission a route names before its handler runs', async () => {
    const s = await setup();
    let ran = 0;
    const count: RouteHandler = async () => (ran++, { data: null });
    const handle = s.router({ 'PUT /api/v1/rules': count, 'GET /api/v1/audit': count, 'GET /api/v1/workspace': count });
    const refused = await handle(s.inWorkspace({ method: 'PUT', path: '/api/v1/rules', claims: claimsOf('olive') }));
    expect(refused.status).toBe(403);
    expect(parse(refused.body).error).toMatchObject({ code: 'forbidden', message: 'missing permission rules.write', retryable: false });
    expect((await handle(s.inWorkspace({ path: '/api/v1/audit', claims: claimsOf('olive') }))).status).toBe(403);
    expect(ran).toBe(0);
    expect((await handle(s.inWorkspace({ claims: claimsOf('olive') }))).status).toBe(200);
    expect((await handle(s.inWorkspace({ method: 'PUT', path: '/api/v1/rules' }))).status).toBe(200);
    expect(ran).toBe(2);
  });

  it('singleWorkspace: one fixed workspace, with roles decided by the host', async () => {
    const ctx = createLocalContext({ clock: testClock() });
    const tenancy = singleWorkspace(ctx, (claims) => (claims.sub === 'ana' ? { roles: ['cto'], email: 'ana@example.org' } : undefined));
    const mine = await tenancy.resolve(ctx, claimsOf('ana'), undefined);
    expect(mine).toMatchObject({ roles: ['cto'], email: 'ana@example.org', ctx: { workspace: { workspaceId: 'local', name: 'Local workspace' } } });
    expect(mine!.ctx.store).toBe(ctx.store);
    expect(await tenancy.resolve(ctx, claimsOf('stranger'), undefined)).toBeUndefined();
    // Whatever is requested, there is only this one.
    expect((await tenancy.resolve(ctx, claimsOf('ana'), 'a'.repeat(24)))!.ctx.workspace.workspaceId).toBe('local');
    const named = singleWorkspace(ctx, () => ({ roles: [] }), { workspaceId: 'demo', name: 'Demonstration' });
    expect((await named.resolve(ctx, claimsOf('x'), undefined))!.ctx.workspace).toEqual({ workspaceId: 'demo', name: 'Demonstration' });
    const handle = createRouter(ctx, { handlers: { 'GET /api/v1/rules': async (rc) => ({ data: rc.human!.roles }) }, tenancy });
    const req = (userId: string): HttpRequest => ({ method: 'GET', path: '/api/v1/rules', query: {}, headers: {}, claims: claimsOf(userId) });
    expect(parse((await handle(req('ana'))).body)).toEqual({ data: ['cto'] });
    expect((await handle(req('stranger'))).status).toBe(400);
  });
});

describe('answers', () => {
  it('wraps data with a request id, optional meta and safe headers', async () => {
    const s = await setup();
    const handle = s.router({
      'GET /api/v1/me': async () => ({ meta: { note: 'x' } }),
      'GET /api/v1/workspace': async () => ({ status: 202, data: { ok: true } }),
    });
    const r = await handle(s.req({ requestId: 'req-123' }));
    expect(r.status).toBe(200);
    expect(r.headers).toEqual({ 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'x-request-id': 'req-123' });
    expect(parse(r.body)).toEqual({ data: null, meta: { note: 'x' } });
    const second = await handle(s.inWorkspace());
    expect(second.status).toBe(202);
    expect(parse(second.body)).toEqual({ data: { ok: true } });
    expect(second.headers['x-request-id']).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
  });

  it('serves downloads as they are, with a file name made safe', async () => {
    const s = await setup();
    const handle = s.router({
      'GET /api/v1/me': async () => ({ raw: { body: 'a,b\r\n', contentType: 'text/csv; charset=utf-8' } }),
      'GET /api/v1/workspace': async () => ({ status: 201, raw: { body: '# x', contentType: 'text/markdown', filename: 'my file/../"x"\r\nSet-Cookie: a=b.md' } }),
    });
    const plain = await handle(s.req());
    expect(plain).toMatchObject({ status: 200, body: 'a,b\r\n' });
    expect(plain.headers).toMatchObject({ 'content-type': 'text/csv; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
    expect(plain.headers['content-disposition']).toBeUndefined();
    const named = await handle(s.inWorkspace());
    expect(named.status).toBe(201);
    expect(named.headers['content-disposition']).toBe('attachment; filename="my_file_..__x___Set-Cookie__a_b.md"');
  });

  it('an error says its code, a message, the request id and whether trying again can help', async () => {
    const s = await setup();
    const handle = s.router({
      'GET /api/v1/me': async () => {
        throw new AcpError('conflict', 'nope', { details: { a: 1 } });
      },
      'GET /api/v1/workspace': async () => {
        throw new StoreUnavailableError(new Error('timeout talking to 10.0.0.7'));
      },
    });
    const conflict = await handle(s.req({ requestId: 'req-9' }));
    expect(conflict.status).toBe(409);
    expect(parse(conflict.body)).toEqual({ error: { code: 'conflict', message: 'nope', requestId: 'req-9', retryable: false, details: { a: 1 } } });
    expect(conflict.headers).toEqual({ 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' });
    const store = await handle(s.inWorkspace({ requestId: 'req-10' }));
    expect(store.status).toBe(503);
    expect(parse(store.body)).toEqual({ error: { code: 'dependency_unavailable', message: 'authoritative storage unavailable; failing closed', requestId: 'req-10', retryable: true } });
    expect(store.body).not.toContain('10.0.0.7');
    expect(s.logged).toEqual([]);
  });

  it('the store being unreachable is a 503 on every kind of route, never a partial answer', async () => {
    const s = await setup();
    const handle = s.router();
    s.w.root.store.unavailable = true;
    for (const r of [await handle(s.req()), await handle(s.inWorkspace()), await handle(s.inWorkspace({ path: '/api/v1/use-cases' })), await handle(s.inWorkspace({ path: '/api/v1/dashboards/ceo' }))]) {
      expect(r.status).toBe(503);
      expect(parse(r.body).error).toMatchObject({ code: 'dependency_unavailable', retryable: true });
    }
  });

  it('anything unexpected is a 500 that says nothing, and the log has only the kind of error and where', async () => {
    const s = await setup();
    const handle = s.router({
      'GET /api/v1/me': async () => {
        throw new TypeError('secret detail from request: p@ssw0rd in /home/someone/file.ts');
      },
      'GET /api/v1/workspace': async () => {
        throw 'a string';
      },
    });
    const crash = await handle(s.req({ requestId: 'req-err' }));
    expect(crash.status).toBe(500);
    expect(parse(crash.body)).toEqual({ error: { code: 'internal_error', message: 'internal error', requestId: 'req-err', retryable: false } });
    expect(s.logged).toHaveLength(1);
    expect(s.logged[0]!.msg).toBe('unhandled error');
    expect(s.logged[0]!.fields).toMatchObject({ requestId: 'req-err', error: 'TypeError' });
    expect(Object.keys(s.logged[0]!.fields!).sort()).toEqual(['error', 'requestId', 'where']);
    expect(JSON.stringify(s.logged[0]!.fields)).not.toMatch(/secret detail|p@ssw0rd|\/home\//);
    const str = await handle(s.inWorkspace());
    expect(str.status).toBe(500);
    expect(s.logged[1]!.fields).toMatchObject({ error: 'unknown', where: '' });
  });

  it('asClientError and errorResponse', () => {
    const known = new AcpError('rule_blocked', 'stopped', { details: { ruleId: 'approval_before_live' } });
    expect(asClientError(known)).toBe(known);
    expect(asClientError(new StoreUnavailableError())).toMatchObject({ code: 'dependency_unavailable', status: 503, retryable: true });
    expect(asClientError(new Error('x'))).toBeUndefined();
    expect(asClientError('x')).toBeUndefined();
    const r = errorResponse(known, 'req-1');
    expect(r.status).toBe(409);
    expect(JSON.parse(r.body)).toEqual({ error: { code: 'rule_blocked', message: 'stopped', requestId: 'req-1', retryable: false, details: { ruleId: 'approval_before_live' } } });
    expect(JSON.parse(errorResponse(new AcpError('forbidden', 'no'), 'req-2').body).error).not.toHaveProperty('details');
    // Status and retryability follow the code unless stated.
    expect(new AcpError('rate_limited', 'slow down')).toMatchObject({ status: 429, retryable: true, name: 'AcpError' });
    expect(new AcpError('config_unavailable', 'x')).toMatchObject({ status: 503, retryable: true });
    expect(new AcpError('self_approval_forbidden', 'x')).toMatchObject({ status: 403, retryable: false });
    expect(new AcpError('workspace_required', 'x')).toMatchObject({ status: 400 });
    expect(new AcpError('not_found', 'x', { status: 405, retryable: true })).toMatchObject({ status: 405, retryable: true });
  });

  it('page parameters: a limit from 1 to 200 and a cursor of safe characters', () => {
    expect(pageParams({})).toEqual({ limit: 50, cursor: undefined });
    expect(pageParams({ limit: '200', cursor: 'abc_-1' })).toEqual({ limit: 200, cursor: 'abc_-1' });
    expect(pageParams({ limit: '1' }).limit).toBe(1);
    expect(pageParams({ cursor: 'a/b' }).cursor).toBeUndefined();
    expect(pageParams({ cursor: 'x'.repeat(2001) }).cursor).toBeUndefined();
    for (const limit of ['0', '201', '-1', '1.5', 'ten', '1e9', 'Infinity']) expect(() => pageParams({ limit }), limit).toThrow(/^limit must be 1-200$/);
  });
});

describe('the audit trail over the API', () => {
  async function trail() {
    const s = await setup();
    const ana = s.w.as('ana', s.workspaceId);
    const post = async (name: string) => {
      const r = await ana.post('/api/v1/use-cases', { card: { name, type: 'assistant', provider: 'Example Provider', businessUnitId: 'whole-organisation', risk: 'low', purpose: 'Probe.', dataCategories: ['internal'] }, alreadyInUse: true });
      expect(r.status, r.text).toBe(201);
    };
    await post('Alpha');
    s.w.clock.advance(86_400_000);
    await post('Bravo');
    s.w.clock.advance(1000);
    expect((await ana.post('/api/v1/use-cases/bravo/pause', { reason: '=cmd|calc' })).status).toBe(200);
    return { s, ana };
  }

  it('lists events newest first, filtered by day, use case and action', async () => {
    const { ana } = await trail();
    const all = await ana.get('/api/v1/audit');
    expect(all.status).toBe(200);
    expect(all.body.meta).toEqual({ count: all.body.data.length });
    const at = all.body.data.map((e: { at: string }) => e.at);
    expect(at).toEqual([...at].sort().reverse());
    expect(all.body.data[0]).toMatchObject({ action: 'useCase.pause', actor: { type: 'human', id: 'ana' }, target: { type: 'use_case', id: 'bravo' }, outcome: 'success', useCaseId: 'bravo' });
    for (const e of all.body.data) for (const key of ['pk', 'sk', 'gsi1pk', 'gsi1sk', 'wspk', 'wssk']) expect(e).not.toHaveProperty(key);
    const actions = (r: { body: { data: Array<{ action: string; useCaseId?: string }> } }) => r.body.data.map((e) => `${e.action}:${e.useCaseId ?? ''}`);
    expect(actions(await ana.get('/api/v1/audit?useCaseId=bravo'))).toEqual(['useCase.pause:bravo', 'useCase.register:bravo']);
    expect(actions(await ana.get('/api/v1/audit?action=useCase.register'))).toEqual(['useCase.register:bravo', 'useCase.register:alpha']);
    expect(actions(await ana.get('/api/v1/audit?action=useCase.register&from=2026-12-03&to=2026-12-03'))).toEqual(['useCase.register:bravo']);
    expect(actions(await ana.get('/api/v1/audit?useCaseId=alpha&from=2026-12-03'))).toEqual([]);
    expect(actions(await ana.get('/api/v1/audit?from=2026-11-01&to=2026-11-30'))).toEqual([]);
    expect(actions(await ana.get('/api/v1/audit?useCaseId=ghost'))).toEqual([]);
  });

  it('pages with a cursor, and each event appears once', async () => {
    const { ana } = await trail();
    const everything = (await ana.get('/api/v1/audit?limit=200')).body.data.map((e: { eventId: string }) => e.eventId);
    expect(everything.length).toBeGreaterThan(4);
    const seen: string[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 20; page++) {
      const r = await ana.get(`/api/v1/audit?limit=2${cursor ? `&cursor=${cursor}` : ''}`);
      expect(r.status).toBe(200);
      seen.push(...r.body.data.map((e: { eventId: string }) => e.eventId));
      cursor = r.body.meta.nextCursor as string | undefined;
      if (!cursor) break;
      expect(r.body.data).toHaveLength(2);
    }
    expect(seen).toEqual(everything);
  });

  it('refuses malformed dates, limits and cursors with a 422', async () => {
    const { ana, s } = await trail();
    for (const q of ['from=yesterday', 'to=2026-12', 'from=2026-12-01T00:00:00Z', 'limit=0', 'limit=500', 'limit=abc']) {
      const r = await ana.get(`/api/v1/audit?${q}`);
      expect(r.status, q).toBe(422);
      expect(r.body.error.code).toBe('validation_failed');
    }
    for (const cursor of ['abc', Buffer.from('{"day":1}').toString('base64url'), Buffer.from('{"day":"x","sk":"y"}').toString('base64url'), Buffer.from('[]').toString('base64url'), Buffer.from('null').toString('base64url')]) {
      const r = await ana.get(`/api/v1/audit?cursor=${cursor}`);
      expect(r.status, cursor).toBe(422);
      expect(r.body.error.code).toBe('validation_failed');
    }
    expect((await ana.get('/api/v1/audit-export?cursor=abc')).status).toBe(422);
    expect(s.logged).toEqual([]);
  });

  it('exports the same events as CSV, with text that looks like a formula made safe', async () => {
    const { ana } = await trail();
    const r = await ana.get('/api/v1/audit-export');
    expect(r.status).toBe(200);
    expect(r.body).toBeUndefined();
    const lines = r.text.trimEnd().split('\r\n');
    expect(lines[0]).toBe('eventId,at,actorType,actorId,action,targetType,targetId,outcome,reason,useCaseId,beforeHash,afterHash');
    const listed = (await ana.get('/api/v1/audit?limit=200')).body.data;
    expect(lines).toHaveLength(1 + listed.length);
    expect(lines[1]).toBe(`${listed[0].eventId},${listed[0].at},human,ana,useCase.pause,use_case,bravo,success,'=cmd|calc,bravo,,`);
    const onlyBravo = (await ana.get('/api/v1/audit-export?useCaseId=bravo&action=useCase.register')).text.trimEnd().split('\r\n');
    expect(onlyBravo).toHaveLength(2);
    expect(onlyBravo[1]).toContain(',useCase.register,use_case,bravo,success,');
  });

  it('is for people who may read it', async () => {
    const { s } = await trail();
    const olive = s.w.as('olive', s.workspaceId);
    for (const path of ['/api/v1/audit', '/api/v1/audit-export']) {
      const r = await olive.get(path);
      expect(r.status).toBe(403);
      expect(r.body.error.message).toBe('missing permission audit.read');
    }
  });
});

describe('in-memory adapters', () => {
  it('blobs cannot be overwritten with different content', async () => {
    const blobs = new InMemoryBlobStore();
    await blobs.putImmutable('k', 'v1');
    await blobs.putImmutable('k', 'v1');
    await expect(blobs.putImmutable('k', 'v2')).rejects.toThrow('refusing to overwrite immutable object k');
    expect(await blobs.get('k')).toBe('v1');
    expect(await blobs.get('missing')).toBeUndefined();
  });

  it('blobs are deleted by prefix, never with an empty one', async () => {
    const blobs = new InMemoryBlobStore();
    for (const k of ['a/1', 'a/2', 'ab/1', 'b/1']) await blobs.putImmutable(k, 'v');
    expect(await blobs.deletePrefix('a/')).toBe(2);
    expect([...blobs.objects.keys()]).toEqual(['ab/1', 'b/1']);
    expect(await blobs.deletePrefix('zzz/')).toBe(0);
    await expect(blobs.deletePrefix('')).rejects.toThrow('refusing to delete with an empty prefix');
    expect(blobs.objects.size).toBe(2);
  });

  it('the stand-in directory says it is simulated and hands out copies', async () => {
    const dir = new InMemoryDirectory();
    expect(dir.simulated).toBe(true);
    dir.add('u1', 'u1@example.org');
    dir.add('u2', 'u2@example.org', false);
    expect(await dir.getUser('u1')).toEqual({ userId: 'u1', email: 'u1@example.org', emailVerified: true, enabled: true });
    expect(await dir.getUser('u2')).toMatchObject({ emailVerified: false });
    expect(await dir.getUser('ghost')).toBeUndefined();
    const copy = (await dir.getUser('u1'))!;
    copy.emailVerified = false;
    copy.email = 'changed@example.org';
    expect(await dir.getUser('u1')).toMatchObject({ email: 'u1@example.org', emailVerified: true });
  });

  it('a local context says it is local', () => {
    const ctx = createLocalContext();
    expect(ctx.installation).toMatchObject({ local: true, version: '0.1.0-local' });
    expect(createLocalContext({ installation: { installationName: 'demo' } }).installation).toMatchObject({ installationName: 'demo', local: true });
  });
});
