// SPDX-License-Identifier: Apache-2.0
// Lambda entry points of the API package (HTTP, the AWS administrator's actions, housekeeping), run against the in-memory
// context. createAwsContext is replaced; no AWS calls are made and nothing here is AWS evidence.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { WORKSPACE_HEADER } from '@acp/contracts';
import { createLocalContext, workspaceService, type LocalContext } from '@acp/core';

const local = vi.hoisted(() => ({ ctx: undefined as unknown }));
vi.mock('../../../packages/aws-adapters/src/context', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../packages/aws-adapters/src/context')>()),
  createAwsContext: vi.fn(() => local.ctx),
}));

import { createAwsContext } from '../../../packages/aws-adapters/src/context';
import { handler as httpHandler } from '../src/index';
import { handler as opsHandler } from '../src/ops';
import { handler as housekeepingHandler } from '../src/housekeeping';

const ARN = 'arn:aws:lambda:eu-west-1:123456789012:function:acp-acp-api';
const START = new Date('2026-12-02T10:00:00.000Z').getTime();
let now = START;
// One context for the file: the HTTP handler builds its context on the first request and keeps it, as in Lambda.
const root: LocalContext = createLocalContext({ clock: { now: () => new Date(now) } });
local.ctx = root;

const claims = (userId: string) => ({ sub: userId, username: userId, token_use: 'access' });
const call = (userId: string | undefined, method: string, path: string, opts: { body?: unknown; workspaceId?: string } = {}) =>
  httpHandler(
    {
      rawPath: path,
      headers: opts.workspaceId ? { [WORKSPACE_HEADER]: opts.workspaceId } : {},
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
      requestContext: { requestId: 'r-1', http: { method, path }, authorizer: userId ? { jwt: { claims: claims(userId) } } : undefined },
    },
    { invokedFunctionArn: ARN },
  );
const founder = async (userId: string, name: string) => {
  root.directory.add(userId, `${userId}@example.org`);
  return (await workspaceService.createWorkspace(root, { name, currency: 'AUD' }, { userId, claims: claims(userId) })).workspace;
};

beforeEach(() => {
  vi.mocked(createAwsContext).mockClear();
});

describe('API HTTP entry point', () => {
  it('serves account and workspace routes from one function, asking only for the sign-in directory', async () => {
    root.directory.add('amira', 'amira@example.org');
    const created = await call('amira', 'POST', '/api/v1/workspaces', { body: { name: 'Riverside Health', currency: 'AUD' } });
    expect(created.statusCode).toBe(201);
    const me = JSON.parse((await call('amira', 'GET', '/api/v1/me')).body!) as { data: { workspaces: Array<{ workspaceId: string }> } };
    expect(me.data.workspaces).toHaveLength(1);
    const workspaceId = me.data.workspaces[0]!.workspaceId;
    // Register and reporting routes are served by the same function.
    expect((await call('amira', 'GET', '/api/v1/use-cases', { workspaceId })).statusCode).toBe(200);
    expect((await call('amira', 'GET', '/api/v1/dashboards/ceo', { workspaceId })).statusCode).toBe(200);
    expect((await call('amira', 'GET', '/api/v1/audit', { workspaceId })).statusCode).toBe(200);
    expect(createAwsContext).toHaveBeenCalledTimes(1);
    // It asks for the connection to AWS agents too; whether there is one is the installation's choice.
    expect(createAwsContext).toHaveBeenCalledWith(process.env, { directory: true, agents: true }, ARN);
  });

  it('refuses a request without verified claims, and a workspace the caller is not a member of', async () => {
    const ws = await founder('chen', 'Orchard Motors');
    expect((await call('chen', 'GET', '/api/v1/use-cases', { workspaceId: ws.workspaceId })).statusCode).toBe(200);
    expect((await call(undefined, 'GET', '/api/v1/me')).statusCode).toBe(401);
    root.directory.add('stranger', 'stranger@example.org');
    expect((await call('stranger', 'GET', '/api/v1/use-cases', { workspaceId: ws.workspaceId })).statusCode).toBe(404);
    expect((await call('stranger', 'GET', '/api/v1/use-cases')).statusCode).toBe(400);
  });

  it('answers a context failure with the stable error shape', async () => {
    vi.mocked(createAwsContext).mockImplementationOnce(() => {
      throw new Error('missing environment variable ACP_TABLE_PREFIX');
    });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const mod = await import('../../../packages/aws-adapters/src/lambda-http');
    const fresh = mod.createHttpHandler((env, arn) => createAwsContext(env, { directory: true }, arn));
    const res = await fresh({ rawPath: '/api/v1/me', requestContext: { requestId: 'r-2', http: { method: 'GET', path: '/api/v1/me' } } });
    expect(res.statusCode).toBe(500);
    expect(JSON.parse(res.body!)).toMatchObject({ error: { code: 'internal_error', requestId: 'r-2' } });
    expect(res.body).not.toContain('ACP_TABLE_PREFIX');
  });
});

describe('ops entry point', () => {
  it('builds a context with the sign-in directory (it gives administrators their accounts) and rejects unknown actions', async () => {
    const r = await opsHandler({ action: 'status' }, { invokedFunctionArn: ARN });
    expect(r).toMatchObject({ installation: 'acp', organisation: null });
    expect(createAwsContext).toHaveBeenCalledWith(process.env, { directory: true }, ARN);
    await expect(opsHandler({ action: 'seed' } as never)).rejects.toThrow(/unknown ops action/);
    await expect(opsHandler({ action: 'list-workspaces' } as never)).rejects.toThrow(/unknown ops action/);
    await expect(opsHandler(undefined as never)).rejects.toThrow(/unknown ops action/);
  });
});

describe('housekeeping entry point', () => {
  it('erases deleted workspaces after the grace period and logs what it did', async () => {
    const keep = await founder('eli', 'Valley Freight');
    const gone = await founder('bao', 'Hilltop Bakery');
    await workspaceService.requestDeletion(root, gone.workspaceId, 'Hilltop Bakery', 'bao');
    const info = vi.spyOn(root.log, 'info');

    // Inside the grace period nothing is removed.
    expect(await housekeepingHandler(undefined, { invokedFunctionArn: ARN })).toMatchObject({ workspaces: 0, pending: 1 });
    now += 60 * 60_000;
    const result = await housekeepingHandler(undefined, { invokedFunctionArn: ARN });
    expect(result).toMatchObject({ workspaces: 1, pending: 0 });
    expect(result.items).toBeGreaterThan(0);
    expect(result.objects).toBeGreaterThan(0);
    expect(info).toHaveBeenCalledWith('housekeeping', expect.objectContaining({ workspaces: 1 }));
    expect(createAwsContext).toHaveBeenCalledWith(process.env, {}, ARN);

    // The other workspace is untouched, and a second run finds nothing to do.
    expect((await workspaceService.getWorkspace(root, keep.workspaceId))?.status).toBe('active');
    expect((await call('eli', 'GET', '/api/v1/use-cases', { workspaceId: keep.workspaceId })).statusCode).toBe(200);
    expect(await housekeepingHandler(undefined)).toMatchObject({ workspaces: 0, items: 0, objects: 0, pending: 0 });
    const dump = JSON.stringify(root.store.dump());
    expect(dump).not.toContain('Hilltop Bakery');
    expect([...root.blobs.objects.keys()].some((k) => k.includes(gone.workspaceId))).toBe(false);
  });
});
