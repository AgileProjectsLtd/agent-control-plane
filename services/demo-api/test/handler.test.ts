import { describe, expect, it } from 'vitest';
import type { APIGatewayProxyEventV2 } from 'aws-lambda';
import { InMemoryBlobStore, InMemoryTableStore, silentLogger } from '@acp/core';
import { createDemoApp, loadDemoContent } from '@acp/demo';
import { join } from 'node:path';
import { cachedFlag, createHandler, toDemoRequest } from '../src/handler';

const event = (p: Partial<APIGatewayProxyEventV2> & { method?: string }): APIGatewayProxyEventV2 =>
  ({
    version: '2.0',
    routeKey: '$default',
    rawPath: p.rawPath ?? '/demo/v1/session',
    rawQueryString: '',
    headers: { origin: 'https://demo.example.org', 'X-ACP-CSRF': 'tok', ...(p.headers ?? {}) },
    cookies: p.cookies,
    body: p.body,
    isBase64Encoded: p.isBase64Encoded ?? false,
    requestContext: { requestId: 'r1', http: { method: p.method ?? 'POST', path: p.rawPath ?? '/demo/v1/session', protocol: 'HTTP/1.1', sourceIp: '192.0.2.1', userAgent: 't' } },
  }) as unknown as APIGatewayProxyEventV2;

describe('demo Lambda transport', () => {
  it('maps cookies array, lower-cases headers and decodes base64 bodies', () => {
    const r = toDemoRequest(event({ cookies: ['acp_demo=abc', 'other=1'], body: Buffer.from('{"a":1}').toString('base64'), isBase64Encoded: true }));
    expect(r.headers.cookie).toBe('acp_demo=abc; other=1');
    expect(r.headers['x-acp-csrf']).toBe('tok');
    expect(r.rawBody).toBe('{"a":1}');
    expect(r.method).toBe('POST');
  });
  it('serves a session end to end and returns Set-Cookie via the cookies array', async () => {
    const app = createDemoApp({ store: new InMemoryTableStore(), blobs: new InMemoryBlobStore(), log: silentLogger, content: loadDemoContent(join(__dirname, '../../../config/demo')), release: { version: 't', sourceCommit: null }, allowedOrigins: ['https://demo.example.org'], secureCookies: true });
    const handler = createHandler(() => app);
    const res = await handler(event({}));
    expect(res.statusCode).toBe(201);
    expect(res.cookies?.[0]).toMatch(/^acp_demo=.+; HttpOnly; SameSite=Strict; Max-Age=\d+; Secure$/);
    expect(res.headers?.['cache-control']).toBe('no-store');
    const agent = await handler(event({ method: 'POST', rawPath: '/agent/v1/runs', body: '{}' }));
    expect(agent.statusCode).toBe(404);
  }, 60_000);
  it('caches the kill switch and fails safe on read errors', async () => {
    let t = 0;
    let calls = 0;
    let fail = false;
    const flag = cachedFlag(async () => {
      calls++;
      if (fail) throw new Error('boom');
      return calls > 1;
    }, 30_000, () => t);
    expect(await flag()).toBe(false);
    t = 10_000;
    expect(await flag()).toBe(false);
    expect(calls).toBe(1);
    t = 40_000;
    expect(await flag()).toBe(true);
    fail = true;
    t = 80_000;
    expect(await flag()).toBe(true);
  });
});
