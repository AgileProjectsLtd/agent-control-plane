import { describe, expect, it } from 'vitest';
import { normaliseCookiePath } from '../src/gateway';
import { browser, setup } from './helpers';

describe('demo cookie path (path-prefix hosting)', () => {
  it('defaults to / and scopes the session cookie to the configured prefix', async () => {
    const root = await browser(setup().app).post('/demo/v1/session');
    expect(root.cookies[0]).toMatch(/; Path=\/; HttpOnly/);
    const b = browser(setup({ cookiePath: '/demo' }).app);
    const s = await b.post('/demo/v1/session');
    expect(s.status).toBe(201);
    expect(s.cookies[0]).toMatch(/^acp_demo=[^;]+; Path=\/demo; HttpOnly; SameSite=Strict; Max-Age=\d+; Secure$/);
  }, 120_000);

  it('rejects paths that could inject cookie attributes', () => {
    expect(normaliseCookiePath(undefined)).toBe('/');
    expect(normaliseCookiePath('/demo')).toBe('/demo');
    for (const bad of ['demo', '/demo; Domain=evil.example', '/de mo', '/demo\n']) expect(() => normaliseCookiePath(bad)).toThrow();
  });
});
