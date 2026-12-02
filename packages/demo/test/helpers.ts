// SPDX-License-Identifier: Apache-2.0
import { join } from 'node:path';
import { InMemoryBlobStore, InMemoryTableStore, silentLogger } from '@acp/core';
import { createDemoApp, loadDemoContent, type DemoApp } from '../src/index';

export const CONTENT_DIR = join(__dirname, '../../../config/demo');
let cachedContent: ReturnType<typeof loadDemoContent> | undefined;
export const content = () => (cachedContent ??= loadDemoContent(CONTENT_DIR));

export interface Clock {
  t: number;
  advance(ms: number): void;
}

export function setup(opts: { limits?: Record<string, number>; kill?: { on: boolean }; cookiePath?: string } = {}) {
  const store = new InMemoryTableStore();
  const blobs = new InMemoryBlobStore();
  const clock: Clock = { t: Date.parse('2026-12-02T10:00:00Z'), advance(ms) { this.t += ms; } };
  const app: DemoApp = createDemoApp({
    store, blobs, log: silentLogger, content: content(), release: { version: '0.1.0-test', sourceCommit: 'a'.repeat(40) },
    allowedOrigins: ['https://demo.example.org'], secureCookies: true, now: () => new Date(clock.t),
    limits: opts.limits as never, killSwitch: () => opts.kill?.on === true, cookiePath: opts.cookiePath,
  });
  return { app, store, blobs, clock };
}

/** Minimal browser: keeps the session cookie and CSRF token per context. */
export function browser(app: DemoApp) {
  let cookie = '';
  let csrf = '';
  const call = async (method: string, path: string, body?: unknown, extra: Record<string, string> = {}) => {
    const [p, qs] = path.split('?');
    const res = await app.handle({ method, path: p!, query: Object.fromEntries(new URLSearchParams(qs ?? '')), headers: { cookie, origin: 'https://demo.example.org', 'x-acp-csrf': csrf, ...extra }, rawBody: body === undefined ? undefined : JSON.stringify(body) });
    for (const c of res.cookies) {
      const v = c.split(';')[0]!;
      cookie = v.endsWith('=') ? '' : v;
    }
    const parsed = res.body ? JSON.parse(res.body) : undefined;
    if (parsed?.data?.csrfToken) csrf = parsed.data.csrfToken;
    return { status: res.status, body: parsed, headers: res.headers, cookies: res.cookies };
  };
  return {
    get: (p: string) => call('GET', p),
    post: (p: string, b?: unknown, h?: Record<string, string>) => call('POST', p, b ?? {}, h),
    put: (p: string, b?: unknown) => call('PUT', p, b),
    patch: (p: string, b?: unknown) => call('PATCH', p, b),
    del: (p: string) => call('DELETE', p),
    get cookie() { return cookie; },
    set cookie(v: string) { cookie = v; },
    get csrf() { return csrf; },
    set csrf(v: string) { csrf = v; },
  };
}
