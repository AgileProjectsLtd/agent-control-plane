// SPDX-License-Identifier: Apache-2.0
// Transport-neutral HTTP layer: routing from the canonical route table, sign-in checks, workspace resolution,
// permission checks and the stable error shape.
import { LIMITS, ROUTES, WORKSPACE_HEADER, WORKSPACE_ID_REGEX, routeKey, type BuiltinRole, type RouteDef } from '@acp/contracts';
import type { AppContext } from './ports';
import { AcpError, StoreUnavailableError, invalid, notFound, forbidden, unauthenticated } from './errors';
import { checkClaims, principalFor, userIdOf, type HumanPrincipal, type VerifiedClaims } from './rbac';
import { ulid } from './ids';

export interface HttpRequest {
  method: string;
  path: string;
  query: Record<string, string | undefined>;
  /** Lower-case header names. */
  headers: Record<string, string | undefined>;
  rawBody?: string;
  requestId?: string;
  /** Set by the transport adapter from verified JWT claims. Headers are never trusted for identity. */
  claims?: VerifiedClaims;
}

export interface HttpResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
}

/** One workspace as seen by one person: its context (storage narrowed to it) and the roles they hold there. */
export interface WorkspaceBinding {
  ctx: AppContext & { workspace: { workspaceId: string; name: string } };
  roles: BuiltinRole[];
  /** The member's verified email address, as recorded when they joined. */
  email?: string;
}

/** Decides which workspace a request runs in. The only place tenant scope is chosen. */
export interface Tenancy {
  /**
   * The workspace `requested` names, if the caller is an active member of it. With nothing requested, the
   * caller's only workspace when they have exactly one. Undefined otherwise: never another tenant's workspace.
   */
  resolve(root: AppContext, claims: VerifiedClaims, requested: string | undefined): Promise<WorkspaceBinding | undefined>;
}

export interface RouteContext {
  /** Shared, unscoped context. Account routes use it; workspace routes should not need it. */
  root: AppContext;
  /** The context to work in: the workspace's for workspace routes, the root for account routes. */
  ctx: AppContext;
  req: HttpRequest;
  route: RouteDef;
  params: Record<string, string>;
  body: Record<string, unknown>;
  requestId: string;
  account: { userId: string; claims: VerifiedClaims };
  tenancy: Tenancy;
  /** Set on workspace routes. */
  human?: HumanPrincipal;
  binding?: WorkspaceBinding;
}

export type RouteResult = { status?: number; data?: unknown; meta?: Record<string, unknown>; raw?: { body: string; contentType: string; filename?: string } };
export type RouteHandler = (rc: RouteContext) => Promise<RouteResult>;

const compiled = ROUTES.map((r) => ({
  route: r,
  regex: new RegExp(`^${r.path.replace(/\{(\w+)\}/g, '(?<$1>[^/]+)')}$`),
}));

const hasControlChars = (s: string) => [...s].some((c) => c.charCodeAt(0) < 0x20 || c.charCodeAt(0) === 0x7f);

export function matchRoute(method: string, path: string): { route: RouteDef; params: Record<string, string> } | 'method_not_allowed' | undefined {
  let pathMatched = false;
  for (const c of compiled) {
    const m = c.regex.exec(path);
    if (!m) continue;
    pathMatched = true;
    if (c.route.method !== method) continue;
    const params: Record<string, string> = {};
    for (const [k, v] of Object.entries(m.groups ?? {})) {
      let decoded: string;
      try {
        decoded = decodeURIComponent(v);
      } catch {
        return undefined; // malformed percent-encoding: no such route
      }
      if (decoded.length > 128 || hasControlChars(decoded)) return undefined;
      params[k] = decoded;
    }
    return { route: c.route, params };
  }
  return pathMatched ? 'method_not_allowed' : undefined;
}

const SECURITY_HEADERS: Record<string, string> = {
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
};

export function errorResponse(err: AcpError, requestId: string): HttpResponse {
  const body: Record<string, unknown> = { code: err.code, message: err.message, requestId, retryable: err.retryable };
  if (err.details !== undefined) body.details = err.details;
  return { status: err.status, headers: { ...SECURITY_HEADERS }, body: JSON.stringify({ error: body }) };
}

export interface RouterOptions {
  handlers: Partial<Record<string, RouteHandler>>;
  tenancy: Tenancy;
  claimsExpectation?: { issuer?: string; clientId?: string | string[] };
}

/** The workspace id a request names, or undefined. A malformed id is a 422, never a lookup. */
export function requestedWorkspace(req: HttpRequest): string | undefined {
  const id = req.headers[WORKSPACE_HEADER];
  if (id === undefined || id === '') return undefined;
  if (!WORKSPACE_ID_REGEX.test(id)) throw invalid('invalid workspace id');
  return id;
}

/** Builds the request dispatcher. `root` is the shared context; handlers for workspace routes never receive it as `ctx`. */
export function createRouter(root: AppContext, opts: RouterOptions) {
  return async function handle(req: HttpRequest): Promise<HttpResponse> {
    const requestId = req.requestId ?? ulid();
    try {
      const match = matchRoute(req.method.toUpperCase(), req.path);
      if (match === 'method_not_allowed') throw new AcpError('not_found', 'method not allowed', { status: 405 });
      if (!match) throw notFound('route');
      const { route, params } = match;
      const handler = opts.handlers[routeKey(route)];
      if (!handler) throw new AcpError('not_found', 'route not implemented');
      // Who is asking is settled before anything they sent is read.
      if (!req.claims) throw unauthenticated();
      checkClaims(req.claims, { ...opts.claimsExpectation, now: root.clock.now() });
      if (req.rawBody && Buffer.byteLength(req.rawBody) > LIMITS.requestBodyBytes) throw new AcpError('payload_too_large', 'request body too large');
      let body: Record<string, unknown> = {};
      if (req.rawBody && req.rawBody.length > 0) {
        try {
          const parsed = JSON.parse(req.rawBody) as unknown;
          if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error('not an object');
          body = parsed as Record<string, unknown>;
        } catch {
          throw invalid('request body must be a JSON object');
        }
      }
      const account = { userId: userIdOf(req.claims), claims: req.claims };
      const rc: RouteContext = { root, ctx: root, req, route, params, body, requestId, account, tenancy: opts.tenancy };
      if (route.scope === 'workspace') {
        const requested = requestedWorkspace(req);
        const binding = await opts.tenancy.resolve(root, req.claims, requested);
        // Not a member, suspended or deleted all look the same: the workspace is not there for this person.
        if (!binding) throw requested ? notFound('workspace') : new AcpError('workspace_required', 'choose a workspace: send its id in the x-acp-workspace header', { status: 400 });
        rc.binding = binding;
        rc.ctx = binding.ctx;
        rc.human = principalFor({ userId: account.userId, email: binding.email }, binding.roles);
        if (route.permission && !rc.human.permissions.has(route.permission)) throw forbidden(`missing permission ${route.permission}`);
      }
      const result = await handler(rc);
      if (result.raw) {
        const headers: Record<string, string> = { ...SECURITY_HEADERS, 'content-type': result.raw.contentType };
        if (result.raw.filename) headers['content-disposition'] = `attachment; filename="${result.raw.filename.replace(/[^A-Za-z0-9._-]/g, '_')}"`;
        return { status: result.status ?? 200, headers, body: result.raw.body };
      }
      const payload: Record<string, unknown> = { data: result.data ?? null };
      if (result.meta) payload.meta = result.meta;
      return { status: result.status ?? 200, headers: { ...SECURITY_HEADERS, 'x-request-id': requestId }, body: JSON.stringify(payload) };
    } catch (e) {
      const known = asClientError(e);
      if (known) return errorResponse(known, requestId);
      // Log the error class and code location only (messages may contain request data).
      const where = e instanceof Error ? (e.stack ?? '').split('\n').slice(1, 3).map((l) => l.trim().replace(/\(.*[\\/]/, '(')).join(' | ') : '';
      root.log.error('unhandled error', { requestId, error: e instanceof Error ? e.name : 'unknown', where });
      return errorResponse(new AcpError('internal_error', 'internal error'), requestId);
    }
  };
}

/**
 * Tenancy for a context that already is one workspace (tests, the local server and the demo, where the
 * workspace is chosen before the router runs). `rolesOf` returns the caller's roles, or undefined for a stranger.
 */
export function singleWorkspace(ctx: AppContext, rolesOf: (claims: VerifiedClaims) => { roles: BuiltinRole[]; email?: string } | undefined, workspace = { workspaceId: 'local', name: 'Local workspace' }): Tenancy {
  return {
    async resolve(_root, claims) {
      const who = rolesOf(claims);
      return who ? { ctx: { ...ctx, workspace: ctx.workspace ?? workspace }, roles: who.roles, email: who.email } : undefined;
    },
  };
}

/**
 * The client-facing error for an expected failure: an AcpError as is, a storage outage as a
 * retryable 503 (fail closed). Undefined for anything else, which is an internal error.
 */
export function asClientError(e: unknown): AcpError | undefined {
  if (e instanceof AcpError) return e;
  if (e instanceof StoreUnavailableError) return new AcpError('dependency_unavailable', 'authoritative storage unavailable; failing closed');
  return undefined;
}

export function pageParams(q: Record<string, string | undefined>): { limit: number; cursor?: string } {
  const n = q.limit ? Number(q.limit) : LIMITS.pageSizeDefault;
  if (!Number.isInteger(n) || n < 1 || n > LIMITS.pageSizeMax) throw invalid(`limit must be 1-${LIMITS.pageSizeMax}`);
  const cursor = q.cursor && /^[A-Za-z0-9_-]{1,2000}$/.test(q.cursor) ? q.cursor : undefined;
  return { limit: n, cursor };
}
