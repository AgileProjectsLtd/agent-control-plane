// SPDX-License-Identifier: Apache-2.0
// Who may do what: each role's permissions as the API applies them, and the permissions an owner holds only for
// the use cases that name their verified email address.
import { describe, expect, it } from 'vitest';
import { DASHBOARD_ROLES, PERMISSIONS, ROLE_DEFINITIONS, type BuiltinRole, type Permission } from '@acp/contracts';
import { can, hasRole, principalFor, require as requirePermission, requireOrNotFound } from '../src/rbac';
import { PEOPLE, benefitBody, card, detail, live, ok, organisation, pathOf, refused, register, requestApproval, tick, type Org } from './domain-fixtures';

/**
 * The people (each holding the one role they are named after) who hold each permission. Written out here rather
 * than derived, so a change to a role shows up as a failing test. The administrator holds every permission but
 * the one to sign an approval, which belongs to the roles an approval waits for.
 */
const HOLDERS: Record<Permission, string[]> = {
  'usecases.read': ['admin', 'ceo', 'cfo', 'cto', 'compliance', 'owner'],
  'usecases.write': ['admin', 'cto', 'owner'],
  'usecases.assess': ['admin', 'cto', 'compliance'],
  'usecases.golive': ['admin', 'cto', 'owner'],
  'usecases.pause': ['admin', 'cto', 'compliance', 'owner'],
  'usecases.retire': ['admin', 'cto'],
  'approvals.decide': ['ceo', 'cfo', 'cto', 'compliance'],
  'activity.write': ['admin', 'cfo', 'cto', 'owner'],
  'benefits.write': ['admin', 'owner'],
  'benefits.validate': ['admin', 'cfo'],
  'budgets.write': ['admin', 'cfo'],
  'rules.write': ['admin', 'compliance'],
  'organisation.write': ['admin'],
  'audit.read': ['admin', 'cto', 'compliance'],
  'dashboards.ceo': ['admin', 'ceo'],
  'dashboards.cfo': ['admin', 'cfo'],
  'dashboards.cto': ['admin', 'cto'],
  'dashboards.compliance': ['admin', 'compliance'],
  'members.admin': ['admin'],
  'workspace.admin': ['admin'],
  'agents.read': ['admin', 'cto'],
  'agents.manage': ['admin', 'cto'],
};
/** Held by an owner only for use cases that name them. */
const OWNED_ONLY: Permission[] = ['usecases.write', 'usecases.golive', 'usecases.pause', 'activity.write', 'benefits.write'];
const EVERYONE = ['admin', 'ceo', 'cfo', 'cto', 'compliance', 'owner'];

/**
 * One request per permission that changes nothing: a route guarded by the permission, aimed at something that
 * does not exist where the route would otherwise act. Without the permission the answer is 403 before any lookup.
 */
const PROBES: Record<Permission, { method: 'get' | 'post' | 'put'; path: string; body?: unknown }> = {
  'usecases.read': { method: 'get', path: '/api/v1/use-cases' },
  'usecases.write': { method: 'put', path: '/api/v1/use-cases/nothing-here', body: { card: {}, expectedRevision: 1 } },
  'usecases.assess': { method: 'post', path: '/api/v1/use-cases/nothing-here/assess' },
  'usecases.golive': { method: 'post', path: '/api/v1/use-cases/nothing-here/go-live' },
  'usecases.pause': { method: 'post', path: '/api/v1/use-cases/nothing-here/pause', body: { reason: 'probe' } },
  'usecases.retire': { method: 'post', path: '/api/v1/use-cases/nothing-here/retire' },
  'approvals.decide': { method: 'post', path: '/api/v1/approvals/apr_nothing/decide', body: { decision: 'approve' } },
  'activity.write': { method: 'put', path: '/api/v1/use-cases/nothing-here/activity/2026-11', body: { uses: 1 } },
  'benefits.write': { method: 'post', path: '/api/v1/use-cases/nothing-here/benefits', body: {} },
  'benefits.validate': { method: 'get', path: '/api/v1/benefits' },
  'budgets.write': { method: 'put', path: '/api/v1/budgets', body: { expectedRevision: 999 } },
  'rules.write': { method: 'put', path: '/api/v1/rules', body: { rules: [], expectedRevision: 999 } },
  'organisation.write': { method: 'put', path: '/api/v1/organisation', body: { expectedRevision: 999 } },
  'audit.read': { method: 'get', path: '/api/v1/audit' },
  'dashboards.ceo': { method: 'get', path: '/api/v1/dashboards/ceo' },
  'dashboards.cfo': { method: 'get', path: '/api/v1/dashboards/cfo' },
  'dashboards.cto': { method: 'get', path: '/api/v1/dashboards/cto' },
  'dashboards.compliance': { method: 'get', path: '/api/v1/dashboards/compliance' },
  'members.admin': { method: 'get', path: '/api/v1/invitations' },
  'workspace.admin': { method: 'get', path: '/api/v1/workspace/export' },
  'agents.read': { method: 'get', path: '/api/v1/aws-agents' },
  // No connection in this organisation: the holder is told there is none (404); everyone else is refused first.
  'agents.manage': { method: 'post', path: '/api/v1/aws-agents/refresh' },
};

describe('roles', () => {
  it('the table in this test is the one the product uses', () => {
    expect(Object.keys(HOLDERS).sort()).toEqual([...PERMISSIONS].sort());
    const roleOf = (person: string) => PEOPLE[person]![0]!;
    for (const permission of PERMISSIONS) {
      const holders = EVERYONE.filter((person) => {
        const def = ROLE_DEFINITIONS[roleOf(person)];
        return def.permissions.includes(permission) || (def.ownedPermissions ?? []).includes(permission);
      });
      expect(holders.sort(), permission).toEqual([...HOLDERS[permission]].sort());
    }
    expect([...(ROLE_DEFINITIONS.owner.ownedPermissions ?? [])].sort()).toEqual([...OWNED_ONLY].sort());
    for (const role of Object.keys(ROLE_DEFINITIONS) as BuiltinRole[]) {
      if (role !== 'owner') expect(ROLE_DEFINITIONS[role].ownedPermissions, role).toBeUndefined();
    }
  });

  for (const permission of PERMISSIONS) {
    it(`${permission}: held by ${HOLDERS[permission].join(', ')} and nobody else`, async () => {
      const org = await organisation();
      const probe = PROBES[permission];
      for (const person of EVERYONE) {
        const r = await org.as(person)[probe.method](probe.path, probe.body);
        if (HOLDERS[permission].includes(person)) {
          expect(r.status, `${person}: ${r.text}`).not.toBe(403);
          expect(r.status, `${person}: ${r.text}`).not.toBe(401);
        } else {
          const e = refused(r, 403, 'forbidden');
          expect(e.message, person).toBe(`missing permission ${permission}`);
        }
      }
      // The probes change nothing.
      expect(ok(await org.as('cto').get('/api/v1/use-cases'))).toEqual([]);
      expect((await org.actions()).filter((a) => !/^(workspace|invitation|settings)\./.test(a))).toEqual([]);
    });
  }

  it('tells each person the roles and permissions they hold', async () => {
    const org = await organisation();
    for (const person of EVERYONE) {
      const me = ok(await org.as(person).get('/api/v1/me')).workspace;
      expect(me.roles, person).toEqual(PEOPLE[person]);
      expect(me.permissions, person).toEqual(PERMISSIONS.filter((p) => HOLDERS[p].includes(person)).sort());
    }
    const founder = ok(await org.as('founder').get('/api/v1/me')).workspace;
    expect(founder.roles.sort()).toEqual(['administrator', 'ceo', 'cfo', 'compliance', 'cto', 'owner']);
    // Every role, the owner's included: benefits can be entered for use cases that name the founder.
    expect(founder.permissions).toEqual([...PERMISSIONS].sort());
  });

  it('each executive view is for its own role and the administrator, and the drill-down for anyone with a view', async () => {
    const org = await organisation();
    for (const role of DASHBOARD_ROLES) {
      for (const person of EVERYONE) {
        const r = await org.as(person).get(`/api/v1/dashboards/${role}`);
        expect(r.status, `${person} → ${role}`).toBe(person === role || person === 'admin' ? 200 : 403);
        const csv = await org.as(person).get(`/api/v1/metrics-export?dashboard=${role}`);
        expect(csv.status, `${person} → ${role} csv`).toBe(person === role || person === 'admin' ? 200 : 403);
      }
    }
    for (const person of EVERYONE) {
      const r = await org.as(person).get('/api/v1/metrics/ai_cost');
      expect(r.status, person).toBe((DASHBOARD_ROLES as readonly string[]).includes(person) || person === 'admin' ? 200 : 403);
    }
    expect(refused(await org.as('owner').get('/api/v1/metrics/ai_cost'), 403, 'forbidden').message).toBe('one of the executive views is needed to see metrics');
    refused(await org.as('ceo').get('/api/v1/dashboards/board'), 404, 'not_found');
  });
});

describe('what an owner may do', () => {
  /** Two live, approved use cases: one names `owner`, the other names `other-owner`. */
  async function two(): Promise<{ org: Org; mine: string; theirs: string }> {
    const org = await organisation();
    const mine = await live(org, { name: 'Mine' });
    const theirs = await register(org, { name: 'Theirs', ownerEmail: 'other-owner@example.org', ownerName: 'Otto Other' }, { alreadyInUse: true });
    return { org, mine: mine.useCaseId, theirs: theirs.useCaseId };
  }

  it('reads every use case', async () => {
    const { org, mine, theirs } = await two();
    for (const id of [mine, theirs]) {
      for (const rest of ['', '/card', '/approvals', '/activity', '/benefits']) expect((await org.as('owner').get(pathOf(id, rest))).status, `${id}${rest}`).toBe(200);
    }
    expect(ok(await org.as('owner').get('/api/v1/approvals'))).toHaveLength(1);
    expect((await org.as('owner').get('/api/v1/rules')).status).toBe(200);
    expect((await org.as('owner').get('/api/v1/budgets')).status).toBe(200);
    expect((await org.as('owner').get('/api/v1/activity')).status).toBe(200);
    expect((await org.as('owner').get('/api/v1/members')).status).toBe(200);
    expect((await org.as('owner').get('/api/v1/workspace')).status).toBe(200);
  });

  it('changes, pauses, resumes, confirms, records figures and claims benefits only for the use case that names them', async () => {
    const { org, mine, theirs } = await two();
    const attempts = (id: string, revision: number): Array<[string, () => Promise<{ status: number; text: string; body: any }>]> => [
      ['change the card', () => org.as('owner').put(pathOf(id), { card: card({ name: id === mine ? 'Mine' : 'Theirs', purpose: 'Changed by an owner.', ...(id === theirs ? { ownerEmail: 'other-owner@example.org' } : {}) }), expectedRevision: revision })],
      ['confirm the entry', () => org.as('owner').post(pathOf(id, '/review'))],
      ['record figures', () => org.as('owner').put(pathOf(id, '/activity/2026-11'), { uses: 10, costMicros: 1_000_000 })],
      ['claim a benefit', () => org.as('owner').post(pathOf(id, '/benefits'), benefitBody(`ref-${id}`))],
      ['pause', () => org.as('owner').post(pathOf(id, '/pause'), { reason: 'Holiday cover' })],
      ['resume', () => org.as('owner').post(pathOf(id, '/resume'))],
      ['go live', () => org.as('owner').post(pathOf(id, '/go-live'))],
      ['ask for approval', () => org.as('owner').post(pathOf(id, '/approvals'), {})],
    ];
    for (const [what, attempt] of attempts(theirs, 1)) {
      const e = refused(await attempt(), 403, 'forbidden');
      expect(e.message, what).toMatch(/^missing permission /);
    }
    const before = await detail(org, theirs);
    expect(before).toMatchObject({ state: 'live', revision: 1, purpose: 'Drafts the weekly roster for a manager to check.' });
    expect(ok(await org.as('cto').get(pathOf(theirs, '/activity')))).toEqual([]);
    expect(ok(await org.as('cto').get(pathOf(theirs, '/benefits')))).toEqual([]);

    tick(org); // the new approval request below is later than the one already decided
    const current = await detail(org, mine);
    for (const [what, attempt] of attempts(mine, current.revision)) {
      const r = await attempt();
      expect([200, 201], `${what}: ${r.text}`).toContain(r.status);
    }
    expect(await detail(org, mine)).toMatchObject({ state: 'live', purpose: 'Changed by an owner.', approval: 'pending' });
  });

  it('never assesses or retires, even their own', async () => {
    const { org, mine } = await two();
    expect(refused(await org.as('owner').post(pathOf(mine, '/retire')), 403, 'forbidden').message).toBe('missing permission usecases.retire');
    const idea = await register(org, { name: 'My idea' }, { by: 'owner' });
    expect(refused(await org.as('owner').post(pathOf(idea.useCaseId, '/assess')), 403, 'forbidden').message).toBe('missing permission usecases.assess');
  });

  it('proposes a use case only when it names them as the owner', async () => {
    const org = await organisation();
    const mine = ok(await org.as('owner').post('/api/v1/use-cases', { card: card({ name: 'Visit notes helper' }) }), 201);
    expect(mine).toMatchObject({ state: 'idea', ownerEmail: 'owner@example.org' });
    expect((await org.audit({ useCaseId: mine.useCaseId }))[0]).toMatchObject({ action: 'useCase.register', actor: { id: 'owner' } });
    // Their address in another case is still their address.
    ok(await org.as('owner').post('/api/v1/use-cases', { card: card({ name: 'Second helper', ownerEmail: ' OWNER@Example.org ' }) }), 201);
    for (const ownerEmail of ['other-owner@example.org', undefined, '', 'owner@example.org.evil.example']) {
      const e = refused(await org.as('owner').post('/api/v1/use-cases', { card: card({ name: 'For someone else', ownerEmail }) }), 403, 'forbidden');
      expect(e.message).toBe('name yourself as the owner to propose a use case');
    }
    refused(await org.as('owner').post('/api/v1/use-cases', { card: 'owner@example.org' }), 403, 'forbidden');
    // Nor as already in use on someone else's behalf.
    refused(await org.as('owner').post('/api/v1/use-cases', { card: card({ ownerEmail: 'cto@example.org' }), alreadyInUse: true }), 403, 'forbidden');
    expect(ok(await org.as('cto').get('/api/v1/use-cases')).map((u: { useCaseId: string }) => u.useCaseId)).toEqual(['second-helper', 'visit-notes-helper']);
  });

  it('cannot hand their own use case to someone else and keep editing it', async () => {
    const org = await organisation();
    const u = await register(org, {}, { by: 'owner' });
    const handed = ok(await org.as('owner').put(pathOf(u.useCaseId), { card: card({ ownerEmail: 'other-owner@example.org' }), expectedRevision: 1 }));
    expect(handed.ownerEmail).toBe('other-owner@example.org');
    refused(await org.as('owner').put(pathOf(u.useCaseId), { card: card(), expectedRevision: 2 }), 403, 'forbidden');
    expect((await org.as('other-owner').put(pathOf(u.useCaseId), { card: card({ ownerEmail: 'other-owner@example.org', risk: 'medium' }), expectedRevision: 2 })).status).toBe(200);
  });

  it('is matched on the address the sign-in service verified, not on what a card or a name says', async () => {
    const org = await organisation();
    // Someone whose user name is another person's address gains nothing by it.
    org.w.person('owner@example.org', { email: 'impostor@example.org' });
    await org.w.join(org.workspaceId, 'founder', 'owner@example.org', ['owner']);
    const u = await register(org);
    refused(await org.as('owner@example.org').put(pathOf(u.useCaseId), { card: card(), expectedRevision: 1 }), 403, 'forbidden');
    refused(await org.as('owner@example.org').post('/api/v1/use-cases', { card: card({ name: 'Borrowed name' }) }), 403, 'forbidden');
    expect((await org.as('owner@example.org').post('/api/v1/use-cases', { card: card({ name: 'Own name', ownerEmail: 'impostor@example.org' }) })).status).toBe(201);
  });

  it('holds the owner permissions for a use case with no owner only through another role', async () => {
    const org = await organisation();
    const u = await register(org, { ownerEmail: undefined, ownerName: undefined }, { alreadyInUse: true });
    refused(await org.as('owner').post(pathOf(u.useCaseId, '/pause'), { reason: 'Nobody owns this' }), 403, 'forbidden');
    expect((await org.as('compliance').post(pathOf(u.useCaseId, '/pause'), { reason: 'Nobody owns this' })).status).toBe(200);
  });
});

describe('approvals follow the same rules', () => {
  it('only the roles that can decide reach a request; an owner or administrator never signs', async () => {
    const org = await organisation();
    const u = await register(org);
    ok(await org.as('cto').post(pathOf(u.useCaseId, '/assess')));
    const request = await requestApproval(org, u.useCaseId);
    for (const person of ['owner', 'other-owner', 'admin']) {
      const e = refused(await org.as(person).post(`/api/v1/approvals/${request.approvalId}/decide`, { decision: 'approve' }), 403, 'forbidden');
      expect(e.message).toBe('missing permission approvals.decide');
    }
    expect((await detail(org, u.useCaseId)).approval).toBe('pending');
  });
});

describe('permission checks in code', () => {
  const owner = principalFor({ userId: 'u1', email: 'Olive@Example.org' }, ['owner']);
  const keeper = principalFor({ userId: 'u2', email: 'ivan@example.org' }, ['cto', 'cto', 'owner']);

  it('builds a principal from roles, ignoring duplicates and unknown roles', () => {
    expect(owner).toMatchObject({ kind: 'human', userId: 'u1', email: 'olive@example.org', roles: ['owner'] });
    expect(owner.grants.map((g) => [g.role, g.ownedOnly])).toEqual([['owner', false], ['owner', true]]);
    expect(keeper.roles).toEqual(['cto', 'owner']);
    const stranger = principalFor({ userId: 'u3' }, ['janitor' as BuiltinRole]);
    expect(stranger.roles).toEqual([]);
    expect(stranger.permissions.size).toBe(0);
    expect(hasRole(keeper, 'cto')).toBe(true);
    expect(hasRole(owner, 'cto')).toBe(false);
  });

  it('without a resource answers whether the permission is held at all; with one applies ownership', () => {
    expect(can(owner, 'usecases.write')).toBe(true);
    expect(can(owner, 'usecases.retire')).toBe(false);
    expect(can(owner, 'usecases.write', { ownerEmail: 'olive@example.org' })).toBe(true);
    expect(can(owner, 'usecases.write', { ownerEmail: 'OLIVE@EXAMPLE.ORG' })).toBe(true);
    expect(can(owner, 'usecases.write', { ownerEmail: 'someone@example.org' })).toBe(false);
    expect(can(owner, 'usecases.write', {})).toBe(false);
    expect(can(owner, 'usecases.read', {})).toBe(true);
    // A role that holds the permission outright is not narrowed by also being an owner.
    expect(can(keeper, 'usecases.write', { ownerEmail: 'someone@example.org' })).toBe(true);
    // An owner with no verified address owns nothing.
    const unverified = principalFor({ userId: 'u4' }, ['owner']);
    expect(can(unverified, 'usecases.write', { ownerEmail: undefined })).toBe(false);
    expect(can(unverified, 'usecases.write', { ownerEmail: '' })).toBe(false);
  });

  it('refuses with 403, or 404 where existence should not be revealed', () => {
    expect(() => requirePermission(owner, 'usecases.write', { ownerEmail: 'someone@example.org' })).toThrow(expect.objectContaining({ code: 'forbidden', status: 403, message: 'missing permission usecases.write' }));
    expect(() => requirePermission(owner, 'usecases.write', { ownerEmail: 'olive@example.org' })).not.toThrow();
    expect(() => requireOrNotFound(owner, 'usecases.write', { ownerEmail: 'someone@example.org' }, 'use case')).toThrow(expect.objectContaining({ code: 'not_found', status: 404, message: 'use case not found' }));
    expect(() => requireOrNotFound(owner, 'usecases.read', {})).not.toThrow();
  });
});
