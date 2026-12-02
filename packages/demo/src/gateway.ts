// SPDX-License-Identifier: Apache-2.0
// Demo entry point (separate from the production router and only deployed in an explicitly
// enabled demo installation). Resolves the workspace and effective role from the session
// cookie on EVERY request, then serves the real product API (`/api/v1`, same handlers, RBAC
// and services) on a workspace-scoped context, plus `/demo/v1` session and simulation routes.
// `/agent/v1` and `/deploy/v1` do not exist here: simulated agents act only through the
// in-process scenario driver.
import { DEMO_BANNER, DEMO_COOKIE, DEMO_CSRF_HEADER, DEMO_LIMITS, DEMO_ROLES, DEMO_ROUTES, type DemoRole, type DemoSessionView } from '@acp/contracts';
import { AcpError, audit, createRouter, errorResponse, handlers, matchRoute, queryAll, releaseService, type HttpResponse } from '@acp/core';
import { buildBaseline, cloneBaseline, simAgents, simulateExternalDeployment, type Baseline, type DemoContent } from './baseline';
import { EventLog, listEvents, loadState } from './driver';
import { scopePrefix } from './scope';
import { DemoSessions, type SessionRecord, type WorkspaceRecord } from './session';
import { advance, control, stateView } from './simulation';
import type { DemoAppOptions, DemoHttpRequest, DemoHttpResponse } from './types';
import { workspaceContext, type WorkspaceContext } from './workspace';

const ROLE_LABEL: Record<DemoRole, string> = { ceo: 'CEO', cfo: 'CFO', cto: 'CTO', compliance: 'Compliance' };
const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const BASE_HEADERS = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' };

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
  let baselinePromise: Promise<Baseline> | undefined;
  const baseline = () => (baselinePromise ??= buildBaseline(opts.content, opts.release));
  const people = opts.content.people;
  const cookiePath = normaliseCookiePath(opts.cookiePath);

  const cookie = (token: string, maxAgeSeconds: number) =>
    `${DEMO_COOKIE}=${token}; Path=${cookiePath}; HttpOnly; SameSite=Strict; Max-Age=${Math.max(0, Math.floor(maxAgeSeconds))}${opts.secureCookies ? '; Secure' : ''}`;
  const clearCookie = () => `${DEMO_COOKIE}=; Path=${cookiePath}; HttpOnly; SameSite=Strict; Max-Age=0${opts.secureCookies ? '; Secure' : ''}`;

  async function wsContext(ws: WorkspaceRecord): Promise<WorkspaceContext> {
    const prefix = scopePrefix(ws.workspaceId, ws.generation);
    const ttl = Math.floor(Date.parse(ws.absoluteExpiresAt) / 1000) + 86400;
    const ctx = workspaceContext({ store: opts.store, blobs: opts.blobs, log: opts.log, prefix, ttlEpochSeconds: ttl, virtualNow: now(), people, release: opts.release });
    const state = await loadState(ctx);
    if (state) ctx.setVirtualNow(new Date(state.virtualNow));
    return ctx;
  }

  async function newWorkspace(generation: number): Promise<WorkspaceRecord> {
    const ws = await sessions.createWorkspace(generation);
    const ctx = await wsContext(ws);
    await cloneBaseline(await baseline(), { store: ctx.store, blobs: ctx.blobs });
    return ws;
  }

  function view(session: SessionRecord, ws: WorkspaceRecord, csrf: string): DemoSessionView {
    const actor = people.find((p) => p.userId === `demo-${session.role}`);
    const idle = new Date(Math.min(Date.parse(session.lastActiveAt) + limits.inactivityMinutes * 60_000, Date.parse(ws.absoluteExpiresAt))).toISOString();
    return {
      role: session.role,
      roleLabel: ROLE_LABEL[session.role],
      actor: { userId: `demo-${session.role}`, displayName: actor?.displayName ?? ROLE_LABEL[session.role] },
      workspace: { generation: ws.generation, createdAt: ws.createdAt, expiresAt: ws.absoluteExpiresAt, idleExpiresAt: idle },
      csrfToken: csrf,
      release: opts.release,
      banner: DEMO_BANNER,
    };
  }

  async function agentsFor(ctx: WorkspaceContext) {
    const items = await queryAll(ctx.store, 'registry', { index: 'gsi1', pk: 'AGENTS' }, 200);
    return simAgents(opts.content, new Map(items.map((i) => [i.agentId as string, i.activeVersion as string | undefined])));
  }

  /** Simulated external CI/CD: after independent approval, deploy and report labelled simulated evidence. */
  async function simulatePipelines(ctx: WorkspaceContext, realNow: Date): Promise<void> {
    const c = opts.content.seed.candidateRelease;
    const versions = await releaseService.listVersions(ctx, c.agentId);
    const log = new EventLog(ctx, () => realNow, new Map(opts.content.cards.map((x) => [x.card.id, x.card.name])));
    for (const v of versions) {
      if (v.state !== 'approved' || v.deployment) continue;
      await simulateExternalDeployment(ctx, c.agentId, v.version, v.releaseId);
      await log.add({ key: `pipeline:${v.releaseId}`, agentId: c.agentId, kind: 'action.allowed', summary: `Simulated external pipeline deployed ${v.version} and reported evidence (verification method: simulated, not AWS evidence). A CTO can now activate it.` });
    }
  }

  async function handleDemo(req: DemoHttpRequest, requestId: string, resolved: Awaited<ReturnType<DemoSessions['resolve']>>): Promise<DemoHttpResponse> {
    const route = DEMO_ROUTES.find((r) => r.method === req.method && r.path === req.path);
    if (!route) return fail(new AcpError('not_found', 'route not found', { status: 404 }), requestId);
    let body: Record<string, unknown> = {};
    if (req.rawBody) {
      if (req.rawBody.length > 4096) return fail(new AcpError('payload_too_large', 'request body too large', { status: 413 }), requestId);
      try {
        body = JSON.parse(req.rawBody) as Record<string, unknown>;
      } catch {
        return fail(new AcpError('validation_failed', 'request body must be JSON', { status: 422 }), requestId);
      }
    }
    if (req.method === 'POST' && req.path === '/demo/v1/session') {
      if (resolved && body.fresh !== true) return json(200, { data: view(resolved.session, resolved.workspace, resolved.csrf) });
      if (resolved && body.fresh === true) {
        if (!sessions.verifyCsrf(resolved.session, req.headers[DEMO_CSRF_HEADER])) return fail(new AcpError('forbidden', 'missing or invalid CSRF token', { status: 403 }), requestId);
        return resetWorkspace(resolved, requestId);
      }
      if (await opts.killSwitch?.()) return fail(new AcpError('dependency_unavailable', 'The interactive demo is temporarily unavailable.', { status: 503 }), requestId);
      await sessions.admit();
      const ws = await newWorkspace(1);
      const created = await sessions.createSession(ws, 'ceo');
      return json(201, { data: view(created.record, ws, created.csrf) }, [cookie(created.token, (Date.parse(ws.absoluteExpiresAt) - now().getTime()) / 1000)]);
    }
    if (!resolved) return json(401, { error: { code: 'unauthenticated', message: 'No active demo session. Start a new demo.', requestId, retryable: false } }, [clearCookie()]);
    if (route.csrf && !sessions.verifyCsrf(resolved.session, req.headers[DEMO_CSRF_HEADER])) return fail(new AcpError('forbidden', 'missing or invalid CSRF token', { status: 403 }), requestId);
    const ctx = await wsContext(resolved.workspace);
    const env = { ctx, agents: await agentsFor(ctx), realNow: now, limits };
    switch (`${req.method} ${req.path}`) {
      case 'GET /demo/v1/session':
        return json(200, { data: view(resolved.session, resolved.workspace, resolved.csrf) });
      case 'DELETE /demo/v1/session':
        await sessions.endSession(resolved.session);
        return json(200, { data: { ended: true } }, [clearCookie()]);
      case 'PUT /demo/v1/session/role': {
        const role = String(body.role ?? '');
        if (!(DEMO_ROLES as readonly string[]).includes(role)) return fail(new AcpError('validation_failed', `role must be one of ${DEMO_ROLES.join(', ')}`, { status: 422 }), requestId);
        const before = resolved.session.role;
        const next = await sessions.setRole(resolved.session, role);
        await audit(ctx, { actor: { type: 'human', id: `demo-${role}` }, action: 'demo.role.switch', target: { type: 'demo-session', id: 'current' }, outcome: 'success', details: { from: before, to: role } });
        await new EventLog(ctx, now, new Map()).add({ key: `role:${now().getTime()}`, agentId: '-', kind: 'role.switched', summary: `Viewing as ${ROLE_LABEL[role as DemoRole]} (a different fictional user; same workspace and data)` });
        return json(200, { data: view(next, resolved.workspace, resolved.csrf) });
      }
      case 'POST /demo/v1/session/reset':
        if (body.confirm !== true) return fail(new AcpError('validation_failed', 'reset requires {"confirm": true}', { status: 422 }), requestId);
        return resetWorkspace(resolved, requestId);
      case 'GET /demo/v1/simulation': {
        const s = await loadState(ctx);
        return json(200, { data: s ? stateView(s, limits) : null });
      }
      case 'POST /demo/v1/simulation/control': {
        const s = await control(env, body as { action?: string; speed?: number });
        return json(200, { data: stateView(s, limits) });
      }
      case 'POST /demo/v1/simulation/tick':
      case 'POST /demo/v1/simulation/step': {
        if (await opts.killSwitch?.()) return fail(new AcpError('dependency_unavailable', 'Simulation is paused by the operators.', { status: 503 }), requestId);
        await sessions.rateLimit(resolved.workspace.workspaceId, 'tick');
        await simulatePipelines(ctx, now());
        const r = await advance(env, req.path.endsWith('/step') ? 'step' : 'tick');
        return json(200, { data: { state: stateView(r.state, limits), newEvents: r.events, busy: r.busy, events: await listEvents(ctx, 20) } });
      }
      case 'GET /demo/v1/events': {
        const limit = Number(req.query.limit ?? 50);
        return json(200, { data: await listEvents(ctx, Number.isInteger(limit) ? limit : 50) });
      }
    }
    return fail(new AcpError('not_found', 'route not found', { status: 404 }), requestId);
  }

  async function resetWorkspace(resolved: NonNullable<Awaited<ReturnType<DemoSessions['resolve']>>>, _requestId: string): Promise<DemoHttpResponse> {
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
          return fail(new AcpError('forbidden', 'cross-origin request refused', { status: 403 }), requestId);
        }
        if (await opts.killSwitch?.()) {
          if (!(method === 'GET' && req.path === '/demo/v1/session')) return fail(new AcpError('dependency_unavailable', 'The interactive demo is temporarily unavailable.', { status: 503 }), requestId);
        }
        const resolved = await sessions.resolve(parseCookies(req.headers.cookie)[DEMO_COOKIE]);
        if (req.path.startsWith('/demo/v1/')) return await handleDemo({ ...req, method }, requestId, resolved);
        if (!req.path.startsWith('/api/v1/')) return fail(new AcpError('not_found', 'route not found', { status: 404 }), requestId);
        const match = matchRoute(method, req.path);
        if (!match || match === 'method_not_allowed' || match.route.auth !== 'jwt') return fail(new AcpError('not_found', 'route not found', { status: 404 }), requestId);
        if (!resolved) return json(401, { error: { code: 'unauthenticated', message: 'No active demo session. Start a new demo.', requestId, retryable: false } }, [clearCookie()]);
        if (MUTATING.has(method) && !sessions.verifyCsrf(resolved.session, req.headers[DEMO_CSRF_HEADER])) return fail(new AcpError('forbidden', 'missing or invalid CSRF token', { status: 403 }), requestId);
        await sessions.rateLimit(resolved.workspace.workspaceId, 'request');
        const ctx = await wsContext(resolved.workspace);
        const router = createRouter(ctx, { handlers });
        // The effective role is a fixed fictional user per role; never an administrator.
        const claims = { sub: `demo-${resolved.session.role}`, username: `demo-${resolved.session.role}`, token_use: 'access', groups: [`acp-${resolved.session.role}`] };
        const res = await router({ method, path: req.path, query: req.query, headers: {}, rawBody: req.rawBody, requestId, claims });
        return fromCore(res);
      } catch (e) {
        if (e instanceof AcpError) return fail(e, requestId);
        opts.log.error('demo request failed', { requestId, error: e instanceof Error ? e.name : 'unknown', where: e instanceof Error ? (e.stack ?? '').split('\n')[1]?.trim() : '' });
        return fail(new AcpError('internal_error', 'internal error', { status: 500 }), requestId);
      }
    },
  };
}
