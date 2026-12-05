// SPDX-License-Identifier: Apache-2.0
// The demo Lambda's transport mapping, exercised against the real demo app on in-memory storage (no AWS calls).
import { describe, expect, it } from 'vitest';
import type { APIGatewayProxyEventV2 } from 'aws-lambda';
import { InMemoryBlobStore, InMemoryTableStore, silentLogger } from '@acp/core';
import { createDemoApp, loadDemoContent, type DemoContent } from '@acp/demo';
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
  it('serves a visitor end to end from the content as the bundle embeds it', async () => {
    // The Lambda bundle carries the demo content as JSON, so the app is built from a JSON round trip of it.
    const content = JSON.parse(JSON.stringify(loadDemoContent(join(__dirname, '../../../config/demo')))) as DemoContent;
    const app = createDemoApp({ store: new InMemoryTableStore(), blobs: new InMemoryBlobStore(), log: silentLogger, content, release: { version: 't', sourceCommit: null }, allowedOrigins: ['https://demo.example.org'], secureCookies: true });
    const handler = createHandler(() => app);
    const started = await handler(event({}));
    expect(started.statusCode).toBe(201);
    expect(started.cookies?.[0]).toMatch(/^acp_demo=.+; HttpOnly; SameSite=Strict; Max-Age=\d+; Secure$/);
    expect(started.headers?.['cache-control']).toBe('no-store');
    const session = JSON.parse(started.body!).data;
    expect(session).toMatchObject({ role: 'ceo', actor: { userId: 'demo-ceo' } });

    // API Gateway hands cookies over as an array and header names in whatever case the browser sent.
    const cookies = [started.cookies![0]!.split(';')[0]!];
    const as = (method: string, rawPath: string, body?: unknown, headers: Record<string, string> = {}) =>
      handler(event({ method, rawPath, cookies, body: body === undefined ? undefined : JSON.stringify(body), headers: { 'X-ACP-CSRF': session.csrfToken, ...headers } }));
    const me = JSON.parse((await as('GET', '/api/v1/me')).body!).data;
    expect(me).toMatchObject({ userId: 'demo-ceo', email: 'helen.marsh@wattlebrook.example', service: { demo: true }, workspace: { name: 'Wattlebrook Veterinary Group', roles: ['ceo'], currency: 'AUD' } });
    const dashboard = JSON.parse((await as('GET', '/api/v1/dashboards/ceo', undefined, { 'X-ACP-Workspace': me.workspace.workspaceId })).body!).data;
    expect(dashboard).toMatchObject({ dashboardId: 'ceo', demo: true, currency: 'AUD' });
    expect(dashboard.widgets.find((w: { title: string }) => w.title === 'Live').values[0].value).toBeGreaterThan(5);
    expect(dashboard.completeness.notes).toContain('Includes synthetic demonstration data.');
    expect((await as('GET', '/api/v1/use-cases', undefined, { 'X-ACP-Workspace': 'z'.repeat(24) })).statusCode).toBe(404);

    const switched = await as('PUT', '/demo/v1/session/role', { role: 'administrator' });
    expect(JSON.parse(switched.body!).data).toMatchObject({ role: 'administrator', roleLabel: 'Administrator' });
    const refused = await as('DELETE', '/api/v1/workspace', { confirmName: 'Wattlebrook Veterinary Group' });
    expect(refused.statusCode).toBe(403);
    expect(JSON.parse(refused.body!).error.message).toMatch(/^Not available in the demo/);

    // Nothing that looks like running an agent exists behind the demo.
    expect((await as('POST', '/agent/v1/runs', {})).statusCode).toBe(404);
    // Without the cookie there is no visitor.
    expect((await handler(event({ method: 'GET', rawPath: '/api/v1/me' }))).statusCode).toBe(401);
  });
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
