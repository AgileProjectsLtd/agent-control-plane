// SPDX-License-Identifier: Apache-2.0
// API Gateway HTTP API (payload v2) adapter. Identity comes exclusively from the API
// Gateway authorizer context (verified JWT claims). Headers are never trusted for identity.
import { LAMBDA_ENV } from '@acp/contracts';
import { createRouter, handlers, hostedTenancy, AcpError, errorResponse, type AppContext, type HttpRequest, type HttpResponse, type VerifiedClaims } from '@acp/core';
import type { Env } from './context';

/** Minimal subset of the API Gateway HTTP API payload v2 event (avoids a runtime dependency). */
export interface APIGatewayProxyEventV2 {
  rawPath?: string;
  headers?: Record<string, string | undefined>;
  queryStringParameters?: Record<string, string | undefined>;
  body?: string | null;
  isBase64Encoded?: boolean;
  requestContext: { requestId: string; stage?: string; http: { method: string; path: string }; authorizer?: AuthorizerContext };
}
export interface APIGatewayProxyStructuredResultV2 {
  statusCode: number;
  headers?: Record<string, string>;
  body?: string;
}
export interface LambdaContextLike {
  invokedFunctionArn?: string;
}

interface AuthorizerContext {
  jwt?: { claims?: Record<string, unknown> };
}

/** Who the person is, from the verified token. What they may do is never read from the token: it comes from membership records. */
export function claimsFromAuthorizer(raw: Record<string, unknown> | undefined): VerifiedClaims | undefined {
  if (!raw || typeof raw.sub !== 'string') return undefined;
  const exp = raw.exp === undefined ? undefined : Number(raw.exp);
  return {
    sub: raw.sub,
    username: typeof raw.username === 'string' ? raw.username : typeof raw['cognito:username'] === 'string' ? (raw['cognito:username'] as string) : undefined,
    email: typeof raw.email === 'string' ? raw.email : undefined,
    token_use: typeof raw.token_use === 'string' ? raw.token_use : undefined,
    client_id: typeof raw.client_id === 'string' ? raw.client_id : undefined,
    iss: typeof raw.iss === 'string' ? raw.iss : undefined,
    exp: Number.isFinite(exp) ? exp : undefined,
  };
}

export function toHttpRequest(event: APIGatewayProxyEventV2): HttpRequest {
  const rc = event.requestContext;
  let path = event.rawPath ?? rc.http.path;
  if (rc.stage && rc.stage !== '$default' && path.startsWith(`/${rc.stage}/`)) path = path.slice(rc.stage.length + 1);
  const headers: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(event.headers ?? {})) headers[k.toLowerCase()] = v;
  const rawBody = event.body === undefined || event.body === null ? undefined : event.isBase64Encoded ? Buffer.from(event.body, 'base64').toString('utf8') : event.body;
  const req: HttpRequest = {
    method: rc.http.method.toUpperCase(),
    path,
    query: { ...(event.queryStringParameters ?? {}) },
    headers,
    rawBody,
    requestId: rc.requestId,
  };
  const claims = claimsFromAuthorizer(rc.authorizer?.jwt?.claims);
  if (claims) req.claims = claims;
  return req;
}

export function toLambdaResult(res: HttpResponse): APIGatewayProxyStructuredResultV2 {
  return { statusCode: res.status, headers: res.headers, body: res.body };
}

/** Creates the API's Lambda handler with a lazily built, cached context. Every request's workspace is resolved from membership records. */
export function createHttpHandler(buildContext: (env: Env, functionArn?: string) => AppContext, env: Env = process.env) {
  let ctx: AppContext | undefined;
  let route: ((req: HttpRequest) => Promise<HttpResponse>) | undefined;
  return async (event: APIGatewayProxyEventV2, context?: LambdaContextLike): Promise<APIGatewayProxyStructuredResultV2> => {
    try {
      if (!ctx || !route) {
        ctx = buildContext(env, context?.invokedFunctionArn);
        route = createRouter(ctx, { handlers, tenancy: hostedTenancy(), claimsExpectation: { issuer: env[LAMBDA_ENV.issuer], clientId: [env[LAMBDA_ENV.userPoolClientId], env[LAMBDA_ENV.automationClientId]].filter((c): c is string => !!c) } });
      }
      return toLambdaResult(await route(toHttpRequest(event)));
    } catch (e) {
      const id = event.requestContext?.requestId ?? 'unknown';
      console.error(JSON.stringify({ level: 'error', msg: 'handler failure', requestId: id, error: e instanceof Error ? e.name : 'unknown' }));
      return toLambdaResult(errorResponse(new AcpError('internal_error', 'internal error'), id));
    }
  };
}
