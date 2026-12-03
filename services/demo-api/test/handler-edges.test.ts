// SPDX-License-Identifier: Apache-2.0
// Edge cases of the demo Lambda transport mapping (no AWS calls).
import { describe, expect, it } from 'vitest';
import type { APIGatewayProxyEventV2 } from 'aws-lambda';
import { createHandler, toDemoRequest } from '../src/handler';

const event = (p: Record<string, unknown>) => ({ rawPath: '/demo/v1/x', requestContext: { requestId: 'r1', http: { method: 'POST' } }, ...p }) as unknown as APIGatewayProxyEventV2;

describe('toDemoRequest edge cases', () => {
  it('handles missing headers, cookies and query parameters', () => {
    expect(toDemoRequest(event({}))).toEqual({ method: 'POST', path: '/demo/v1/x', query: {}, headers: { cookie: undefined }, rawBody: undefined, requestId: 'r1' });
  });

  it('keeps a Cookie header when the cookies array is empty', () => {
    expect(toDemoRequest(event({ headers: { Cookie: 'acp_demo=abc' }, cookies: [] })).headers.cookie).toBe('acp_demo=abc');
  });

  it('truncates oversize bodies just past the limit so the app rejects them', () => {
    const big = 'x'.repeat(64 * 1024 + 500);
    expect(toDemoRequest(event({ body: big })).rawBody!.length).toBe(64 * 1024 + 1);
    expect(toDemoRequest(event({ body: 'x'.repeat(64 * 1024) })).rawBody!.length).toBe(64 * 1024);
    const b64 = Buffer.from(big).toString('base64');
    expect(toDemoRequest(event({ body: b64, isBase64Encoded: true })).rawBody!.length).toBe(64 * 1024 + 1);
    expect(toDemoRequest(event({ body: '', isBase64Encoded: true })).rawBody).toBe('');
    expect(toDemoRequest(event({ body: null })).rawBody).toBeUndefined();
  });

  it('createHandler returns Set-Cookie values only when present', async () => {
    const handler = createHandler(() => ({ handle: async () => ({ status: 200, headers: { a: 'b' }, cookies: ['c=1'], body: 'ok' }), baseline: async () => ({}) as never }));
    expect(await handler(event({}))).toEqual({ statusCode: 200, headers: { a: 'b' }, cookies: ['c=1'], body: 'ok' });
  });
});
