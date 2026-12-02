// SPDX-License-Identifier: Apache-2.0
// Transport mapping for the demo Lambda (HTTP API payload v2 → @acp/demo). Identity comes only
// from the session cookie, resolved server-side by @acp/demo on every request.
import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from 'aws-lambda';
import type { DemoApp, DemoHttpRequest } from '@acp/demo';

const MAX_BODY = 64 * 1024;

export function toDemoRequest(event: APIGatewayProxyEventV2): DemoHttpRequest {
  const headers: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(event.headers ?? {})) headers[k.toLowerCase()] = v;
  // Payload v2 moves cookies out of the headers into an array.
  headers.cookie = (event.cookies ?? []).join('; ') || headers.cookie;
  let rawBody = event.body;
  if (rawBody && event.isBase64Encoded) rawBody = Buffer.from(rawBody, 'base64').toString('utf8');
  if (rawBody && rawBody.length > MAX_BODY) rawBody = rawBody.slice(0, MAX_BODY + 1); // app rejects oversize bodies
  return {
    method: event.requestContext.http.method,
    path: event.rawPath,
    query: { ...(event.queryStringParameters ?? {}) },
    headers,
    rawBody: rawBody ?? undefined,
    requestId: event.requestContext.requestId,
  };
}

export function createHandler(getApp: () => DemoApp) {
  return async (event: APIGatewayProxyEventV2): Promise<APIGatewayProxyStructuredResultV2> => {
    const res = await getApp().handle(toDemoRequest(event));
    return { statusCode: res.status, headers: res.headers, cookies: res.cookies.length ? res.cookies : undefined, body: res.body };
  };
}

/** Caches an async boolean for `ttlMs` (kill switch reads at most once per interval). */
export function cachedFlag(read: () => Promise<boolean>, ttlMs: number, now: () => number = Date.now): () => Promise<boolean> {
  let value = false;
  let at = -Infinity;
  return async () => {
    if (now() - at < ttlMs) return value;
    try {
      value = await read();
    } catch {
      // Fail safe: if the control item cannot be read, keep the last known value.
    }
    at = now();
    return value;
  };
}
