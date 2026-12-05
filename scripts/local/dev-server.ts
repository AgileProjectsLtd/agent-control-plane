// SPDX-License-Identifier: Apache-2.0
// LOCAL DEVELOPMENT SERVER ONLY. Runs the product in-process on in-memory storage and serves the built console.
// It has three modes:
//   - the test harness (default): several test organisations side by side, which an installation never has. Who
//     is signed in is taken from the `x-acp-dev-user` header. This is NOT authentication and is never deployed;
//     in AWS identity comes only from the API Gateway authoriser. `--demo` adds a ready-made workspace.
//   - as an installation (`--installed`): one organisation, set up only by the administrator named at install
//     (Alex), joined only by invitation. The same header sign-in; no email is really sent.
//   - the interactive demo (`--interactive-demo`): the same entry point the demo installation deploys.
// See scripts/local/README.md.
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { extname, join, normalize, resolve } from 'node:path';
import { DEMO_CSRF_HEADER, EMAIL_REGEX, WORKSPACE_HEADER } from '@acp/contracts';
import { InMemoryBlobStore, InMemoryTableStore, consoleLogger, type HttpRequest } from '@acp/core';
import { createDemoApp, type DemoApp } from '@acp/demo';
import { createHarness, INSTALLED_ADMIN, REPO_ROOT, type Harness, type LocalPerson } from './harness';
import { releaseInfo, wattlebrookContent, seedWattlebrook } from './scenario';

export const LOCAL_LABEL = 'LOCAL SERVER — in-memory storage, sign-in by header (not authentication). Never use in production.';
export const LOCAL_INSTALLED_LABEL = `${LOCAL_LABEL} Behaves as an installation: one organisation, set up by ${INSTALLED_ADMIN}; invitations are recorded but no email is really sent.`;
export const LOCAL_DEMO_LABEL = `${LOCAL_LABEL} Includes Wattlebrook Veterinary Group, a made-up organisation with synthetic figures.`;

const STATIC_ROOT = join(REPO_ROOT, 'apps', 'console', 'dist');
const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};
const CSP =
  "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; font-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'";

export interface DevServerOptions {
  port: number;
  /** Test harness only: add the made-up organisation from config/demo as a ready-made workspace. */
  demo: boolean;
  /** Behave as an installation: one organisation, set up by the administrator named at install. Not with `demo`. */
  installed?: boolean;
  /** Anonymous interactive demo (a private workspace per visitor). Mutually exclusive with `demo`. */
  interactiveDemo?: boolean;
  /**
   * Interactive demo only: emulate path-prefix hosting (e.g. '/demo') the way the outer website
   * distribution does it: requests outside the prefix are 404, the prefix is stripped, and the
   * console's <base href>, API base and cookie path use the prefix.
   */
  basePath?: string;
  host?: string;
  quiet?: boolean;
}

function readBody(req: IncomingMessage, limit = 1024 * 1024): Promise<string> {
  return new Promise((resolveBody, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > limit) {
        reject(new Error('body too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolveBody(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

/** One request header as a single string (repeated headers are ignored). */
function header(req: IncomingMessage, name: string): string | undefined {
  const v = req.headers[name];
  return typeof v === 'string' ? v : undefined;
}

function send(res: ServerResponse, status: number, headers: Record<string, string>, body: string | Buffer) {
  res.writeHead(status, { 'x-acp-local-demo': 'true', ...headers });
  res.end(body);
}

function json(res: ServerResponse, status: number, value: unknown) {
  send(res, status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }, JSON.stringify(value));
}

function serveStatic(res: ServerResponse, urlPath: string, basePath = '') {
  if (!existsSync(STATIC_ROOT)) {
    send(res, 200, { 'content-type': 'text/plain; charset=utf-8' }, `${LOCAL_LABEL}\n\nConsole not built. Run: pnpm --filter @acp/console build\n`);
    return;
  }
  const rel = normalize(decodeURIComponent(urlPath)).replace(/^([/\\])+/, '');
  let file = resolve(STATIC_ROOT, rel);
  if (!file.startsWith(STATIC_ROOT)) {
    send(res, 404, { 'content-type': 'text/plain' }, 'not found');
    return;
  }
  let isIndex = false;
  if (!existsSync(file) || statSync(file).isDirectory()) {
    // SPA fallback (but missing assets with an extension are a real 404).
    if (extname(rel) && rel.startsWith('assets/')) {
      send(res, 404, { 'content-type': 'text/plain' }, 'not found');
      return;
    }
    file = join(STATIC_ROOT, 'index.html');
    isIndex = true;
  }
  if (file.endsWith('index.html')) isIndex = true;
  const headers: Record<string, string> = {
    'content-type': MIME[extname(file)] ?? 'application/octet-stream',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    'content-security-policy': CSP,
    'cache-control': isIndex ? 'no-store' : 'public, max-age=3600',
  };
  const body = readFileSync(file);
  send(res, 200, headers, isIndex && basePath ? body.toString('utf8').replace('<base href="/" />', `<base href="${basePath}/" />`) : body);
}

export const INTERACTIVE_LABEL = 'LOCAL INTERACTIVE DEMO — in-memory storage, a made-up organisation and synthetic figures; plain HTTP for localhost only. Never use in production.';

/** Local interactive demo: the same demo entry point a demo installation deploys, on in-memory storage. */
export async function startInteractiveDemo(opts: DevServerOptions) {
  const host = opts.host ?? '127.0.0.1';
  const basePath = opts.basePath ?? '';
  if (basePath && !/^\/[a-z0-9-]+$/.test(basePath)) throw new Error('--base-path must match ^/[a-z0-9-]+$ (for example /demo)');
  const app: DemoApp = createDemoApp({
    store: new InMemoryTableStore(),
    blobs: new InMemoryBlobStore(),
    log: opts.quiet ? { info: () => undefined, warn: () => undefined, error: () => undefined } : consoleLogger,
    content: wattlebrookContent(),
    release: releaseInfo(),
    allowedOrigins: [`http://127.0.0.1:${opts.port}`, `http://localhost:${opts.port}`],
    secureCookies: false,
    cookiePath: basePath || '/',
  });
  await app.baseline(); // warm up: build the made-up organisation once
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', 'http://localhost');
      let path = url.pathname;
      if (basePath) {
        // Like the outer CloudFront function: /demo -> /demo/, strip the prefix, 404 elsewhere.
        if (path === basePath) {
          res.writeHead(301, { location: `${basePath}/` });
          res.end();
          return;
        }
        if (!path.startsWith(`${basePath}/`)) {
          json(res, 404, { error: { code: 'not_found', message: 'outside the demo base path', retryable: false } });
          return;
        }
        path = path.slice(basePath.length);
      }
      if (path === '/config.json') {
        json(res, 200, { mode: 'demo', apiUrl: basePath });
        return;
      }
      if (path === '/local/info') {
        json(res, 200, { data: { local: false } }); // not the header sign-in server
        return;
      }
      if (path.startsWith('/local/')) {
        json(res, 404, { error: { code: 'not_found', message: 'route not found', retryable: false } });
        return;
      }
      if (path.startsWith('/api/') || path.startsWith('/demo/')) {
        const rawBody = req.method === 'GET' || req.method === 'HEAD' ? undefined : await readBody(req, 64 * 1024);
        const out = await app.handle({
          method: req.method ?? 'GET',
          path,
          query: Object.fromEntries(url.searchParams),
          headers: {
            cookie: req.headers.cookie,
            origin: header(req, 'origin'),
            [DEMO_CSRF_HEADER]: header(req, DEMO_CSRF_HEADER),
            [WORKSPACE_HEADER]: header(req, WORKSPACE_HEADER),
          },
          rawBody: rawBody || undefined,
        });
        res.writeHead(out.status, { ...out.headers, 'x-acp-local-demo': 'interactive', ...(out.cookies.length ? { 'set-cookie': out.cookies } : {}) });
        res.end(out.body);
        return;
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        json(res, 405, { error: { code: 'not_found', message: 'method not allowed' } });
        return;
      }
      serveStatic(res, path, basePath);
    } catch (e) {
      json(res, 500, { error: { code: 'internal_error', message: e instanceof Error ? e.message : 'error', retryable: false } });
    }
  });
  await new Promise<void>((r) => server.listen(opts.port, host, r));
  if (!opts.quiet) {
    console.log(`[acp-local] ${INTERACTIVE_LABEL}`);
    console.log(`[acp-local] listening on http://${host}:${opts.port}${basePath}/ (interactive demo)`);
  }
  return { server, app, close: () => new Promise<void>((r) => server.close(() => r())) };
}

const USER_ID = /^[a-z][a-z0-9-]{1,39}$/;

/** `POST /local/users`: adds a test person, or changes one (for example to confirm their address). Local server only. */
function addLocalPerson(h: Harness, body: Record<string, unknown>): LocalPerson {
  const userId = typeof body.userId === 'string' ? body.userId : '';
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  if (!USER_ID.test(userId)) throw new Error('userId must be 2-40 lower-case letters, digits or hyphens, starting with a letter');
  if (email.length > 254 || !EMAIL_REGEX.test(email)) throw new Error('a valid email address is required');
  if (h.people.some((p) => p.email === email && p.userId !== userId)) throw new Error('that address belongs to another test person');
  const displayName = typeof body.displayName === 'string' && body.displayName.trim() ? body.displayName.trim().slice(0, 100) : userId;
  return h.addPerson({ userId, email, displayName, emailVerified: body.emailVerified !== false, note: 'Added while the server was running.' });
}

/** Starts whichever of the two servers the options ask for. */
export async function startDevServer(opts: DevServerOptions) {
  return opts.interactiveDemo ? startInteractiveDemo(opts) : startLocalServer(opts);
}

/** The product on in-memory storage, with sign-in by the `x-acp-dev-user` header. */
export async function startLocalServer(opts: DevServerOptions) {
  if (opts.installed && opts.demo) throw new Error('--installed and --demo cannot be combined: an installation holds one organisation');
  const h = createHarness(opts.installed ? { adminEmail: INSTALLED_ADMIN } : {});
  const seeded = opts.demo ? await seedWattlebrook(h) : undefined;
  const label = opts.demo ? LOCAL_DEMO_LABEL : opts.installed ? LOCAL_INSTALLED_LABEL : LOCAL_LABEL;
  const log = (msg: string) => {
    if (!opts.quiet) console.log(`[acp-local] ${msg}`);
  };

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', 'http://localhost');
      const path = url.pathname;
      if (path === '/local/info') {
        json(res, 200, { data: { local: true, label, demo: opts.demo, installed: Boolean(opts.installed), demoWorkspaceId: seeded?.workspaceId ?? null } });
        return;
      }
      if (path === '/local/users') {
        if (req.method === 'POST') {
          // Only this server's own pages may add people (another site open in the browser may not).
          const origin = header(req, 'origin');
          if (origin !== undefined && origin !== `http://${req.headers.host ?? ''}`) {
            json(res, 403, { error: { code: 'forbidden', message: 'cross-site requests are not accepted', retryable: false } });
            return;
          }
          try {
            json(res, 201, { data: addLocalPerson(h, JSON.parse((await readBody(req, 4096)) || '{}') as Record<string, unknown>) });
          } catch (e) {
            json(res, 422, { error: { code: 'validation_failed', message: e instanceof Error ? e.message : 'invalid request', retryable: false } });
          }
          return;
        }
        json(res, 200, { data: h.people });
        return;
      }
      if (path === '/config.json') {
        json(res, 200, { mode: 'local', apiUrl: '' });
        return;
      }
      if (path.startsWith('/api/')) {
        const rawBody = req.method === 'GET' || req.method === 'HEAD' ? undefined : await readBody(req);
        const workspace = header(req, WORKSPACE_HEADER);
        const request: HttpRequest = {
          method: req.method ?? 'GET',
          path,
          query: Object.fromEntries(url.searchParams),
          // Of the request's headers only the workspace choice reaches the product.
          headers: workspace === undefined ? {} : { [WORKSPACE_HEADER]: workspace },
          rawBody: rawBody || undefined,
          // Simulated sign-in: an unknown or missing name is nobody, and gets a 401.
          claims: h.claimsFor(header(req, 'x-acp-dev-user') ?? ''),
        };
        const out = await h.handle(request);
        send(res, out.status, { ...out.headers, 'x-acp-local-demo': 'true' }, out.body);
        return;
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        json(res, 405, { error: { code: 'not_found', message: 'method not allowed' } });
        return;
      }
      serveStatic(res, path);
    } catch (e) {
      json(res, 500, { error: { code: 'internal_error', message: e instanceof Error ? e.message : 'error', retryable: false } });
    }
  });

  await new Promise<void>((r) => server.listen(opts.port, opts.host ?? '127.0.0.1', r));
  log(label);
  log(`listening on http://${opts.host ?? '127.0.0.1'}:${opts.port}${opts.demo ? ' (with the Wattlebrook Veterinary Group workspace)' : opts.installed ? ' (as an installation: no organisation yet)' : ' (no workspaces yet)'}`);
  log(`sign in as: ${h.people.map((p) => p.userId).join(', ')}`);
  return { server, harness: h, seeded, close: () => new Promise<void>((r) => server.close(() => r())) };
}
