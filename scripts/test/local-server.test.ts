// SPDX-License-Identifier: Apache-2.0
// The local development server (scripts/local): several organisations with test people who sign in by header,
// the ready-made made-up organisation, and the interactive demo behind a path prefix. Everything is in memory.
import { afterAll, describe, expect, it } from 'vitest';
import { createServer, type AddressInfo } from 'node:net';
import { DEMO_COOKIE, DEMO_CSRF_HEADER, WORKSPACE_HEADER } from '@acp/contracts';
import { startInteractiveDemo, startLocalServer } from '../local/dev-server';
import { createHarness, LOCAL_PEOPLE } from '../local/harness';
import { createWorkspace, expectStatus, joinWorkspace, registerLiveUseCase, wattlebrookContent, seedWattlebrook } from '../local/scenario';

const closers: Array<() => Promise<void>> = [];
afterAll(async () => {
  for (const close of closers) await close();
});

async function freePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((r) => probe.listen(0, '127.0.0.1', r));
  const { port } = probe.address() as AddressInfo;
  await new Promise<void>((r) => probe.close(() => r()));
  return port;
}

interface Reply {
  status: number;
  headers: Headers;
  json: any;
}
function client(base: string) {
  return async (path: string, opts: { as?: string; workspace?: string; method?: string; body?: unknown; headers?: Record<string, string> } = {}): Promise<Reply> => {
    const headers: Record<string, string> = { ...opts.headers };
    if (opts.as) headers['x-acp-dev-user'] = opts.as;
    if (opts.workspace) headers[WORKSPACE_HEADER] = opts.workspace;
    if (opts.body !== undefined) headers['content-type'] = 'application/json';
    const res = await fetch(`${base}${path}`, { method: opts.method ?? (opts.body === undefined ? 'GET' : 'POST'), headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body), redirect: 'manual' });
    const text = await res.text();
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      json = text;
    }
    return { status: res.status, headers: res.headers, json };
  };
}

describe('local harness', () => {
  it('starts with test people and no workspaces; a workspace is created, joined and used through the API', async () => {
    const h = createHarness();
    expect(h.people.map((p) => p.userId)).toEqual(LOCAL_PEOPLE.map((p) => p.userId));
    expect(h.people.every((p) => /@example\.org$/.test(p.email))).toBe(true);
    expect(h.claimsFor('nobody')).toBeUndefined();
    expect((await h.as('alex').get('/api/v1/me')).body.data.workspaces).toEqual([]);

    const workspaceId = await createWorkspace(h, 'alex');
    await joinWorkspace(h, workspaceId, 'alex', 'sam', ['owner']);
    const useCaseId = await registerLiveUseCase(h, { workspaceId, requester: 'sam', approver: 'alex' });
    const got = expectStatus(await h.as('sam', workspaceId).get(`/api/v1/use-cases/${useCaseId}`), 200, 'read use case');
    expect(got.data.state).toBe('live');

    // Jordan is signed in but not a member: the workspace does not exist for them.
    expect((await h.as('jordan', workspaceId).get('/api/v1/use-cases')).status).toBe(404);
    // Casey has not confirmed their address.
    expect((await h.as('casey').post('/api/v1/workspaces', { name: 'Another Organisation', currency: 'USD' })).status).toBe(403);
  });

  it('adds the made-up organisation as a ready-made workspace with synthetic figures only', async () => {
    const h = createHarness();
    const { workspaceId, secondWorkspaceId } = await seedWattlebrook(h);
    const content = wattlebrookContent();
    for (const p of content.people) expect(h.claimsFor(p.userId)?.email).toBe(p.email);

    const list = expectStatus(await h.as('demo-cto', workspaceId).get('/api/v1/use-cases?limit=100'), 200, 'list use cases');
    expect(list.data.map((u: { useCaseId: string }) => u.useCaseId).sort()).toEqual(content.cards.map((c) => c.card.id).sort());
    const activity = expectStatus(await h.as('demo-cfo', workspaceId).get('/api/v1/use-cases/invoice-matching/activity'), 200, 'read activity');
    expect(activity.data.length).toBeGreaterThan(0);
    expect(new Set(activity.data.map((a: { source: string }) => a.source))).toEqual(new Set(['synthetic-demo']));

    const sam = (await h.as('sam').get('/api/v1/me')).body.data;
    expect(sam.workspaces).toEqual([]);
    expect(sam.invitations.map((i: { workspaceName: string; roles: string[] }) => [i.workspaceName, i.roles])).toEqual([['Wattlebrook Veterinary Group', ['owner']]]);
    const jordan = (await h.as('jordan').get('/api/v1/me')).body.data;
    expect(jordan.workspaces.map((w: { workspaceId: string }) => w.workspaceId).sort()).toEqual([workspaceId, secondWorkspaceId].sort());
    // The same person sees a different organisation, and holds different roles, in each workspace.
    expect((await h.as('jordan', workspaceId).get('/api/v1/me')).body.data.workspace).toMatchObject({ name: 'Wattlebrook Veterinary Group', roles: ['cfo'], currency: 'AUD' });
    expect((await h.as('jordan', secondWorkspaceId).get('/api/v1/me')).body.data.workspace).toMatchObject({ name: 'Harbour Dental Group', currency: 'NZD' });
    expect((await h.as('jordan', secondWorkspaceId).get('/api/v1/use-cases')).body.data).toEqual([]);
  });
});

describe('local server: several organisations', async () => {
  const port = await freePort();
  const started = await startLocalServer({ port, demo: false, quiet: true });
  closers.push(started.close);
  const call = client(`http://127.0.0.1:${port}`);

  it('describes itself and lists the test people', async () => {
    const info = await call('/local/info');
    expect(info.json.data).toMatchObject({ local: true, demo: false, demoWorkspaceId: null });
    expect(info.json.data.label).toMatch(/not authentication/);
    expect(info.headers.get('x-acp-local-demo')).toBe('true');
    expect((await call('/config.json')).json).toEqual({ mode: 'local', apiUrl: '' });
    const users = (await call('/local/users')).json.data;
    expect(users.map((u: { userId: string }) => u.userId)).toEqual(['alex', 'sam', 'jordan', 'casey']);
    expect(users.find((u: { userId: string }) => u.userId === 'casey').emailVerified).toBe(false);
  });

  it('takes the signed-in person from the x-acp-dev-user header and from nothing else', async () => {
    expect((await call('/api/v1/me')).status).toBe(401);
    expect((await call('/api/v1/me', { as: 'nobody' })).status).toBe(401);
    expect((await call('/api/v1/me', { headers: { authorization: 'Bearer alex', 'x-acp-user': 'alex', cookie: 'user=alex' } })).status).toBe(401);
    expect((await call('/api/v1/me', { as: 'alex' })).json.data).toMatchObject({ userId: 'alex', email: 'alex@example.org', workspaces: [] });
  });

  it('creates a workspace, invites, accepts and switches between workspaces', async () => {
    const first = (await call('/api/v1/workspaces', { as: 'alex', body: { name: 'Northside Clinic', currency: 'AUD' } })).json.data.workspaceId as string;
    const second = (await call('/api/v1/workspaces', { as: 'jordan', body: { name: 'Harbour Dental Group', currency: 'NZD' } })).json.data.workspaceId as string;

    const invited = await call('/api/v1/invitations', { as: 'alex', workspace: first, body: { email: 'sam@example.org', roles: ['owner'] } });
    expect(invited.status).toBe(201);
    const waiting = (await call('/api/v1/me', { as: 'sam' })).json.data.invitations;
    expect(waiting).toHaveLength(1);
    expect(waiting[0]).toMatchObject({ workspaceName: 'Northside Clinic', invitedBy: 'alex@example.org' });
    // An invitation is for one address: nobody else can take it.
    expect((await call(`/api/v1/invitations/${waiting[0].invitationId}/accept`, { as: 'jordan', method: 'POST' })).status).toBe(404);
    expect((await call(`/api/v1/invitations/${waiting[0].invitationId}/accept`, { as: 'sam', method: 'POST' })).status).toBe(200);

    await call('/api/v1/invitations', { as: 'jordan', workspace: second, body: { email: 'sam@example.org', roles: ['cfo'] } });
    const again = (await call('/api/v1/me', { as: 'sam' })).json.data.invitations;
    expect((await call(`/api/v1/invitations/${again[0].invitationId}/accept`, { as: 'sam', method: 'POST' })).status).toBe(200);

    // With two workspaces a request must say which one it is for.
    expect((await call('/api/v1/use-cases', { as: 'sam' })).json.error.code).toBe('workspace_required');
    expect((await call('/api/v1/me', { as: 'sam', workspace: first })).json.data.workspace).toMatchObject({ name: 'Northside Clinic', roles: ['owner'] });
    expect((await call('/api/v1/me', { as: 'sam', workspace: second })).json.data.workspace).toMatchObject({ name: 'Harbour Dental Group', roles: ['cfo'] });
    expect((await call('/api/v1/use-cases', { as: 'alex', workspace: second })).status).toBe(404);
  });

  it('lets a test person confirm their address, and adds new people, only from its own pages', async () => {
    expect((await call('/api/v1/workspaces', { as: 'casey', body: { name: 'Casey and Co', currency: 'USD' } })).status).toBe(403);
    const confirmed = await call('/local/users', { body: { userId: 'casey', email: 'casey@example.org', displayName: 'Casey Wright' } });
    expect(confirmed.status).toBe(201);
    expect(confirmed.json.data.emailVerified).toBe(true);
    expect((await call('/api/v1/workspaces', { as: 'casey', body: { name: 'Casey and Co', currency: 'USD' } })).status).toBe(201);

    expect((await call('/local/users', { body: { userId: 'robin', email: 'Robin@Example.org' } })).json.data).toMatchObject({ userId: 'robin', email: 'robin@example.org', displayName: 'robin' });
    expect((await call('/api/v1/me', { as: 'robin' })).json.data.email).toBe('robin@example.org');

    expect((await call('/local/users', { body: { userId: 'Not Valid', email: 'x@example.org' } })).status).toBe(422);
    expect((await call('/local/users', { body: { userId: 'pat', email: 'not-an-address' } })).status).toBe(422);
    expect((await call('/local/users', { body: { userId: 'pat', email: 'alex@example.org' } })).status).toBe(422);
    expect((await call('/local/users', { body: { userId: 'pat', email: 'pat@example.org' }, headers: { origin: 'http://elsewhere.example' } })).status).toBe(403);
    expect((await call('/local/users')).json.data.map((u: { userId: string }) => u.userId)).not.toContain('pat');
  });
});

describe('local server: with the made-up organisation', async () => {
  const port = await freePort();
  const started = await startLocalServer({ port, demo: true, quiet: true });
  closers.push(started.close);
  const call = client(`http://127.0.0.1:${port}`);

  it('labels itself and serves the four dashboards to the people of that organisation', async () => {
    const info = (await call('/local/info')).json.data;
    expect(info).toMatchObject({ local: true, demo: true, demoWorkspaceId: started.seeded!.workspaceId });
    expect(info.label).toMatch(/made-up organisation with synthetic figures/);
    for (const role of ['ceo', 'cfo', 'cto', 'compliance']) {
      const board = await call(`/api/v1/dashboards/${role}`, { as: `demo-${role}` });
      expect(board.status).toBe(200);
      expect(board.json.data.widgets.length).toBeGreaterThan(0);
    }
    // A role opens its own dashboard only.
    expect((await call('/api/v1/dashboards/cfo', { as: 'demo-owner' })).status).toBe(403);
  });
});

describe('local server: interactive demo under a path prefix', async () => {
  const port = await freePort();
  const started = await startInteractiveDemo({ port, demo: false, interactiveDemo: true, basePath: '/demo', quiet: true });
  closers.push(started.close);
  const origin = `http://127.0.0.1:${port}`;
  const call = client(origin);

  it('serves nothing outside the prefix and no header sign-in inside it', async () => {
    expect((await call('/api/v1/me')).status).toBe(404);
    expect((await call('/demo')).status).toBe(301);
    expect((await call('/demo/config.json')).json).toEqual({ mode: 'demo', apiUrl: '/demo' });
    expect((await call('/demo/local/info')).json).toEqual({ data: { local: false } });
    expect((await call('/demo/local/users')).status).toBe(404);
    expect((await call('/demo/api/v1/me', { as: 'demo-ceo' })).status).toBe(401);
  });

  it('gives a visitor a session, a role and a private copy of the made-up organisation', async () => {
    const session = await call('/demo/demo/v1/session', { method: 'POST', headers: { origin } });
    expect(session.status).toBe(201);
    const cookie = session.headers.getSetCookie().find((c) => c.startsWith(`${DEMO_COOKIE}=`))!;
    expect(cookie).toMatch(/Path=\/demo/);
    const signedIn = { cookie: cookie.split(';')[0]!, origin, [DEMO_CSRF_HEADER]: session.json.data.csrfToken as string };

    const me = await call('/demo/api/v1/me', { headers: signedIn });
    expect(me.json.data).toMatchObject({ userId: 'demo-ceo', service: { demo: true }, workspace: { name: 'Wattlebrook Veterinary Group', roles: ['ceo'] } });
    expect(me.headers.get('x-acp-local-demo')).toBe('interactive');
    const workspaceId = me.json.data.workspace.workspaceId as string;
    expect((await call('/demo/api/v1/dashboards/ceo', { headers: { ...signedIn, [WORKSPACE_HEADER]: workspaceId } })).status).toBe(200);
    expect((await call('/demo/api/v1/dashboards/ceo', { headers: { ...signedIn, [WORKSPACE_HEADER]: workspaceId.split('').reverse().join('') } })).status).toBe(404);

    const switched = await call('/demo/demo/v1/session/role', { method: 'PUT', body: { role: 'administrator' }, headers: signedIn });
    expect(switched.json.data.actor.displayName).toBe('Jo Petrakis');
    const refused = await call('/demo/api/v1/invitations', { body: { email: 'someone@example.org', roles: ['owner'] }, headers: signedIn });
    expect(refused.status).toBe(403);
    expect(refused.json.error.message).toMatch(/^Not available in the demo/);
  });
});
