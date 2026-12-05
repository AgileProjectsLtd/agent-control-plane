// SPDX-License-Identifier: Apache-2.0
// Demo entry point (separate from the production router and only deployed in an explicitly enabled demo
// installation). The session cookie decides, on EVERY request, which visitor this is and which fictional person
// they are acting as. Each visitor has a private slice of storage holding a copy of the same made-up workspace;
// the real product API (`/api/v1`: same router, handlers, permissions and services) runs inside that slice.
// `/demo/v1` holds the session routes. A few product routes make no sense for an anonymous visitor and are refused.
import { DEMO_BANNER, DEMO_COOKIE, DEMO_CSRF_HEADER, DEMO_LIMITS, DEMO_ROLES, DEMO_ROUTES, ROLE_DEFINITIONS, WORKSPACE_HEADER, routeKey, type DemoRole, type DemoSessionView } from '@acp/contracts';
import { AcpError, asClientError, audit, createRouter, errorResponse, forbidden, handlers, hostedTenancy, invalid, matchRoute, notFound, type AppContext, type HttpResponse } from '@acp/core';
import { buildBaseline, cloneBaseline, type Baseline } from './baseline';
import { personaId, type DemoContent } from './content';
import { DemoSessions, type SessionRecord, type WorkspaceRecord } from './session';
import type { DemoAppOptions, DemoHttpRequest, DemoHttpResponse } from './types';
import { claimsFor, visitorContext } from './workspace';

const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const BASE_HEADERS = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' };

const PEOPLE_FIXED = 'Not available in the demo: its people are fixed, one for each role. Use the role switcher to act as someone else.';
/**
 * Product routes the demo refuses, with what a visitor is told. Everything else behaves as in the product,
 * inside the visitor's own copy of the workspace.
 */
export const DEMO_REFUSED: Readonly<Record<string, string>> = {
  'POST /api/v1/workspaces': 'Not available in the demo: a demo has one workspace. Install the register in your own AWS account to set up your organisation.',
  'DELETE /api/v1/workspace': 'Not available in the demo. Use "Start fresh" to put the demo back as it was.',
  'POST /api/v1/invitations': 'Not available in the demo: nobody can be invited to it. Install the register in your own AWS account to invite your colleagues.',
  'DELETE /api/v1/invitations/{id}': PEOPLE_FIXED,
  'POST /api/v1/invitations/{id}/accept': PEOPLE_FIXED,
  'POST /api/v1/invitations/{id}/decline': PEOPLE_FIXED,
  'PUT /api/v1/members/{userId}': PEOPLE_FIXED,
  'DELETE /api/v1/members/{userId}': PEOPLE_FIXED,
};

export interface DemoApp {
  handle(req: DemoHttpRequest): Promise<DemoHttpResponse>;
  /** For tests and warm-up. */
  baseline(): Promise<Baseline>;
}

function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (header ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}

const json = (status: number, body: unknown, cookies: string[] = []): DemoHttpResponse => ({ status, headers: { ...BASE_HEADERS }, cookies, body: JSON.stringify(body) });
const fromCore = (r: HttpResponse, cookies: string[] = []): DemoHttpResponse => ({ status: r.status, headers: { ...r.headers, 'cache-control': 'no-store' }, cookies, body: r.body });
const fail = (e: AcpError, requestId: string) => fromCore(errorResponse(e, requestId));

/** Cookie path for path-prefix hosting (e.g. '/demo'); '/' by default. Rejects anything that could inject attributes. */
export function normaliseCookiePath(path: string | undefined): string {
  if (path === undefined || path === '') return '/';
  if (!/^\/[A-Za-z0-9/_-]*$/.test(path)) throw new Error('cookiePath must match ^/[A-Za-z0-9/_-]*$');
  return path;
}

export function createDemoApp(opts: DemoAppOptions & { content: DemoContent }): DemoApp {
  const limits = { ...DEMO_LIMITS, ...opts.limits };
  const now = opts.now ?? (() => new Date());
  const sessions = new DemoSessions(opts.store, limits, now);
  const people = opts.content.people;
  const cookiePath = normaliseCookiePath(opts.cookiePath);
  const tenancy = hostedTenancy();

  // The workspace every visitor starts from. Rebuilt when the UTC day changes, so its monthly figures always end
  // in the current month and "days ago" stays true.
  let built: { day: string; baseline: Promise<Baseline> } | undefined;
  const baseline = (): Promise<Baseline> => {
    const day = now().toISOString().slice(0, 10);
    if (built?.day !== day) {
      const fresh = { day, baseline: buildBaseline(opts.content, opts.release, now()) };
      // A failed build is not kept: the next request tries again.
      fresh.baseline.catch(() => {
        if (built === fresh) built = undefined;
      });
      built = fresh;
    }
    return built.baseline;
  };

  const cookie = (token: string, maxAgeSeconds: number) =>
    `${DEMO_COOKIE}=${token}; Path=${cookiePath}; HttpOnly; SameSite=Strict; Max-Age=${Math.max(0, Math.floor(maxAgeSeconds))}${opts.secureCookies ? '; Secure' : ''}`;
  const clearCookie = () => `${DEMO_COOKIE}=; Path=${cookiePath}; HttpOnly; SameSite=Strict; Max-Age=0${opts.secureCookies ? '; Secure' : ''}`;

  /** The visitor's own slice of storage, seen as an installation of its own. Its contents expire with the workspace. */
  function visitorRoot(ws: WorkspaceRecord): AppContext {
    const ttl = Math.floor(Date.parse(ws.absoluteExpiresAt) / 1000) + 86400;
    return visitorContext({ store: opts.store, blobs: opts.blobs, log: opts.log, workspaceId: ws.workspaceId, generation: ws.generation, ttlEpochSeconds: ttl, people, awsAgents: opts.content.awsAgents, release: opts.release, now });
  }
  const persona = (role: DemoRole) => people.find((p) => p.userId === personaId(role))!;

  async function newWorkspace(generation: number): Promise<WorkspaceRecord> {
    const source = await baseline();
    const ws = await sessions.createWorkspace(generation);
    await cloneBaseline(source, visitorRoot(ws));
    return ws;
  }

  function view(session: SessionRecord, ws: WorkspaceRecord, csrf: string): DemoSessionView {
    const actor = persona(session.role);
    const idle = new Date(Math.min(Date.parse(session.lastActiveAt) + limits.inactivityMinutes * 60_000, Date.parse(ws.absoluteExpiresAt))).toISOString();
    return {
      role: session.role,
      roleLabel: ROLE_DEFINITIONS[session.role].label,
      actor: { userId: actor.userId, displayName: actor.displayName, title: actor.title, email: actor.email },
      workspace: { generation: ws.generation, createdAt: ws.createdAt, expiresAt: ws.absoluteExpiresAt, idleExpiresAt: idle },
      // The workspace is a copy of one built the same UTC day, so its figures end in this month.
      asOf: ws.createdAt,
      csrfToken: csrf,
      release: opts.release,
      banner: DEMO_BANNER,
    };
  }

  type Resolved = NonNullable<Awaited<ReturnType<DemoSessions['resolve']>>>;
  const csrfOk = (resolved: Resolved, req: DemoHttpRequest) => sessions.verifyCsrf(resolved.session, req.headers[DEMO_CSRF_HEADER]);
  const csrfRefused = (requestId: string) => fail(forbidden('missing or invalid CSRF token'), requestId);
  const noSession = (requestId: string) => json(401, { error: { code: 'unauthenticated', message: 'No active demo session. Start a new demo.', requestId, retryable: false } }, [clearCookie()]);
  const demoUnavailable = (requestId: string) => fail(new AcpError('dependency_unavailable', 'The interactive demo is temporarily unavailable.'), requestId);

  async function handleDemo(req: DemoHttpRequest, requestId: string, resolved: Resolved | undefined): Promise<DemoHttpResponse> {
    const route = DEMO_ROUTES.find((r) => r.method === req.method && r.path === req.path);
    if (!route) return fail(notFound('route'), requestId);
    let body: Record<string, unknown> = {};
    if (req.rawBody) {
      if (req.rawBody.length > 4096) return fail(new AcpError('payload_too_large', 'request body too large'), requestId);
      try {
        body = JSON.parse(req.rawBody) as Record<string, unknown>;
      } catch {
        return fail(invalid('request body must be JSON'), requestId);
      }
    }
    if (req.method === 'POST' && req.path === '/demo/v1/session') {
      if (resolved && body.fresh !== true) return json(200, { data: view(resolved.session, resolved.workspace, resolved.csrf) });
      if (resolved && body.fresh === true) {
        if (!csrfOk(resolved, req)) return csrfRefused(requestId);
        return resetWorkspace(resolved);
      }
      // The kill switch has already refused this request in handle(); only GET /session passes it.
      await sessions.admit();
      const ws = await newWorkspace(1);
      const created = await sessions.createSession(ws, 'ceo');
      return json(201, { data: view(created.record, ws, created.csrf) }, [cookie(created.token, (Date.parse(ws.absoluteExpiresAt) - now().getTime()) / 1000)]);
    }
    if (!resolved) return noSession(requestId);
    if (route.csrf && !csrfOk(resolved, req)) return csrfRefused(requestId);
    switch (`${req.method} ${req.path}`) {
      case 'GET /demo/v1/session':
        return json(200, { data: view(resolved.session, resolved.workspace, resolved.csrf) });
      case 'DELETE /demo/v1/session':
        await sessions.endSession(resolved.session);
        return json(200, { data: { ended: true } }, [clearCookie()]);
      case 'PUT /demo/v1/session/role': {
        const role = String(body.role ?? '');
        if (!(DEMO_ROLES as readonly string[]).includes(role)) return fail(invalid(`role must be one of ${DEMO_ROLES.join(', ')}`), requestId);
        const before = resolved.session.role;
        const next = await sessions.setRole(resolved.session, role);
        // Recorded in the visitor's workspace, so its audit trail shows who was acting when.
        const binding = await tenancy.resolve(visitorRoot(resolved.workspace), claimsFor(persona(next.role)), undefined);
        if (binding) await audit(binding.ctx, { actor: { type: 'human', id: personaId(next.role) }, action: 'demo.role.switch', target: { type: 'demo-session', id: 'current' }, outcome: 'success', details: { from: before, to: role } });
        return json(200, { data: view(next, resolved.workspace, resolved.csrf) });
      }
      case 'POST /demo/v1/session/reset':
        if (body.confirm !== true) return fail(invalid('reset requires {"confirm": true}'), requestId);
        return resetWorkspace(resolved);
    }
    return fail(notFound('route'), requestId);
  }

  async function resetWorkspace(resolved: Resolved): Promise<DemoHttpResponse> {
    await sessions.revokeWorkspace(resolved.workspace.workspaceId);
    const ws = await newWorkspace(resolved.workspace.generation + 1);
    await sessions.rebind(resolved.session, ws);
    const session = { ...resolved.session, workspaceId: ws.workspaceId, generation: ws.generation };
    return json(200, { data: view(session, ws, resolved.csrf) });
  }

  return {
    baseline,
    async handle(req: DemoHttpRequest): Promise<DemoHttpResponse> {
      const requestId = req.requestId ?? `demo-${now().getTime().toString(36)}`;
      try {
        const method = req.method.toUpperCase();
        const origin = req.headers.origin;
        // Fail closed: with no configured origins, no browser-originated mutation is accepted.
        if (MUTATING.has(method) && origin && !opts.allowedOrigins.includes(origin)) {
          return fail(forbidden('cross-origin request refused'), requestId);
        }
        if (await opts.killSwitch?.()) {
          if (!(method === 'GET' && req.path === '/demo/v1/session')) return demoUnavailable(requestId);
        }
        const resolved = await sessions.resolve(parseCookies(req.headers.cookie)[DEMO_COOKIE]);
        if (req.path.startsWith('/demo/v1/')) return await handleDemo({ ...req, method }, requestId, resolved);
        if (!req.path.startsWith('/api/v1/')) return fail(notFound('route'), requestId);
        const match = matchRoute(method, req.path);
        if (!match || match === 'method_not_allowed') return fail(notFound('route'), requestId);
        if (!resolved) return noSession(requestId);
        if (MUTATING.has(method) && !csrfOk(resolved, req)) return csrfRefused(requestId);
        const refusal = DEMO_REFUSED[routeKey(match.route)];
        if (refusal) return fail(forbidden(refusal), requestId);
        await sessions.rateLimit(resolved.workspace.workspaceId);
        const router = createRouter(visitorRoot(resolved.workspace), { handlers, tenancy });
        // Who the visitor is comes from the session alone: one fixed fictional person per role. Of the request's
        // headers only the workspace choice is passed on; the membership records decide whether it is honoured.
        const headers = req.headers[WORKSPACE_HEADER] ? { [WORKSPACE_HEADER]: req.headers[WORKSPACE_HEADER] } : {};
        const res = await router({ method, path: req.path, query: req.query, headers, rawBody: req.rawBody, requestId, claims: claimsFor(persona(resolved.session.role)) });
        return fromCore(res);
      } catch (e) {
        const known = asClientError(e);
        if (known) return fail(known, requestId);
        opts.log.error('demo request failed', { requestId, error: e instanceof Error ? e.name : 'unknown', where: e instanceof Error ? (e.stack ?? '').split('\n')[1]?.trim() : '' });
        return fail(new AcpError('internal_error', 'internal error'), requestId);
      }
    },
  };
}
