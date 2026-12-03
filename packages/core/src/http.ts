// SPDX-License-Identifier: Apache-2.0
// Transport-neutral HTTP layer: routing from the canonical route table, authentication
// kind enforcement, permission checks and the stable error shape.
import { LIMITS, ROUTES, routeKey, type RouteDef, type ServiceName } from '@acp/contracts';
import type { AppContext } from './ports';
import { AcpError, StoreUnavailableError, invalid, notFound, forbidden, unauthenticated } from './errors';
import { checkClaims, resolveHumanPrincipal, type HumanPrincipal, type VerifiedClaims, type WorkloadPrincipal } from './rbac';
import { loadActiveConfig } from './services/config';
import { ulid } from './ids';

export interface HttpRequest {
  method: string;
  path: string;
  query: Record<string, string | undefined>;
  headers: Record<string, string | undefined>;
  rawBody?: string;
  requestId?: string;
  /** Set by the transport adapter from verified JWT claims (human routes). */
  claims?: VerifiedClaims;
  /** Set by the transport adapter from the API Gateway IAM context (machine routes). */
  workload?: WorkloadPrincipal;
}

export interface HttpResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
}

export interface RouteContext {
  ctx: AppContext;
  req: HttpRequest;
  route: RouteDef;
  params: Record<string, string>;
  body: Record<string, unknown>;
  requestId: string;
  human?: HumanPrincipal;
  workload?: WorkloadPrincipal;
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
  service?: ServiceName;
  handlers: Partial<Record<string, RouteHandler>>;
  claimsExpectation?: { issuer?: string; clientId?: string | string[] };
}

/** Builds a request dispatcher for a service (or all services in local mode). */
export function createRouter(ctx: AppContext, opts: RouterOptions) {
  return async function handle(req: HttpRequest): Promise<HttpResponse> {
    const requestId = req.requestId ?? ulid();
    try {
      const match = matchRoute(req.method.toUpperCase(), req.path);
      if (match === 'method_not_allowed') throw new AcpError('not_found', 'method not allowed', { status: 405 });
      if (!match || (opts.service && match.route.service !== opts.service)) throw notFound('route');
      const { route, params } = match;
      const handler = opts.handlers[routeKey(route)];
      if (!handler) throw new AcpError('not_found', 'route not implemented');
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
      const rc: RouteContext = { ctx, req, route, params, body, requestId };
      if (route.auth === 'jwt') {
        if (!req.claims) throw unauthenticated();
        checkClaims(req.claims, { ...opts.claimsExpectation, now: ctx.clock.now() });
        const config = await loadActiveConfig(ctx);
        rc.human = resolveHumanPrincipal(req.claims, config.roles);
        if (route.permission && !rc.human.permissions.has(route.permission)) throw forbidden(`missing permission ${route.permission}`);
      } else {
        // Machine routes: human JWTs never grant model/tool invocation.
        if (!req.workload) throw unauthenticated('AWS SigV4 workload authentication required');
        rc.workload = req.workload;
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
      ctx.log.error('unhandled error', { requestId, error: e instanceof Error ? e.name : 'unknown', where });
      return errorResponse(new AcpError('internal_error', 'internal error'), requestId);
    }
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
