// SPDX-License-Identifier: Apache-2.0
// HTTP Lambda adapter: request mapping edge cases and handler failure behaviour (local context only).
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createLocalContext, type AppContext } from '@acp/core';
import { claimsFromAuthorizer, createHttpHandler, toHttpRequest, toLambdaResult } from '../src/index';

const base = { rawPath: '/api/v1/me', requestContext: { requestId: 'r1', stage: '$default', http: { method: 'get', path: '/api/v1/me' } } };

afterEach(() => vi.restoreAllMocks());

describe('toHttpRequest', () => {
  it('falls back to the http path, upper-cases the method and keeps null bodies undefined', () => {
    const r = toHttpRequest({ ...base, rawPath: undefined, body: null, headers: { 'Content-Type': 'application/json', 'X-Empty': undefined }, queryStringParameters: { a: '1' } });
    expect(r).toEqual({ method: 'GET', path: '/api/v1/me', query: { a: '1' }, headers: { 'content-type': 'application/json', 'x-empty': undefined }, rawBody: undefined, requestId: 'r1' });
    expect(toHttpRequest({ ...base, body: 'plain' }).rawBody).toBe('plain');
  });

  it('only strips a named stage when the path starts with it', () => {
    const ctx = { ...base.requestContext, stage: 'prod' };
    expect(toHttpRequest({ ...base, rawPath: '/prod/api/v1/me', requestContext: ctx }).path).toBe('/api/v1/me');
    expect(toHttpRequest({ ...base, rawPath: '/production/api/v1/me', requestContext: ctx }).path).toBe('/production/api/v1/me');
    expect(toHttpRequest({ ...base, rawPath: '/$default/api', requestContext: { ...ctx, stage: '$default' } }).path).toBe('/$default/api');
  });

  it('leaves the request unauthenticated when the authorizer carries no JWT claims', () => {
    expect(toHttpRequest({ ...base, requestContext: { ...base.requestContext, authorizer: {} } }).claims).toBeUndefined();
    expect(toHttpRequest({ ...base, requestContext: { ...base.requestContext, authorizer: { jwt: {} } } }).claims).toBeUndefined();
    expect(toHttpRequest({ ...base, requestContext: { ...base.requestContext, authorizer: { jwt: { claims: { username: 'no-subject' } } } } }).claims).toBeUndefined();
  });
});

describe('claims', () => {
  it('requires a string subject and falls back to cognito:username', () => {
    expect(claimsFromAuthorizer(undefined)).toBeUndefined();
    expect(claimsFromAuthorizer({ sub: 42 })).toBeUndefined();
    expect(claimsFromAuthorizer({ sub: 's', 'cognito:username': 'cu', email: 'e@x.org', client_id: 'c', iss: 'https://i', exp: 'soon' })).toEqual({
      sub: 's',
      username: 'cu',
      email: 'e@x.org',
      token_use: undefined,
      client_id: 'c',
      iss: 'https://i',
      exp: undefined,
    });
    expect(claimsFromAuthorizer({ sub: 's', exp: 1900000000 })!.exp).toBe(1900000000);
  });

  it('toLambdaResult copies status, headers and body', () => {
    expect(toLambdaResult({ status: 204, headers: { a: 'b' }, body: '' })).toEqual({ statusCode: 204, headers: { a: 'b' }, body: '' });
  });
});

describe('createHttpHandler', () => {
  it('returns a generic 500 when the context cannot be built, logging only the error class, and retries the build', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const ctx: AppContext = createLocalContext();
    const build = vi.fn<(env: Record<string, string | undefined>, arn?: string) => AppContext>()
      .mockImplementationOnce(() => {
        throw new RangeError('missing environment variable ACP_CONFIG_BUCKET (secret detail)');
      })
      .mockReturnValue(ctx);
    const env = { ACP_JWT_ISSUER: 'https://issuer' };
    const handler = createHttpHandler(build, env);
    const res = await handler(base, { invokedFunctionArn: 'arn:aws:lambda:us-east-1:111111111111:function:f' });
    expect(res.statusCode).toBe(500);
    expect(JSON.parse(res.body!)).toEqual({ error: expect.objectContaining({ code: 'internal_error', message: 'internal error', requestId: 'r1' }) });
    expect(build).toHaveBeenCalledWith(env, 'arn:aws:lambda:us-east-1:111111111111:function:f');
    expect(consoleError).toHaveBeenCalledTimes(1);
    const logged = JSON.parse(String(consoleError.mock.calls[0]![0]));
    expect(logged).toEqual({ level: 'error', msg: 'handler failure', requestId: 'r1', error: 'RangeError' });

    // The next invocation builds again and then serves normally (401 without an authorizer context).
    expect((await handler(base)).statusCode).toBe(401);
    expect(build).toHaveBeenCalledTimes(2);
    await handler(base);
    expect(build).toHaveBeenCalledTimes(2);
  });

  it('logs "unknown" for non-Error failures', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const handler = createHttpHandler(() => {
      throw 'boom';
    }, {});
    expect((await handler(base)).statusCode).toBe(500);
    expect(JSON.parse(String(consoleError.mock.calls[0]![0])).error).toBe('unknown');
  });

  it('answers 500 with an unknown request id for malformed events', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const handler = createHttpHandler(() => createLocalContext(), {});
    const res = await handler({} as never);
    expect(res.statusCode).toBe(500);
    expect(JSON.parse(res.body!).error.requestId).toBe('unknown');
  });

  it('enforces the configured client ids and issuer', async () => {
    const ctx = createLocalContext();
    const handler = createHttpHandler(() => ctx, { ACP_USER_POOL_CLIENT_ID: 'web', ACP_AUTOMATION_CLIENT_ID: 'auto', ACP_JWT_ISSUER: 'https://issuer' });
    const call = (claims: Record<string, unknown>) => handler({ ...base, requestContext: { ...base.requestContext, authorizer: { jwt: { claims: { sub: 'admin', token_use: 'access', iss: 'https://issuer', ...claims } } } } });
    expect((await call({ client_id: 'auto' })).statusCode).not.toBe(401);
    expect((await call({ client_id: 'web' })).statusCode).not.toBe(401);
    expect((await call({ client_id: 'other' })).statusCode).toBe(401);
    expect((await call({ client_id: 'web', iss: 'https://evil' })).statusCode).toBe(401);
  });

  it('resolves the workspace from membership records: a group claim or a header grants nothing', async () => {
    const ctx = createLocalContext();
    ctx.directory.add('ana', 'ana@example.org');
    ctx.directory.add('mallory', 'mallory@example.org');
    const handler = createHttpHandler(() => ctx, {});
    const call = (userId: string, method: string, path: string, opts: { workspace?: string; body?: unknown; claims?: Record<string, unknown> } = {}) =>
      handler({
        rawPath: path,
        headers: opts.workspace ? { 'X-ACP-Workspace': opts.workspace } : {},
        body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
        requestContext: { requestId: 'r1', stage: '$default', http: { method, path }, authorizer: { jwt: { claims: { sub: userId, username: userId, token_use: 'access', ...opts.claims } } } },
      });
    const created = await call('ana', 'POST', '/api/v1/workspaces', { body: { name: 'Wattlebrook', currency: 'AUD' } });
    expect(created.statusCode).toBe(201);
    const workspaceId = JSON.parse(created.body!).data.workspaceId as string;
    expect((await call('ana', 'GET', '/api/v1/members', { workspace: workspaceId })).statusCode).toBe(200);
    expect((await call('ana', 'GET', '/api/v1/members')).statusCode).toBe(200); // her only workspace
    const forged = { 'cognito:groups': '[acp-administrators]', groups: ['acp-administrators'], roles: ['administrator'], 'custom:workspace': workspaceId };
    expect((await call('mallory', 'GET', '/api/v1/members', { workspace: workspaceId, claims: forged })).statusCode).toBe(404);
    expect((await call('mallory', 'GET', '/api/v1/members', { claims: forged })).statusCode).toBe(400);
    expect((await call('mallory', 'DELETE', '/api/v1/workspace', { workspace: workspaceId, claims: forged, body: { confirmName: 'Wattlebrook' } })).statusCode).toBe(404);
    expect((await call('ana', 'GET', '/api/v1/members', { workspace: 'not-an-id' })).statusCode).toBe(422);
  });
});
