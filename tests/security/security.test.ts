// SPDX-License-Identifier: Apache-2.0
// Security checks made at the API, through the real router and handlers with workspaces decided by membership: nothing is
// reachable without signing in, a workspace is closed to everyone who is not in it, a role cannot be had by
// asking for it, errors and logs do not repeat what was sent, and exports cannot carry spreadsheet formulas.
// In-memory storage and simulated sign-in: this does NOT certify AWS behaviour (API Gateway, Cognito, IAM).
import { describe, expect, it } from 'vitest';
import { BUILTIN_ROLES, DASHBOARD_ROLES, FOUNDER_ROLES, ROLE_DEFINITIONS, ROUTES, WORKSPACE_HEADER, routeKey, type BuiltinRole, type Permission, type RouteDef } from '@acp/contracts';
import { SimulatedAgentConnector, handlers, memoryAgentState, redactFields, type AgentConnector, type HttpResponse, type VerifiedClaims } from '@acp/core';
import { createHarness, LOCAL_PEOPLE, type Api, type ApiResult, type Harness, type LocalPerson } from '../../scripts/local/harness';
import { createWorkspace, joinWorkspace, registerLiveUseCase, sampleCard } from '../../scripts/local/scenario';

const NAME = 'Northside Clinic';
const person = (userId: string, displayName: string): LocalPerson => ({ userId, displayName, email: `${userId}@example.org`, emailVerified: true });
/** One person for each role, someone who belongs to no workspace (vic), and two people from another workspace. */
const EXTRA_PEOPLE = [person('pat', 'Pat Okafor'), person('kim', 'Kim Sato'), person('lee', 'Lee Brandt'), person('robin', 'Robin Hale'), person('olive', 'Olive Tran'), person('vic', 'Vic Stone'), person('mo', 'Mo Hart'), person('ness', 'Ness Park')];
/** Who holds each role, and only that role, in the workspace under test. Olive is an owner who owns nothing. */
const HOLDER: Record<BuiltinRole, string> = { ceo: 'pat', cfo: 'jordan', cto: 'kim', compliance: 'lee', owner: 'olive', administrator: 'robin' };
const held = (roles: readonly BuiltinRole[]): Set<Permission> => new Set(roles.flatMap((r) => [...ROLE_DEFINITIONS[r].permissions, ...(ROLE_DEFINITIONS[r].ownedPermissions ?? [])]));

const data = <T = any>(r: ApiResult, status = 200): T => {
  expect(r.status, r.text).toBe(status);
  return r.body.data as T;
};
const refused = (r: ApiResult, status: number, code: string): { message: string; details?: any } => {
  expect(r.status, r.text).toBe(status);
  expect(r.body.error.code).toBe(code);
  return r.body.error;
};
const errorOf = (res: HttpResponse): Record<string, unknown> => (JSON.parse(res.body) as { error: Record<string, unknown> }).error;
const claim = (attributionRef: string, extra: Record<string, unknown> = {}) => ({
  type: 'avoided_cost',
  periodStart: '2026-11-01',
  periodEnd: '2026-11-30',
  quantity: 10,
  unit: 'meetings',
  unitValueMicros: 2_000_000,
  evidence: 'Sample of ten meetings timed by the project office.',
  assumptions: 'Each set of notes saves two dollars of time.',
  attributionRef,
  ...extra,
});

interface Ids {
  /** A live use case owned by the workspace's owner. */
  useCase: string;
  /** A second use case, assessed, with an approval request waiting. */
  waiting: string;
  approval: string;
  benefit: string;
  invitation: string;
}
interface Scene {
  h: Harness;
  /** The workspace under test (founder alex, owner sam, and one person for each role). */
  ws: string;
  ids: Ids;
  /** Another organisation's workspace (founder mo, owner ness), with ids of its own. */
  other: string;
  otherIds: Ids;
  as(userId: string): Api;
  /** Everything stored, as text: equal before and after means nothing was written, the audit trail included. */
  stored(): string;
}

async function populate(h: Harness, ws: string, founder: string, owner: string, ownerName: string, invitee: string, prefix: string): Promise<Ids> {
  const card = { ownerName, ownerEmail: `${owner}@example.org` };
  const useCase = await registerLiveUseCase(h, { workspaceId: ws, requester: owner, approver: founder, card: { ...card, name: `${prefix} notes assistant` } });
  const waiting = data(await h.as(owner, ws).post('/api/v1/use-cases', { card: sampleCard({ ...card, name: `${prefix} rota helper` }) }), 201).useCaseId as string;
  data(await h.as(founder, ws).post(`/api/v1/use-cases/${waiting}/assess`));
  const approval = data(await h.as(owner, ws).post(`/api/v1/use-cases/${waiting}/approvals`, {}), 201).approvalId as string;
  const benefit = data(await h.as(owner, ws).post(`/api/v1/use-cases/${useCase}/benefits`, claim(`${prefix}-first`)), 201).benefitId as string;
  const invitation = data(await h.as(founder, ws).post('/api/v1/invitations', { email: `${invitee}@example.org`, roles: ['owner'] }), 201).invitationId as string;
  return { useCase, waiting, approval, benefit, invitation };
}

async function scene(opts: { agents?: AgentConnector } = {}): Promise<Scene> {
  let now = Date.parse('2026-12-02T09:00:00.000Z');
  // Every reading of the clock is a second later, so events have an order.
  const h = createHarness({ clock: { now: () => new Date((now += 1000)) }, people: [...LOCAL_PEOPLE, ...EXTRA_PEOPLE], agents: opts.agents });
  const ws = await createWorkspace(h, 'alex', NAME);
  await joinWorkspace(h, ws, 'alex', 'sam', ['owner']);
  for (const role of BUILTIN_ROLES) await joinWorkspace(h, ws, 'alex', HOLDER[role], [role]);
  const ids = await populate(h, ws, 'alex', 'sam', 'Sam Rivera', 'casey', 'northside');
  const other = await createWorkspace(h, 'mo', 'Southside Practice');
  await joinWorkspace(h, other, 'mo', 'ness', ['owner']);
  const otherIds = await populate(h, other, 'mo', 'ness', 'Ness Park', 'nobody', 'southside');
  return { h, ws, ids, other, otherIds, as: (userId) => h.as(userId, ws), stored: () => JSON.stringify(h.root.store.dump()) };
}

/** A request body for every route that changes something: well formed, so that it would take effect if allowed. */
const BODIES: Record<string, unknown> = {
  'POST /api/v1/workspaces': { name: 'Planted Organisation', currency: 'USD' },
  'POST /api/v1/invitations/{id}/accept': {},
  'POST /api/v1/invitations/{id}/decline': {},
  'PUT /api/v1/organisation': { name: 'Renamed by someone else' },
  'POST /api/v1/setup/steps/{step}': {},
  'DELETE /api/v1/workspace': { confirmName: NAME },
  'PUT /api/v1/members/{userId}': { roles: ['administrator'] },
  'DELETE /api/v1/members/{userId}': {},
  'POST /api/v1/invitations': { email: 'planted@example.org', roles: ['administrator'] },
  'DELETE /api/v1/invitations/{id}': {},
  'POST /api/v1/use-cases': { card: sampleCard({ name: 'Planted use case' }) },
  'POST /api/v1/use-cases/import': { useCases: [{ card: sampleCard({ name: 'Planted list entry' }) }] },
  'PUT /api/v1/use-cases/{id}': { card: sampleCard({ name: 'Northside notes assistant', purpose: 'Changed by someone else.' }) },
  'POST /api/v1/use-cases/{id}/assess': {},
  'POST /api/v1/use-cases/{id}/go-live': {},
  'POST /api/v1/use-cases/{id}/pause': { reason: 'Paused by someone else' },
  'POST /api/v1/use-cases/{id}/resume': {},
  'POST /api/v1/use-cases/{id}/retire': {},
  'POST /api/v1/use-cases/{id}/review': {},
  'POST /api/v1/pauses': { provider: 'Example vendor', reason: 'Paused by someone else' },
  'POST /api/v1/aws-agents/refresh': {},
  'PUT /api/v1/use-cases/{id}/aws-agent': { agentKey: 'agentcore-runtime:us-east-1:enquiries-a1B2c3D4e5' },
  'DELETE /api/v1/use-cases/{id}/aws-agent': {},
  'POST /api/v1/use-cases/{id}/aws-agent/apply': {},
  'POST /api/v1/use-cases/{id}/approvals': {},
  'POST /api/v1/approvals/{id}/decide': { decision: 'approve' },
  'POST /api/v1/approvals/{id}/withdraw': {},
  'PUT /api/v1/rules': { rules: [{ id: 'approval_before_live', enabled: false }] },
  'PUT /api/v1/use-cases/{id}/activity/{month}': { uses: 9, activeUsers: 9, costMicros: 9_000_000 },
  'PUT /api/v1/budgets': { organisationMonthlyLimitMicros: 1 },
  'POST /api/v1/use-cases/{id}/benefits': claim('planted'),
  'POST /api/v1/benefits/{id}/validate': { decision: 'approve' },
  'POST /api/v1/benefits/{id}/realise': {},
};

interface Sample {
  path: string;
  query: Record<string, string>;
  rawBody?: string;
}
/** A realistic request for a route: real ids in the path and a body that would take effect. */
function sample(r: RouteDef, ids: Ids, member = 'sam'): Sample {
  const id = r.path.includes('/use-cases/') ? ids.useCase : r.path.includes('/approvals/') ? ids.approval : r.path.includes('/benefits/') ? ids.benefit : ids.invitation;
  const path = r.path.replace('{id}', id).replace('{userId}', member).replace('{step}', 'rules').replace('{month}', '2026-11').replace('{role}', 'ceo').replace('{metric}', 'ai_cost');
  expect(path, routeKey(r)).not.toMatch(/[{}]/);
  const body = BODIES[routeKey(r)];
  return { path, query: r.path.endsWith('/metrics-export') ? { dashboard: 'ceo' } : {}, rawBody: body === undefined ? undefined : JSON.stringify(body) };
}
const send = (s: Scene, r: RouteDef, who: { claims?: VerifiedClaims; workspace?: string; ids?: Ids; member?: string }): Promise<HttpResponse> =>
  s.h.handle({ method: r.method, ...sample(r, who.ids ?? s.ids, who.member), headers: who.workspace === undefined ? {} : { [WORKSPACE_HEADER]: who.workspace }, claims: who.claims });
const WORKSPACE_ROUTES = ROUTES.filter((r) => r.scope === 'workspace');
const ACCOUNT_ROUTES = ROUTES.filter((r) => r.scope === 'account');

describe('the requests these checks send', () => {
  it('cover every route, with a body for every route that changes something', () => {
    const changing = ROUTES.filter((r) => r.method !== 'GET').map(routeKey);
    expect(Object.keys(BODIES).sort()).toEqual([...changing].sort());
    expect(WORKSPACE_ROUTES.length + ACCOUNT_ROUTES.length).toBe(ROUTES.length);
    expect(WORKSPACE_ROUTES.length).toBeGreaterThan(40);
  });
});

describe('nothing is reachable without signing in', () => {
  it('answers 401 on every route when no token was presented, and changes nothing', async () => {
    const s = await scene();
    const before = s.stored();
    for (const r of ROUTES) {
      for (const workspace of [undefined, s.ws]) {
        const res = await send(s, r, { workspace });
        expect(res.status, routeKey(r)).toBe(401);
        const error = errorOf(res);
        expect(error, routeKey(r)).toMatchObject({ code: 'unauthenticated', message: 'authentication required', retryable: false });
        expect(Object.keys(error).sort()).toEqual(['code', 'message', 'requestId', 'retryable']);
      }
    }
    expect(s.stored()).toBe(before);
  });

  it('answers 401 on every route for a token that is not a current access token', async () => {
    const s = await scene();
    const before = s.stored();
    const alex = s.h.claimsFor('alex')!;
    const notGoodEnough: Array<[string, VerifiedClaims]> = [
      ['an identity token', { ...alex, token_use: 'id' }],
      ['an expired token', { ...alex, exp: 1 }],
      ['a token that names nobody', { token_use: 'access', email: alex.email } as VerifiedClaims],
      ['no kind of token at all', { sub: 'alex', username: 'alex' } as VerifiedClaims],
    ];
    for (const [label, claims] of notGoodEnough) {
      for (const r of ROUTES) {
        const res = await send(s, r, { claims, workspace: s.ws });
        expect(res.status, `${label}: ${routeKey(r)}`).toBe(401);
        expect(errorOf(res).code).toBe('unauthenticated');
      }
    }
    expect(s.stored()).toBe(before);
  });

  it('takes who is asking from the token only: names in headers, the query string or the body are ignored', async () => {
    const s = await scene();
    const pretend = { userId: 'alex', sub: 'alex', username: 'alex', email: 'alex@example.org', roles: ['administrator'] };
    const res = await s.h.handle({
      method: 'GET',
      path: '/api/v1/me',
      query: { ...pretend, roles: 'administrator' },
      headers: { 'x-acp-user': 'alex', 'x-user-id': 'alex', 'x-amzn-oidc-identity': 'alex', authorization: 'Bearer alex', cookie: 'user=alex' },
      claims: s.h.claimsFor('vic'),
    });
    expect(res.status).toBe(200);
    expect(JSON.parse(res.body).data).toMatchObject({ userId: 'vic', email: 'vic@example.org', workspaces: [], invitations: [] });
    // And with no token, the same names get nobody in.
    const anonymous = await s.h.handle({ method: 'POST', path: '/api/v1/workspaces', query: pretend as never, headers: { 'x-acp-user': 'alex', authorization: 'Bearer alex' }, rawBody: JSON.stringify({ ...pretend, name: 'Planted Organisation', currency: 'USD' }) });
    expect(anonymous.status).toBe(401);
  });
});

describe('a workspace is closed to everyone who is not in it', () => {
  it('asks which workspace on every workspace route, and answers "not found" to anyone who is not a member', async () => {
    const s = await scene();
    const before = s.stored();
    const nowhere = 'a'.repeat(24);
    const outsiders: Array<[string, string]> = [
      ['vic', 'belongs to no workspace'],
      ['mo', 'founded another workspace'],
      ['ness', 'owns use cases in another workspace'],
      ['casey', 'has been invited and has not accepted'],
    ];
    for (const r of WORKSPACE_ROUTES) {
      const unnamed = await send(s, r, { claims: s.h.claimsFor('vic') });
      expect(unnamed.status, routeKey(r)).toBe(400);
      expect(errorOf(unnamed).code).toBe('workspace_required');
      const missing = await send(s, r, { claims: s.h.claimsFor('vic'), workspace: nowhere });
      expect(missing.status, routeKey(r)).toBe(404);
      for (const [userId, why] of outsiders) {
        const res = await send(s, r, { claims: s.h.claimsFor(userId), workspace: s.ws });
        expect(res.status, `${userId} ${why}: ${routeKey(r)}`).toBe(404);
        // Exactly what a workspace that does not exist answers, so the answer does not confirm that this one does.
        expect({ ...errorOf(res), requestId: '' }).toEqual({ ...errorOf(missing), requestId: '' });
        expect(errorOf(res)).toMatchObject({ code: 'not_found', message: 'workspace not found' });
      }
    }
    expect(s.stored()).toBe(before);
    // Nothing about it shows up for them either.
    expect(data(await s.h.as('vic').get('/api/v1/me'))).toMatchObject({ workspaces: [], invitations: [] });
    expect(data(await s.h.as('mo').get('/api/v1/me')).workspaces.map((w: { name: string }) => w.name)).toEqual(['Southside Practice']);
  });

  it('names the workspace in the header only: a workspace named in the query string or the body is not used', async () => {
    const s = await scene();
    const before = s.stored();
    // Mo is in their own workspace and names the other one everywhere but the header.
    const mo = s.h.claimsFor('mo');
    const read = await s.h.handle({ method: 'GET', path: '/api/v1/use-cases', query: { workspaceId: s.ws, workspace: s.ws, [WORKSPACE_HEADER]: s.ws }, headers: { [WORKSPACE_HEADER]: s.other }, claims: mo });
    expect(JSON.parse(read.body).data.map((u: { useCaseId: string }) => u.useCaseId).sort()).toEqual([s.otherIds.useCase, s.otherIds.waiting].sort());
    const unnamed = await s.h.handle({ method: 'GET', path: '/api/v1/use-cases', query: { workspaceId: s.ws, [WORKSPACE_HEADER]: s.ws }, headers: {}, claims: mo });
    expect(unnamed.status).toBe(200); // someone with one workspace gets that one
    expect(JSON.parse(unnamed.body).data.map((u: { useCaseId: string }) => u.useCaseId).sort()).toEqual([s.otherIds.useCase, s.otherIds.waiting].sort());
    expect(s.stored()).toBe(before);
    const written = data(await s.h.as('mo', s.other).put('/api/v1/organisation', { name: 'Southside Practice Group', workspaceId: s.ws, workspace: s.ws }));
    expect(written.organisation.name).toBe('Southside Practice Group');
    expect(data(await s.as('alex').get('/api/v1/workspace')).name).toBe(NAME);
  });

  it('does not find another workspace’s use cases, approvals, benefits, invitations or members by their ids', async () => {
    const s = await scene();
    const before = s.stored();
    const founderHolds = held(FOUNDER_ROLES);
    const withIds = WORKSPACE_ROUTES.filter((r) => /\{(id|userId)\}/.test(r.path));
    expect(withIds.length).toBeGreaterThan(20);
    for (const r of withIds) {
      // Mo, who founded the other workspace, asks it for things by the ids used in this one.
      const res = await send(s, r, { claims: s.h.claimsFor('mo'), workspace: s.other, ids: s.ids });
      const expected = r.permission && !founderHolds.has(r.permission) ? 403 : 404;
      expect(res.status, `${routeKey(r)}: ${res.body}`).toBe(expected);
      if (expected === 404) {
        // The same answer as for an id that exists nowhere.
        const nowhere = await send(s, r, { claims: s.h.claimsFor('mo'), workspace: s.other, ids: { useCase: 'no-such-use-case', waiting: 'no-such-use-case', approval: 'apr_nothing', benefit: 'ben_nothing', invitation: 'inv_nothing' }, member: 'nobody' });
        expect({ ...errorOf(res), requestId: '' }, routeKey(r)).toEqual({ ...errorOf(nowhere), requestId: '' });
      }
    }
    // The one thing a founder cannot do anywhere, entering a benefit, is tried by the other workspace's owner.
    refused(await s.h.as('ness', s.other).post(`/api/v1/use-cases/${s.ids.useCase}/benefits`, claim('reach-across')), 404, 'not_found');
    // An invitation is for the address it was sent to: nobody else can accept or decline it, whatever they send.
    for (const userId of ['mo', 'ness', 'vic', 'jordan']) {
      refused(await s.h.as(userId).post(`/api/v1/invitations/${s.ids.invitation}/accept`, { email: 'casey@example.org', userId: 'casey' }), 404, 'not_found');
      refused(await s.h.as(userId).post(`/api/v1/invitations/${s.ids.invitation}/decline`, { email: 'casey@example.org' }), 404, 'not_found');
    }
    expect(s.stored()).toBe(before);
    // Lists show only the workspace asked for.
    expect(data(await s.as('alex').get('/api/v1/use-cases')).map((u: { useCaseId: string }) => u.useCaseId).sort()).toEqual([s.ids.useCase, s.ids.waiting].sort());
    expect(data(await s.as('jordan').get('/api/v1/benefits')).map((b: { benefitId: string }) => b.benefitId)).toEqual([s.ids.benefit]);
    expect(data(await s.as('alex').get('/api/v1/approvals')).map((a: { useCaseId: string }) => a.useCaseId).sort()).toEqual([s.ids.useCase, s.ids.waiting].sort());
    const invitations = data(await s.as('alex').get('/api/v1/invitations'));
    expect(invitations.filter((i: { status: string }) => i.status === 'pending').map((i: { email: string }) => i.email)).toEqual(['casey@example.org']);
    expect(invitations.map((i: { email: string }) => i.email)).not.toContain('nobody@example.org');
    expect(data(await s.as('alex').get('/api/v1/members')).map((m: { userId: string }) => m.userId)).not.toContain('mo');
    const exported = JSON.stringify(data(await s.as('alex').get('/api/v1/workspace/export')));
    expect(exported).not.toContain('southside');
    expect(exported).not.toContain('ness@example.org');
    const audit = JSON.stringify(data(await s.as('alex').get('/api/v1/audit')));
    expect(audit).not.toContain('southside');
  });

  it('keeps what one workspace found and linked at AWS from every other: nothing is seen, linked, switched or unlinked across', async () => {
    const KEY = 'agentcore-runtime:us-east-1:enquiries-a1B2c3D4e5';
    const state = memoryAgentState([{ kind: 'agentcore-runtime', region: 'us-east-1', resourceId: 'enquiries-a1B2c3D4e5', name: 'enquiries', status: 'READY' }]);
    const aws = new SimulatedAgentConnector({ state });
    const s = await scene({ agents: aws });
    // Kim (IT lead) looks at AWS and links the agent to this workspace's live use case; Alex pauses it, which switches it off.
    expect(data(await s.as('kim').post('/api/v1/aws-agents/refresh')).counts).toMatchObject({ found: 1, unregistered: 1 });
    expect(data(await s.as('kim').put(`/api/v1/use-cases/${s.ids.useCase}/aws-agent`, { agentKey: KEY })).coverage).toBe('enforced');
    expect(data(await s.as('alex').post(`/api/v1/use-cases/${s.ids.useCase}/pause`, { reason: 'Under review' })).atAws).toBe('applied');
    const switches = () => aws.calls.filter((c) => c.startsWith('switch-')).length;
    expect(switches()).toBe(1);
    const before = s.stored();

    // Mo founded the other workspace and holds every permission there. It has looked at nothing, so it knows of no agent.
    const mo = s.h.as('mo', s.other);
    const theirs = data(await mo.get('/api/v1/aws-agents'));
    expect(theirs.agents).toEqual([]);
    expect(theirs.lastCheck).toBeUndefined();
    expect(JSON.stringify(theirs)).not.toContain('enquiries');
    // It cannot link an agent it has not itself found, to its own use case or to this workspace's.
    refused(await mo.put(`/api/v1/use-cases/${s.otherIds.useCase}/aws-agent`, { agentKey: KEY }), 404, 'not_found');
    refused(await mo.put(`/api/v1/use-cases/${s.ids.useCase}/aws-agent`, { agentKey: KEY }), 404, 'not_found');
    refused(await mo.post('/api/v1/use-cases', { card: sampleCard({ name: 'Southside reach', ownerName: 'Ness Park', ownerEmail: 'ness@example.org' }), awsAgentKey: 'agentcore-runtime:us-east-1:../../AWSAGENTS' }), 422, 'validation_failed');
    refused(await mo.post('/api/v1/use-cases', { card: sampleCard({ name: 'Southside reach', ownerName: 'Ness Park', ownerEmail: 'ness@example.org' }), awsAgentKey: KEY }), 404, 'not_found');
    // Nor switch this workspace's agent back on, retry it, or remove its link, by the use case's id.
    refused(await mo.post(`/api/v1/use-cases/${s.ids.useCase}/resume`, {}), 404, 'not_found');
    refused(await mo.post(`/api/v1/use-cases/${s.ids.useCase}/aws-agent/apply`, {}), 404, 'not_found');
    refused(await mo.del(`/api/v1/use-cases/${s.ids.useCase}/aws-agent`), 404, 'not_found');
    // Its own entries say nothing of the agent, and its IT view carries no notice about it.
    expect(JSON.stringify(data(await mo.get('/api/v1/use-cases')))).not.toMatch(/awsAgent|enquiries/);
    expect(JSON.stringify(data(await mo.get('/api/v1/dashboards/cto')))).not.toMatch(/aws_|enquiries/);
    expect(switches()).toBe(1);
    expect(s.stored()).toBe(before);
    expect((await state.read())[0]!.denied).toBe(true);

    // A workspace id in the query string or the body does not move the request either.
    const sneaky = await s.h.handle({ method: 'GET', path: '/api/v1/aws-agents', query: { workspaceId: s.ws }, headers: { [WORKSPACE_HEADER]: s.other }, claims: s.h.claimsFor('mo') });
    expect(JSON.parse(sneaky.body).data.agents).toEqual([]);
    // Someone in no workspace, and a member without the permission, get nothing.
    refused(await s.h.as('vic', s.ws).get('/api/v1/aws-agents'), 404, 'not_found');
    refused(await s.as('olive').get('/api/v1/aws-agents'), 403, 'forbidden');
    refused(await s.as('pat').post('/api/v1/aws-agents/refresh'), 403, 'forbidden');
    expect(s.stored()).toBe(before);
  });

  it('ends access the moment someone is removed, and an invitation that was withdrawn lets nobody in', async () => {
    const s = await scene();
    data(await s.as('sam').get('/api/v1/use-cases'));
    data(await s.as('robin').del('/api/v1/members/sam'));
    for (const r of WORKSPACE_ROUTES) {
      const res = await send(s, r, { claims: s.h.claimsFor('sam'), workspace: s.ws });
      expect(res.status, routeKey(r)).toBe(404);
    }
    expect(data(await s.h.as('sam').get('/api/v1/me')).workspaces).toEqual([]);

    // Casey has not confirmed their address: the invitation cannot be used yet.
    expect(refused(await s.h.as('casey').post(`/api/v1/invitations/${s.ids.invitation}/accept`), 403, 'forbidden').message).toMatch(/verify your email address/);
    // Once confirmed it could be, but the administrator withdraws it first.
    s.h.addPerson({ ...s.h.people.find((p) => p.userId === 'casey')!, emailVerified: true });
    data(await s.as('robin').del(`/api/v1/invitations/${s.ids.invitation}`));
    expect(refused(await s.h.as('casey').post(`/api/v1/invitations/${s.ids.invitation}/accept`), 409, 'conflict').message).toBe('this invitation is no longer open');
    refused(await s.h.as('casey', s.ws).get('/api/v1/workspace'), 404, 'not_found');
    expect(data(await s.h.as('casey').get('/api/v1/me'))).toMatchObject({ workspaces: [], invitations: [] });
  });
});

describe('a permission cannot be had by asking for it', () => {
  it('answers 403 on every route to every role that lacks the permission, and changes nothing', async () => {
    const s = await scene();
    const before = s.stored();
    let refusals = 0;
    for (const role of BUILTIN_ROLES) {
      const has = held([role]);
      for (const r of WORKSPACE_ROUTES) {
        if (!r.permission || has.has(r.permission)) continue;
        const res = await send(s, r, { claims: s.h.claimsFor(HOLDER[role]), workspace: s.ws });
        expect(res.status, `${role}: ${routeKey(r)}: ${res.body}`).toBe(403);
        expect(errorOf(res)).toMatchObject({ code: 'forbidden', message: `missing permission ${r.permission}` });
        refusals++;
      }
    }
    expect(refusals).toBeGreaterThan(100);
    expect(s.stored()).toBe(before);
  });

  it('shows each executive view, and its export, only to the role it is for', async () => {
    const s = await scene();
    for (const role of BUILTIN_ROLES) {
      const has = held([role]);
      const api = s.as(HOLDER[role]);
      for (const view of DASHBOARD_ROLES) {
        const allowed = has.has(`dashboards.${view}` as Permission);
        expect((await api.get(`/api/v1/dashboards/${view}`)).status, `${role} opens ${view}`).toBe(allowed ? 200 : 403);
        expect((await api.get(`/api/v1/metrics-export?dashboard=${view}`)).status, `${role} exports ${view}`).toBe(allowed ? 200 : 403);
      }
      const anyView = DASHBOARD_ROLES.some((view) => has.has(`dashboards.${view}` as Permission));
      expect((await api.get('/api/v1/metrics/ai_cost')).status, `${role} drills down`).toBe(anyView ? 200 : 403);
    }
  });

  it('ignores roles, groups and scopes a caller sends for themselves', async () => {
    const s = await scene();
    const before = s.stored();
    // Olive is an owner. Everything below claims more, in every place a client controls.
    const claims = { ...s.h.claimsFor('olive')!, 'cognito:groups': ['administrator', 'acp-administrators'], groups: ['administrator'], roles: ['administrator'], 'custom:roles': 'administrator', scope: 'members.admin workspace.admin' } as VerifiedClaims;
    const asking = { roles: ['administrator'], role: 'administrator', permissions: ['members.admin', 'workspace.admin'] };
    for (const r of WORKSPACE_ROUTES.filter((x) => x.permission === 'members.admin' || x.permission === 'workspace.admin')) {
      const res = await s.h.handle({ method: r.method, ...sample(r, s.ids), query: { roles: 'administrator', role: 'administrator' }, headers: { [WORKSPACE_HEADER]: s.ws, 'x-acp-roles': 'administrator', 'x-roles': 'administrator' }, claims });
      expect(res.status, routeKey(r)).toBe(403);
    }
    refused(await s.as('olive').put('/api/v1/members/olive', asking), 403, 'forbidden');
    refused(await s.as('olive').post('/api/v1/invitations', { email: 'olive@example.org', ...asking }), 403, 'forbidden');
    expect(s.stored()).toBe(before);
    expect(data(await s.h.as('olive').get('/api/v1/me')).workspaces).toEqual([{ workspaceId: s.ws, name: NAME, roles: ['owner'] }]);
  });

  it('gives a new workspace to the person who asked for it and to nobody named in the request', async () => {
    const s = await scene();
    const created = data(await s.h.as('vic').post('/api/v1/workspaces', { name: 'Vic’s Practice', currency: 'USD', workspaceId: s.ws, roles: ['owner', 'administrator'], userId: 'alex', createdBy: 'alex', members: [{ userId: 'alex', roles: ['administrator'] }] }), 201);
    expect(created.workspaceId).not.toBe(s.ws);
    expect(created.roles).toEqual([...FOUNDER_ROLES]);
    expect(data(await s.h.as('vic', created.workspaceId).get('/api/v1/members')).map((m: { userId: string; roles: string[] }) => [m.userId, m.roles])).toEqual([['vic', [...FOUNDER_ROLES]]]);
    // Vic is no nearer the workspace they named.
    refused(await s.h.as('vic', s.ws).get('/api/v1/workspace'), 404, 'not_found');
    expect(data(await s.h.as('alex').get('/api/v1/me')).workspaces.map((w: { workspaceId: string }) => w.workspaceId)).toEqual([s.ws]);
  });

  it('joins someone with the roles they were invited with, whatever they send when accepting', async () => {
    const s = await scene();
    const invited = data(await s.as('robin').post('/api/v1/invitations', { email: 'vic@example.org', roles: ['ceo'] }), 201);
    const joined = data(await s.h.as('vic').post(`/api/v1/invitations/${invited.invitationId}/accept`, { roles: ['administrator', 'cfo'], role: 'administrator', workspaceId: s.other, userId: 'alex', email: 'alex@example.org' }));
    expect(joined).toEqual({ workspaceId: s.ws, name: NAME, roles: ['ceo'] });
    expect(data(await s.as('alex').get('/api/v1/members')).find((m: { userId: string }) => m.userId === 'vic')).toMatchObject({ email: 'vic@example.org', roles: ['ceo'] });
    refused(await s.as('vic').get('/api/v1/invitations'), 403, 'forbidden');
    refused(await s.h.as('vic', s.other).get('/api/v1/workspace'), 404, 'not_found');
    // It cannot be used a second time, by them or anyone.
    expect((await s.h.as('vic').post(`/api/v1/invitations/${invited.invitationId}/accept`)).status).toBeGreaterThanOrEqual(400);
  });

  it('records a use case as proposed by its proposer, at the start of its life, whatever the body claims', async () => {
    const s = await scene();
    const claimed = { createdBy: 'alex', state: 'live', approval: 'approved', coverage: 'verified', flags: [], revision: 40, reviewDue: false, workspaceId: s.other, useCaseId: s.ids.useCase };
    const made = data(await s.as('sam').post('/api/v1/use-cases', { card: sampleCard({ name: 'Letter drafting' }), ...claimed }), 201);
    expect(made).toMatchObject({ useCaseId: 'letter-drafting', state: 'idea', approval: 'none', coverage: 'declared', revision: 1 });
    const events = data(await s.as('alex').get('/api/v1/audit?useCaseId=letter-drafting'));
    expect(events.map((e: { action: string; actor: { id: string } }) => [e.action, e.actor.id])).toEqual([['useCase.register', 'sam']]);
    // The same claims inside the card are refused outright: a card has no such fields.
    for (const [field, value] of Object.entries({ state: 'live', approval: 'approved', createdBy: 'alex' })) {
      const e = refused(await s.as('sam').post('/api/v1/use-cases', { card: { ...sampleCard({ name: 'Another one' }), [field]: value } }), 422, 'validation_failed');
      expect(e.details.issues).toEqual([{ path: '/', message: `unknown field "${field}"`, severity: 'error' }]);
    }
    // Saving the card with the claims does not move it on either, and it still cannot go live.
    const saved = data(await s.as('sam').put('/api/v1/use-cases/letter-drafting', { card: sampleCard({ name: 'Letter drafting' }), expectedRevision: made.revision, ...claimed }));
    expect(saved).toMatchObject({ state: 'idea', approval: 'none' });
    expect((await s.as('sam').post('/api/v1/use-cases/letter-drafting/go-live', { state: 'approved', approval: 'approved' })).status).toBe(409);
    expect(data(await s.as('sam').get('/api/v1/use-cases/letter-drafting'))).toMatchObject({ state: 'idea', approval: 'none' });
    // The use case whose id was claimed is untouched.
    expect(data(await s.as('sam').get(`/api/v1/use-cases/${s.ids.useCase}`))).toMatchObject({ name: 'northside notes assistant', state: 'live' });
  });

  it('counts a sign-off as given by the person who gave it, in a role they hold, and never by the requester', async () => {
    const s = await scene();
    // A request cannot arrive already signed.
    data(await s.as('sam').post(`/api/v1/approvals/${s.ids.approval}/withdraw`));
    const forged = { requestedBy: 'alex', state: 'approved', signoffs: [{ role: 'cto', decision: 'approve', by: 'kim', at: '2026-12-01T00:00:00.000Z' }], required: [], decidedAt: '2026-12-01T00:00:00.000Z' };
    const request = data(await s.as('sam').post(`/api/v1/use-cases/${s.ids.waiting}/approvals`, forged), 201);
    expect(request).toMatchObject({ state: 'pending', requestedBy: 'sam' });
    // One sign-off is asked for, and it has not been given.
    expect(request.signoffs).toEqual([{ role: 'cto' }]);
    expect(request.decidedAt).toBeUndefined();
    expect(data(await s.as('sam').get(`/api/v1/use-cases/${s.ids.waiting}`))).toMatchObject({ state: 'assessed', approval: 'pending' });
    // The requester cannot sign it, as themselves or as anyone else.
    for (const body of [{ decision: 'approve' }, { decision: 'approve', by: 'kim', role: 'cto', decidedBy: 'kim', roles: ['cto'], requestedBy: 'olive' }]) {
      refused(await s.as('sam').post(`/api/v1/approvals/${request.approvalId}/decide`, body), 403, 'forbidden');
    }
    // Nor can someone whose role is not asked for sign in a role that is.
    refused(await s.as('robin').post(`/api/v1/approvals/${request.approvalId}/decide`, { decision: 'approve', role: 'cto', roles: ['cto'], by: 'kim' }), 403, 'forbidden');
    expect(data(await s.as('sam').get(`/api/v1/use-cases/${s.ids.waiting}/approvals`)).find((a: { approvalId: string }) => a.approvalId === request.approvalId)).toMatchObject({ state: 'pending', signoffs: [{ role: 'cto' }] });
    // A real sign-off is recorded under the signer's own name whatever name they send.
    const signed = data(await s.as('kim').post(`/api/v1/approvals/${request.approvalId}/decide`, { decision: 'approve', by: 'pat', decidedBy: 'pat', role: 'ceo' }));
    expect(signed.state).toBe('approved');
    expect(signed.signoffs).toEqual([expect.objectContaining({ role: 'cto', decision: 'approve', by: 'kim' })]);

    // Someone who may both ask and sign cannot sign what they asked for, and saying someone else asked does not help.
    const own = data(await s.as('kim').post('/api/v1/use-cases', { card: sampleCard({ name: 'Kim’s own idea', ownerName: 'Kim Sato', ownerEmail: 'kim@example.org' }) }), 201).useCaseId as string;
    data(await s.as('kim').post(`/api/v1/use-cases/${own}/assess`));
    const ownRequest = data(await s.as('kim').post(`/api/v1/use-cases/${own}/approvals`, { requestedBy: 'sam' }), 201);
    expect(ownRequest.requestedBy).toBe('kim');
    const e = refused(await s.as('kim').post(`/api/v1/approvals/${ownRequest.approvalId}/decide`, { decision: 'approve', requestedBy: 'sam', by: 'pat' }), 403, 'self_approval_forbidden');
    expect(e.details).toMatchObject({ ruleId: 'independent_approval' });
    expect(data(await s.as('kim').get(`/api/v1/use-cases/${own}`))).toMatchObject({ state: 'assessed', approval: 'pending' });
  });

  it('records a benefit as claimed by its owner and not yet checked, whatever the body claims', async () => {
    const s = await scene();
    const made = data(await s.as('sam').post(`/api/v1/use-cases/${s.ids.useCase}/benefits`, claim('second', { createdBy: 'jordan', state: 'validated', validation: { by: 'jordan', decision: 'approve', at: '2026-12-01T00:00:00.000Z' }, realisedAt: '2026-12-01T00:00:00.000Z', workspaceId: s.other })), 201);
    expect(made).toMatchObject({ createdBy: 'sam', state: 'claimed' });
    expect(made.realisedAt).toBeUndefined();
    expect(made.validation).toBeUndefined();
    // The owner cannot check their own claim, as themselves or as finance.
    refused(await s.as('sam').post(`/api/v1/benefits/${made.benefitId}/validate`, { decision: 'approve', by: 'jordan', roles: ['cfo'] }), 403, 'forbidden');
    refused(await s.as('sam').post(`/api/v1/benefits/${made.benefitId}/realise`, { by: 'jordan' }), 403, 'forbidden');
    const checked = data(await s.as('jordan').post(`/api/v1/benefits/${made.benefitId}/validate`, { decision: 'approve', by: 'pat', validatedBy: 'pat' }));
    expect(checked).toMatchObject({ state: 'validated', validation: { by: 'jordan', decision: 'approve' } });
  });

  it('keeps an owner to the use cases they are the named owner of', async () => {
    const s = await scene();
    const before = s.stored();
    const olive = s.as('olive');
    const id = s.ids.useCase;
    // Olive is an owner too, of nothing yet. Sam's use case is not hers to change.
    const attempts: Array<[string, Promise<ApiResult>]> = [
      ['change the card', olive.put(`/api/v1/use-cases/${id}`, { card: sampleCard({ name: 'northside notes assistant', ownerName: 'Olive Tran', ownerEmail: 'olive@example.org' }), expectedRevision: 1 })],
      ['mark it live', olive.post(`/api/v1/use-cases/${s.ids.waiting}/go-live`)],
      ['pause it', olive.post(`/api/v1/use-cases/${id}/pause`, { reason: 'Not mine to pause' })],
      ['resume it', olive.post(`/api/v1/use-cases/${id}/resume`)],
      ['confirm a review', olive.post(`/api/v1/use-cases/${id}/review`)],
      ['ask for approval', olive.post(`/api/v1/use-cases/${s.ids.waiting}/approvals`, {})],
      ['enter figures', olive.put(`/api/v1/use-cases/${id}/activity/2026-11`, { uses: 1 })],
      ['claim a benefit', olive.post(`/api/v1/use-cases/${id}/benefits`, claim('not-mine'))],
      ['propose one in someone else’s name', olive.post('/api/v1/use-cases', { card: sampleCard({ name: 'In Sam’s name' }) })],
      ['withdraw someone else’s request', olive.post(`/api/v1/approvals/${s.ids.approval}/withdraw`)],
    ];
    for (const [what, attempt] of attempts) expect((await attempt).status, what).toBe(403);
    // Pausing everything from a provider reaches only what she may pause: nothing.
    const bulk = data(await olive.post('/api/v1/pauses', { provider: 'Example vendor', reason: 'Vendor incident' }));
    expect(bulk.paused).toEqual([]);
    expect(bulk.skipped).toEqual([id]); // the only live one from that provider
    expect(s.stored()).toBe(before);
    // She can read it, like everyone in the workspace, and propose one of her own.
    expect(data(await olive.get(`/api/v1/use-cases/${id}`)).state).toBe('live');
    const hers = data(await olive.post('/api/v1/use-cases', { card: sampleCard({ name: 'Clinic letters', ownerName: 'Olive Tran', ownerEmail: 'Olive@Example.org' }) }), 201);
    expect(hers).toMatchObject({ useCaseId: 'clinic-letters', ownerEmail: 'olive@example.org', state: 'idea' });
    // Sam cannot touch hers either.
    refused(await s.as('sam').post('/api/v1/use-cases/clinic-letters/pause', { reason: 'Not mine' }), 403, 'forbidden');
  });
});

// Free text a caller might send, and an id-shaped value for places an id goes. Neither may come back in an error.
const TEXT = 'Zz Marker 7f3a <b>bold</b>';
const SLUG = 'zz-marker-7f3a';
const REPEATS = /zz.?marker/i;

describe('what an error says', () => {
  it('never repeats what was sent: not the body, not a field, not a path or query value', async () => {
    const s = await scene();
    const alex = s.as('alex');
    const sam = s.as('sam');
    const raw = (rawBody: string, path = '/api/v1/use-cases', method = 'POST') => s.h.handle({ method, path, query: {}, headers: { [WORKSPACE_HEADER]: s.ws }, rawBody, claims: s.h.claimsFor('alex') }).then((r) => ({ status: r.status, text: r.body }));
    const card = (over: Record<string, unknown>) => ({ card: { ...sampleCard({ name: 'Marker test' }), ...over }, notes: TEXT });
    const attempts: Array<[string, Promise<{ status: number; text: string }>]> = [
      ['malformed JSON', raw(`{"card": {"name": "${TEXT}"`)],
      ['a body that is not an object', raw(JSON.stringify([TEXT]))],
      ['a body that is only text', raw(JSON.stringify(TEXT))],
      ['a body over the size limit', raw(JSON.stringify({ notes: TEXT.repeat(40_000) }))],
      ['card: unknown risk', alex.post('/api/v1/use-cases', card({ risk: TEXT, purpose: TEXT }))],
      ['card: unknown type', alex.post('/api/v1/use-cases', card({ type: TEXT }))],
      ['card: bad owner address', alex.post('/api/v1/use-cases', card({ ownerEmail: TEXT, ownerName: TEXT }))],
      ['card: bad business unit', alex.post('/api/v1/use-cases', card({ businessUnitId: TEXT }))],
      ['card: bad id', alex.post('/api/v1/use-cases', card({ id: TEXT }))],
      ['card: unknown data category', alex.post('/api/v1/use-cases', card({ dataCategories: [TEXT] }))],
      ['card: name too long', alex.post('/api/v1/use-cases', card({ name: TEXT.repeat(50) }))],
      ['card: wrong kind of value', alex.post('/api/v1/use-cases', card({ purpose: { text: TEXT }, usedBy: [TEXT] }))],
      ['card: value under an unknown field', alex.post('/api/v1/use-cases', card({ extra: TEXT }))],
      ['card is text', alex.post('/api/v1/use-cases', { card: TEXT })],
      ['notes are not text', alex.post('/api/v1/use-cases', { card: sampleCard({ name: 'Marker test' }), notes: { text: TEXT } })],
      ['owner proposing in another name', sam.post('/api/v1/use-cases', card({ ownerEmail: 'zz.marker@example.org' }))],
      ['a name already taken', alex.post('/api/v1/use-cases', { card: { ...sampleCard({ name: 'Something else', purpose: TEXT }), id: s.ids.useCase } })],
      ['a stale card save', alex.put(`/api/v1/use-cases/${s.ids.useCase}`, { card: sampleCard({ name: 'northside notes assistant', purpose: TEXT }), expectedRevision: 99 })],
      ['pause: reason of the wrong kind', alex.post(`/api/v1/use-cases/${s.ids.useCase}/pause`, { reason: { text: TEXT } })],
      ['pause: not possible in this state', alex.post(`/api/v1/use-cases/${s.ids.waiting}/pause`, { reason: TEXT })],
      ['pause everything: unknown unit', alex.post('/api/v1/pauses', { businessUnitId: TEXT, provider: { name: TEXT }, reason: TEXT })],
      ['decide: unknown decision', alex.post(`/api/v1/approvals/${s.ids.approval}/decide`, { decision: TEXT, comment: TEXT })],
      ['approval: unknown rule', sam.post(`/api/v1/use-cases/${s.ids.useCase}/approvals`, { exceptionFor: TEXT, reason: TEXT })],
      ['invite: bad address', alex.post('/api/v1/invitations', { email: TEXT, roles: ['owner'] })],
      ['invite: unknown role', alex.post('/api/v1/invitations', { email: 'someone@example.org', roles: [TEXT] })],
      ['member: unknown role', alex.put('/api/v1/members/sam', { roles: [TEXT] })],
      ['organisation: name too long', alex.put('/api/v1/organisation', { name: TEXT.repeat(10) })],
      ['organisation: unknown currency', alex.put('/api/v1/organisation', { currency: TEXT })],
      ['organisation: bad business unit', alex.put('/api/v1/organisation', { businessUnits: [{ id: TEXT, name: TEXT }] })],
      ['rules: unknown rule', alex.put('/api/v1/rules', { rules: [{ id: TEXT, enabled: true }] })],
      ['rules: not on or off', alex.put('/api/v1/rules', { rules: [{ id: 'owner_required', enabled: TEXT }] })],
      ['budgets: unknown use case', alex.put('/api/v1/budgets', { useCases: [{ useCaseId: TEXT, monthlyLimitMicros: 1 }] })],
      ['budgets: not a number', alex.put('/api/v1/budgets', { organisationMonthlyLimitMicros: TEXT })],
      ['activity: not a number', alex.put(`/api/v1/use-cases/${s.ids.useCase}/activity/2026-11`, { uses: TEXT, note: TEXT })],
      ['benefit: unknown type', sam.post(`/api/v1/use-cases/${s.ids.useCase}/benefits`, claim('marker', { type: TEXT, evidence: TEXT }))],
      ['benefit: unknown decision', s.as('jordan').post(`/api/v1/benefits/${s.ids.benefit}/validate`, { decision: TEXT, comment: TEXT })],
      ['delete: wrong name', alex.del('/api/v1/workspace', { confirmName: TEXT })],
      ['path: use case', alex.get(`/api/v1/use-cases/${SLUG}`)],
      ['path: use case, free text', alex.get(`/api/v1/use-cases/${TEXT}`)],
      ['path: approval', alex.post(`/api/v1/approvals/${SLUG}/decide`, { decision: 'approve' })],
      ['path: benefit', s.as('jordan').post(`/api/v1/benefits/${SLUG}/validate`, { decision: 'approve' })],
      ['path: invitation', alex.del(`/api/v1/invitations/${SLUG}`)],
      ['path: invitation to accept', s.h.as('vic').post(`/api/v1/invitations/${SLUG}/accept`)],
      ['path: member', alex.put(`/api/v1/members/${SLUG}`, { roles: ['owner'] })],
      ['path: set-up step', alex.post(`/api/v1/setup/steps/${SLUG}`)],
      ['path: month', alex.put(`/api/v1/use-cases/${s.ids.useCase}/activity/${SLUG}`, { uses: 1 })],
      ['path: view', alex.get(`/api/v1/dashboards/${SLUG}`)],
      ['path: metric', alex.get(`/api/v1/metrics/${SLUG}`)],
      ['path: no such route', alex.get(`/api/v1/${SLUG}`)],
      ['path: wrong method', alex.del(`/api/v1/use-cases/${SLUG}`)],
      ['query: state', alex.get(`/api/v1/use-cases?state=${SLUG}`)],
      ['query: page', alex.get(`/api/v1/use-cases?limit=${SLUG}`)],
      ['query: grouping', alex.get(`/api/v1/metrics/ai_cost?groupBy=${SLUG}`)],
      ['query: period', alex.get(`/api/v1/dashboards/ceo?period=${SLUG}`)],
      ['query: drill-down period', alex.get(`/api/v1/metrics/ai_cost?period=${SLUG}`)],
      ['query: export view', alex.get(`/api/v1/metrics-export?dashboard=${SLUG}`)],
      ['query: month', alex.get(`/api/v1/activity?month=${SLUG}`)],
      ['query: audit dates', alex.get(`/api/v1/audit?from=${SLUG}`)],
      ['query: audit cursor', alex.get(`/api/v1/audit?cursor=${SLUG}`)],
      ['header: workspace, free text', s.h.as('alex', TEXT).get('/api/v1/workspace')],
      ['header: workspace, well formed', s.h.as('alex', `${'z'.repeat(20)}zzmarker`).get('/api/v1/workspace')],
    ];
    const statuses = new Set<number>();
    for (const [what, attempt] of attempts) {
      const r = await attempt;
      expect(r.status, `${what}: ${r.text}`).toBeGreaterThanOrEqual(400);
      expect(r.status, what).toBeLessThan(500);
      expect(r.text, what).not.toMatch(REPEATS);
      expect(r.text, what).not.toContain('<b>');
      const error = (JSON.parse(r.text) as { error: Record<string, unknown> }).error;
      expect(Object.keys(error).filter((k) => k !== 'details').sort(), what).toEqual(['code', 'message', 'requestId', 'retryable']);
      statuses.add(r.status);
    }
    // The list reaches every kind of refusal a caller can provoke.
    expect([...statuses].sort()).toEqual([400, 403, 404, 405, 409, 413, 422].filter((x) => statuses.has(x)));
    for (const expected of [403, 404, 405, 409, 413, 422]) expect(statuses.has(expected), String(expected)).toBe(true);
  });

  it('names an identifier it did not recognise only when it is shaped like one', async () => {
    const s = await scene();
    const alex = s.as('alex');
    // Useful to someone fixing a request; nothing else that was sent in its place comes back.
    expect(refused(await alex.put('/api/v1/rules', { rules: [{ id: 'no_fun_allowed', enabled: true }] }), 422, 'validation_failed').message).toBe('unknown rule "no_fun_allowed"');
    expect(refused(await alex.put('/api/v1/budgets', { useCases: [{ useCaseId: 'ghost', monthlyLimitMicros: 1 }] }), 422, 'validation_failed').message).toBe('unknown use case "ghost"');
    for (const id of [TEXT, 'x'.repeat(65), { toString: 'x' }, ['no_fun_allowed'], 7, null]) {
      expect(refused(await alex.put('/api/v1/rules', { rules: [{ id, enabled: true }] }), 422, 'validation_failed').message).toBe('unknown rule');
      expect(refused(await alex.put('/api/v1/budgets', { useCases: [{ useCaseId: id, monthlyLimitMicros: 1 }] }), 422, 'validation_failed').message).toBe('unknown use case');
    }
  });

  it('says nothing about what went wrong inside when storage fails, and logs no part of the request', async () => {
    const s = await scene();
    const logged: string[] = [];
    const capture = (level: string) => (msg: string, fields?: Record<string, unknown>) => void logged.push(`${level} ${msg} ${JSON.stringify(fields ?? {})}`);
    s.h.root.log = { info: capture('info'), warn: capture('warn'), error: capture('error') };
    // Ordinary work, successful and refused, with the marker everywhere a person types.
    data(await s.as('alex').post('/api/v1/use-cases', { card: sampleCard({ name: `Logged ${TEXT}`, id: 'logged-one', purpose: TEXT, ownerName: TEXT }), notes: TEXT }), 201);
    data(await s.as('alex').post(`/api/v1/use-cases/${s.ids.useCase}/pause`, { reason: TEXT }));
    refused(await s.as('alex').put('/api/v1/organisation', { name: TEXT.repeat(10) }), 422, 'validation_failed');
    refused(await s.as('olive').post(`/api/v1/use-cases/${s.ids.useCase}/pause`, { reason: TEXT }), 403, 'forbidden');
    expect(logged.join('\n')).not.toMatch(REPEATS);

    // Then storage breaks in the middle of a request.
    const store = s.h.root.store;
    const original = store.transact.bind(store);
    store.transact = () => Promise.reject(new Error('internal detail: table acp-acp-ledger at 10.0.0.12'));
    const res = await s.h.handle({ method: 'POST', path: '/api/v1/use-cases', query: {}, headers: { [WORKSPACE_HEADER]: s.ws }, rawBody: JSON.stringify({ card: sampleCard({ name: 'Fails to save', purpose: TEXT }), notes: TEXT }), claims: s.h.claimsFor('alex') });
    store.transact = original;
    expect(res.status).toBe(500);
    const error = errorOf(res);
    expect(error).toMatchObject({ code: 'internal_error', retryable: false });
    expect(Object.keys(error).sort()).toEqual(['code', 'message', 'requestId', 'retryable']);
    expect(res.body).not.toMatch(/internal detail|acp-acp-ledger|10\.0\.0\.12|\.ts|\bat\b .*:\d+/);
    expect(res.body).not.toMatch(REPEATS);
    // The failure is logged for the operator, by request id, without the request.
    const failure = logged.filter((l) => l.startsWith('error '));
    expect(failure).toHaveLength(1);
    expect(failure[0]).toContain(String(error.requestId));
    expect(failure[0]).toContain('unhandled error');
    expect(failure[0]).not.toContain('10.0.0.12'); // what the failure said stays out of the log as well
    expect(logged.join('\n')).not.toMatch(REPEATS);
  });

  it('drops sensitive fields from structured logs', () => {
    expect(redactFields({ prompt: 'secret', nested: { authorization: 'Bearer x', ok: 1 }, requestBody: '{}', count: 2 })).toEqual({ prompt: '[redacted]', nested: { authorization: '[redacted]', ok: 1 }, requestBody: '[redacted]', count: 2 });
    expect(redactFields(undefined)).toEqual({});
  });
});

/** Reads CSV back into rows of cells, as a spreadsheet would. */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  const endCell = () => {
    row.push(cell);
    cell = '';
  };
  const endRow = () => {
    endCell();
    rows.push(row);
    row = [];
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c !== '"') cell += c;
      else if (text[i + 1] === '"') {
        cell += '"';
        i++;
      } else quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === ',') endCell();
    else if (c === '\r' && text[i + 1] === '\n') {
      endRow();
      i++;
    } else cell += c;
  }
  if (cell !== '' || row.length > 0) endRow();
  return rows;
}
/** A cell a spreadsheet would run as a formula. A plain negative number is not one. */
const runsAsFormula = (cell: string): boolean => /^[=+@\t\r]/.test(cell) || (cell.startsWith('-') && !/^-\d+(\.\d+)?$/.test(cell));

describe('downloads', () => {
  const FORMULAS = ['=HYPERLINK("http://example.org/x","Click")', '+1+1', '-2+3', '@SUM(A1:A9)', "=cmd|' /C calc'!A0"];

  it('never hand a spreadsheet a formula: every cell that starts like one is made text', async () => {
    const s = await scene();
    const alex = s.as('alex');
    // Formulas in every piece of text that reaches an export: names, providers, business units, reasons.
    data(await alex.put('/api/v1/organisation', { businessUnits: [{ id: 'whole-organisation', name: 'Whole organisation' }, { id: 'formula-unit', name: '=SUM(1+1)' }] }));
    for (const [i, formula] of FORMULAS.entries()) {
      const id = await registerLiveUseCase(s.h, { workspaceId: s.ws, requester: 'kim', approver: 'alex', card: { id: `formula-${i}`, name: formula, provider: formula, product: formula, ownerName: formula, ownerEmail: 'kim@example.org', businessUnitId: 'formula-unit' } });
      data(await alex.put(`/api/v1/use-cases/${id}/activity/2026-12`, { uses: 10, activeUsers: 2, costMicros: 5_000_000, note: formula }));
      data(await alex.post(`/api/v1/use-cases/${id}/pause`, { reason: formula }));
    }
    let seen = 0;
    for (const view of DASHBOARD_ROLES) {
      const res = await s.h.handle({ method: 'GET', path: '/api/v1/metrics-export', query: { dashboard: view }, headers: { [WORKSPACE_HEADER]: s.ws }, claims: s.h.claimsFor('alex') });
      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toBe('text/csv; charset=utf-8');
      expect(res.headers['content-disposition']).toMatch(/^attachment; filename="ai-register-[a-z]+-\d{4}-\d{2}-\d{4}-\d{2}\.csv"$/);
      expect(res.headers['x-content-type-options']).toBe('nosniff');
      const cells = parseCsv(res.body).flat();
      expect(cells.filter(runsAsFormula), view).toEqual([]);
      seen += cells.filter((c) => c.startsWith("'") && FORMULAS.concat('=SUM(1+1)').includes(c.slice(1))).length;
    }
    // The formulas did reach the exports, as text.
    expect(seen).toBeGreaterThan(0);

    const audit = await s.h.handle({ method: 'GET', path: '/api/v1/audit-export', query: {}, headers: { [WORKSPACE_HEADER]: s.ws }, claims: s.h.claimsFor('alex') });
    expect(audit.status).toBe(200);
    expect(audit.headers['content-type']).toBe('text/csv; charset=utf-8');
    expect(audit.headers['content-disposition']).toBe('attachment; filename="ai-register-audit.csv"');
    const rows = parseCsv(audit.body);
    expect(rows.flat().filter(runsAsFormula)).toEqual([]);
    const reasons = rows.map((r) => r[8]);
    for (const formula of FORMULAS) expect(reasons, formula).toContain(`'${formula}`);
    // Every row has the same number of cells: a quote or comma in a reason did not split it.
    expect(new Set(rows.map((r) => r.length))).toEqual(new Set([12]));
  });

  it('serve a card with HTML in it as a Markdown download, never as a page', async () => {
    const s = await scene();
    const notes = '<script>alert(1)</script>\n\n<img src=x onerror=alert(1)>';
    data(await s.as('alex').post('/api/v1/use-cases', { card: sampleCard({ name: '<b>Bold</b> idea', id: 'bold-idea', purpose: '<iframe src="//example.org"></iframe>' }), notes }), 201);
    const res = await s.h.handle({ method: 'GET', path: '/api/v1/use-cases/bold-idea/card', query: {}, headers: { [WORKSPACE_HEADER]: s.ws }, claims: s.h.claimsFor('sam') });
    expect(res.status).toBe(200);
    expect(res.body).toContain('<script>alert(1)</script>'); // kept as written: it is the owner's text
    expect(res.headers['content-type']).toBe('text/markdown; charset=utf-8');
    expect(res.headers['content-disposition']).toBe('attachment; filename="bold-idea.md"');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['cache-control']).toBe('no-store');
    // Everywhere else it travels as JSON.
    const detail = await s.h.handle({ method: 'GET', path: '/api/v1/use-cases/bold-idea', query: {}, headers: { [WORKSPACE_HEADER]: s.ws }, claims: s.h.claimsFor('sam') });
    expect(detail.headers['content-type']).toBe('application/json; charset=utf-8');
    expect(detail.headers['x-content-type-options']).toBe('nosniff');
    expect(JSON.parse(detail.body).data.notes).toBe(notes);
  });

  it('send every answer, refusals included, with no-store and nosniff', async () => {
    const s = await scene();
    for (const r of ROUTES) {
      for (const claims of [undefined, s.h.claimsFor('vic'), s.h.claimsFor('olive')]) {
        const res = await send(s, r, { claims, workspace: s.ws });
        expect(res.headers['x-content-type-options'], routeKey(r)).toBe('nosniff');
        expect(res.headers['cache-control'], routeKey(r)).toBe('no-store');
        expect(res.headers['content-type'], routeKey(r)).toMatch(/^(application\/json|text\/csv|text\/markdown); charset=utf-8$/);
      }
    }
  });
});

describe('the API that is served is the API that is described', () => {
  it('has a handler for every route in the table and no handler for anything else', () => {
    expect(Object.keys(handlers).sort()).toEqual(ROUTES.map(routeKey).sort());
  });

  it('serves only versioned API paths, each either for an account or for one workspace', () => {
    for (const r of ROUTES) {
      expect(r.path.startsWith('/api/v1/'), r.path).toBe(true);
      expect(['account', 'workspace'], r.path).toContain(r.scope);
    }
    // The routes anyone signed in can reach without a workspace are these and no others.
    expect(ACCOUNT_ROUTES.map(routeKey).sort()).toEqual(['GET /api/v1/me', 'POST /api/v1/invitations/{id}/accept', 'POST /api/v1/invitations/{id}/decline', 'POST /api/v1/workspaces']);
  });
});
