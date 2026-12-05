// SPDX-License-Identifier: Apache-2.0
// The route table is the one list every component follows. These are the properties it must always have.
import { describe, expect, it } from 'vitest';
import { DEMO_ROUTES, DEMO_ROLES } from '../src/demo';
import { ROUTES, routeKey } from '../src/routes';
import { BUILTIN_ROLES, DASHBOARD_ROLES, FOUNDER_ROLES, PERMISSIONS, ROLE_DEFINITIONS, type Permission } from '../src/vocabulary';

/**
 * Workspace routes any member may call. Three of them check a permission themselves, because which one depends
 * on what is asked for (the executive view named in the path or query).
 */
const OPEN_TO_EVERY_MEMBER = [
  'GET /api/v1/workspace',
  'GET /api/v1/members',
  'GET /api/v1/dashboards/{role}',
  'GET /api/v1/metrics/{metric}',
  'GET /api/v1/metrics-export',
];

const shape = (path: string) => path.replace(/\{\w+\}/g, '{}');

describe('the route table', () => {
  it('has no route twice, by name or by shape', () => {
    const keys = ROUTES.map(routeKey);
    expect(new Set(keys).size).toBe(keys.length);
    // `/x/{id}` and `/x/{name}` would be the same route to a client.
    const shapes = ROUTES.map((r) => `${r.method} ${shape(r.path)}`);
    expect(new Set(shapes).size).toBe(shapes.length);
    expect(routeKey({ method: 'GET', path: '/api/v1/me' })).toBe('GET /api/v1/me');
  });

  it('no fixed path could also be read as another route’s parameter', () => {
    for (const a of ROUTES) {
      for (const b of ROUTES) {
        if (a === b || a.method !== b.method) continue;
        const regex = new RegExp(`^${b.path.replace(/\{\w+\}/g, '[^/]+')}$`);
        expect(regex.test(a.path) && a.path !== b.path, `${a.method} ${a.path} also matches ${b.path}`).toBe(false);
      }
    }
  });

  it('every path is under /api/v1, lower case, with named parameters used once', () => {
    for (const r of ROUTES) {
      expect(r.path, r.path).toMatch(/^\/api\/v1(\/([a-z][a-z-]*|\{[a-zA-Z]+\}))+$/);
      const params = [...r.path.matchAll(/\{(\w+)\}/g)].map((m) => m[1]);
      expect(new Set(params).size, r.path).toBe(params.length);
      expect(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']).toContain(r.method);
      expect(r.summary.length, r.path).toBeGreaterThan(5);
      expect(['account', 'workspace']).toContain(r.scope);
    }
  });

  it('every workspace route names a permission that exists, except the ones open to every member', () => {
    const open = ROUTES.filter((r) => r.scope === 'workspace' && r.permission === undefined).map(routeKey);
    expect(open.sort()).toEqual([...OPEN_TO_EVERY_MEMBER].sort());
    for (const r of ROUTES.filter((x) => x.scope === 'workspace' && x.permission !== undefined)) {
      expect(PERMISSIONS, routeKey(r)).toContain(r.permission);
    }
    // Nothing that changes data is open to every member.
    for (const key of OPEN_TO_EVERY_MEMBER) expect(key.startsWith('GET ')).toBe(true);
  });

  it('account routes carry no permission: they act only on the signed-in person', () => {
    const account = ROUTES.filter((r) => r.scope === 'account');
    expect(account.map(routeKey)).toEqual(['GET /api/v1/me', 'POST /api/v1/workspaces', 'POST /api/v1/invitations/{id}/accept', 'POST /api/v1/invitations/{id}/decline']);
    for (const r of account) expect(r.permission, routeKey(r)).toBeUndefined();
  });

  it('every route can answer 401; every workspace route can answer 403; each has one success status', () => {
    for (const r of ROUTES) {
      expect(r.responses, routeKey(r)).toContain(401);
      if (r.scope === 'workspace') expect(r.responses, routeKey(r)).toContain(403);
      const success = r.responses.filter((s) => s < 300);
      expect(success, routeKey(r)).toHaveLength(1);
      expect(new Set(r.responses).size, routeKey(r)).toBe(r.responses.length);
      for (const s of r.responses) expect([200, 201, 401, 403, 404, 409, 422]).toContain(s);
      // A route that reads a body, a path parameter that is validated, or a query can refuse it.
      if (r.method === 'PUT') expect(r.responses, routeKey(r)).toContain(422);
      if (r.path.includes('{id}')) expect(r.responses, routeKey(r)).toContain(404);
    }
  });

  it('every permission is used: by a route, or by the view it names', () => {
    const onRoutes = new Set(ROUTES.map((r) => r.permission).filter(Boolean));
    const viaHandler = DASHBOARD_ROLES.map((r) => `dashboards.${r}`);
    for (const p of PERMISSIONS) expect(onRoutes.has(p) || viaHandler.includes(p), p).toBe(true);
    for (const p of viaHandler) expect(PERMISSIONS).toContain(p);
  });

  it('deleting needs an administrator, and reading needs no more than a read permission (the benefit queue is Finance’s)', () => {
    // Removing the link to an AWS agent deletes nothing: it is for whoever manages those links (administrator and IT lead).
    for (const r of ROUTES.filter((x) => x.method === 'DELETE')) expect(r.path.endsWith('/aws-agent') ? ['agents.manage'] : ['members.admin', 'workspace.admin'], routeKey(r)).toContain(r.permission);
    const readPermissions = ROUTES.filter((x) => x.method === 'GET' && x.permission).map((r) => `${routeKey(r)}: ${r.permission}`);
    const unusual = readPermissions.filter((line) => !/: (usecases\.read|audit\.read)$/.test(line));
    expect(unusual.sort()).toEqual(['GET /api/v1/aws-agents: agents.read', 'GET /api/v1/benefits: benefits.validate', 'GET /api/v1/invitations: members.admin', 'GET /api/v1/workspace/export: workspace.admin']);
  });
});

describe('roles and permissions', () => {
  const held = (role: (typeof BUILTIN_ROLES)[number]): Permission[] => [...ROLE_DEFINITIONS[role].permissions, ...(ROLE_DEFINITIONS[role].ownedPermissions ?? [])];

  it('there is a definition for each role, and each grants only permissions that exist', () => {
    expect(Object.keys(ROLE_DEFINITIONS).sort()).toEqual([...BUILTIN_ROLES].sort());
    for (const role of BUILTIN_ROLES) {
      const def = ROLE_DEFINITIONS[role];
      expect(def.label.length, role).toBeGreaterThan(2);
      expect(def.description.length, role).toBeGreaterThan(10);
      for (const p of held(role)) expect(PERMISSIONS, `${role}: ${p}`).toContain(p);
      expect(new Set(def.permissions).size, role).toBe(def.permissions.length);
      // A permission is held everywhere or only for owned use cases, not both.
      for (const p of def.ownedPermissions ?? []) expect(def.permissions, `${role}: ${p}`).not.toContain(p);
      expect(def.permissions, role).toContain('usecases.read');
    }
    expect(new Set(BUILTIN_ROLES.map((r) => ROLE_DEFINITIONS[r].label)).size).toBe(BUILTIN_ROLES.length);
    expect(new Set(PERMISSIONS).size).toBe(PERMISSIONS.length);
  });

  it('every permission is held by some role', () => {
    const all = new Set(BUILTIN_ROLES.flatMap(held));
    expect([...all].sort()).toEqual([...PERMISSIONS].sort());
  });

  it('each executive view belongs to exactly the role it is named after', () => {
    for (const view of DASHBOARD_ROLES) {
      const holders = BUILTIN_ROLES.filter((r) => held(r).includes(`dashboards.${view}`));
      expect(holders, view).toEqual([view]);
    }
  });

  it('only the owner role holds permissions limited to owned use cases', () => {
    expect(BUILTIN_ROLES.filter((r) => ROLE_DEFINITIONS[r].ownedPermissions?.length)).toEqual(['owner']);
  });

  it('whoever creates a workspace starts with every role, so someone trying it alone can do everything', () => {
    expect([...FOUNDER_ROLES].sort()).toEqual([...BUILTIN_ROLES].sort());
    const founder = new Set(FOUNDER_ROLES.flatMap((r) => [...ROLE_DEFINITIONS[r].permissions, ...(ROLE_DEFINITIONS[r].ownedPermissions ?? [])]));
    expect(PERMISSIONS.filter((p) => !founder.has(p))).toEqual([]);
    // Entering benefits stays tied to being the named owner, for the founder as for anyone.
    const anywhere = new Set(FOUNDER_ROLES.flatMap((r) => [...ROLE_DEFINITIONS[r].permissions]));
    expect(PERMISSIONS.filter((p) => !anywhere.has(p))).toEqual(['benefits.write']);
  });

  it('the administrator manages people and the workspace, and does not approve, validate or set rules', () => {
    const admin = ROLE_DEFINITIONS.administrator.permissions;
    for (const p of ['approvals.decide', 'benefits.validate', 'benefits.write', 'rules.write', 'budgets.write'] as const) expect(admin).not.toContain(p);
    expect(admin).toEqual(expect.arrayContaining(['members.admin', 'workspace.admin', 'organisation.write']));
    // Nobody else can manage people or delete the workspace.
    for (const role of BUILTIN_ROLES.filter((r) => r !== 'administrator')) {
      expect(held(role), role).not.toContain('members.admin');
      expect(held(role), role).not.toContain('workspace.admin');
    }
  });
});

describe('the demo routes', () => {
  it('are not in the route table and live under their own prefix', () => {
    const product = new Set(ROUTES.map((r) => r.path));
    for (const d of DEMO_ROUTES) {
      expect(d.path).toMatch(/^\/demo\/v1\//);
      expect(product.has(d.path)).toBe(false);
    }
    for (const r of ROUTES) expect(r.path.startsWith('/demo')).toBe(false);
    const keys = DEMO_ROUTES.map((d) => `${d.method} ${d.path}`);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('every change needs the CSRF token, except starting a session (there is none yet)', () => {
    for (const d of DEMO_ROUTES) {
      const starts = d.method === 'POST' && d.path === '/demo/v1/session';
      expect(d.csrf, `${d.method} ${d.path}`).toBe(d.method !== 'GET' && !starts);
    }
  });

  it('offer one fictional person for each role', () => {
    expect([...DEMO_ROLES].sort()).toEqual([...BUILTIN_ROLES].sort());
  });
});
