// SPDX-License-Identifier: Apache-2.0
// LOCAL DEMO SERVER ONLY. Runs Agent Control Plane in-process on an in-memory store with
// simulated AWS adapters. Human identity is taken from the `x-acp-dev-user` header and
// workload identity from `x-acp-dev-role-arn`; this is NOT authentication and is never
// deployed. AWS deployments take identity exclusively from API Gateway authorizers.
import { execFileSync } from 'node:child_process';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { extname, join, normalize, resolve } from 'node:path';
import { InMemoryBlobStore, InMemoryTableStore, consoleLogger, reportingService, type HttpRequest } from '@acp/core';
import { createDemoApp, loadDemoContent, type DemoApp } from '@acp/demo';
import { createHarness, DEMO_USERS, REPO_ROOT, workloadFromRoleArn, type Harness } from './harness';
import { agentCardMarkdown, expectStatus, externalAgentRun, governedReleaseScenario } from './scenario';

export const LOCAL_LABEL = 'LOCAL DEMO SERVER — in-memory store, simulated AWS, header-based identity (not authentication). Never use in production.';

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
  demo: boolean;
  /** Anonymous interactive demo (per-visitor workspaces). Mutually exclusive with `demo`. */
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

/** Seeds clearly labelled demo data through the public API, exactly as external actors would. */
export async function seedDemo(h: Harness): Promise<void> {
  const admin = h.as('admin');
  // (a) enable demo mode via a normal, audited configuration revision.
  const current = await admin.get('/api/v1/config/deployment');
  const md = (current.body.data.markdown as string).replace('demoMode: false', 'demoMode: true');
  const up = expectStatus(await admin.post('/api/v1/config/deployment/revisions', { markdown: md }), 201, 'upload deployment revision') as any;
  const manifest = await admin.get('/api/v1/config');
  expectStatus(
    await admin.post('/api/v1/config/deployment/activate', { revision: up.data.meta.revision, expectedManifestRevision: manifest.body.meta.manifest.revision, reason: 'enable labelled demo mode' }),
    200,
    'activate demo mode',
  );
  // (b) governed release + simulated external runs.
  const s = await governedReleaseScenario(h);
  const runs = [];
  for (let i = 1; i <= 3; i++) runs.push(await externalAgentRun(h, s.prodRoleArn, s.prodRoleId, `demo-task-${i}`));
  const approver = h.as('approver');
  const first = runs[0]!;
  const ap = await approver.get(`/api/v1/approvals/${first.approvalId}`);
  expectStatus(await approver.post(`/api/v1/approvals/${first.approvalId}/decision`, { decision: 'approve', payloadHash: ap.body.data.payloadHash, comment: 'Demo approval' }), 200, 'approve demo email');
  const agent = h.role(s.prodRoleArn, s.prodRoleId);
  for (const [i, r] of runs.entries()) {
    expectStatus(await agent.post(`/agent/v1/runs/${r.runId}/outcomes`, { outcomeId: `outcome-${i}`, type: 'reviewed_invoice_accepted', success: i !== 2 }), 201, 'outcome');
    expectStatus(await agent.post(`/agent/v1/runs/${r.runId}/complete`, { technicalStatus: i === 2 ? 'failed' : 'succeeded', functionalStatus: i === 2 ? 'failed' : 'passed' }), 200, 'complete run');
  }
  // One sandbox run left running so the workspace shows an active run.
  // A new candidate under sandbox test, with one sandbox run still running.
  expectStatus(
    await h.as('owner').post(`/api/v1/agents/${s.agentId}/versions`, { version: '1.1.0', artifactDigest: 'b'.repeat(64), sourceCommit: 'def5678' }),
    201,
    'create candidate 1.1.0',
  );
  expectStatus(await h.as('owner').post(`/api/v1/agents/${s.agentId}/versions/1.1.0/test`), 200, 'request sandbox test');
  const sbx = h.role(s.sandboxRoleArn, s.sandboxRoleId);
  expectStatus(await sbx.post('/agent/v1/runs', { idempotencyKey: 'demo-sandbox-run' }), [200, 201], 'sandbox run');
  // Benefits: one monetary (validated), one capacity claim pending review.
  const today = new Date().toISOString().slice(0, 10);
  const monthStart = `${today.slice(0, 7)}-01`;
  const b1 = expectStatus(
    await h.as('owner').post(`/api/v1/agents/${s.agentId}/benefits`, {
      type: 'realised_cost_saving',
      periodStart: monthStart,
      periodEnd: today,
      quantity: 40,
      unit: 'invoices',
      unitValueMicroUsd: 2_500_000,
      evidence: 'Demo: 40 synthetic invoices reviewed without manual rework.',
      assumptions: 'Demo assumption: 2.50 USD rework cost avoided per invoice.',
      attributionRef: 'demo-ben-001',
    }),
    201,
    'benefit 1',
  ) as any;
  expectStatus(await h.as('cfo').post(`/api/v1/benefits/${b1.data.benefitId}/validate`, { decision: 'approve', comment: 'Demo validation' }), 200, 'validate benefit');
  expectStatus(
    await h.as('owner').post(`/api/v1/agents/${s.agentId}/benefits`, {
      type: 'capacity_released',
      periodStart: monthStart,
      periodEnd: today,
      quantity: 12,
      unit: 'hours',
      unitValueMicroUsd: null,
      evidence: 'Demo: analyst hours released (synthetic).',
      assumptions: 'Demo assumption: 18 minutes per invoice.',
      attributionRef: 'demo-ben-002',
    }),
    201,
    'benefit 2',
  );
  // A second, draft-only agent in another business unit.
  const draft = agentCardMarkdown({ id: 'ops-triage', businessUnitId: 'operations' })
    .replace('name: Invoice Review Agent', 'name: Operations Triage Agent (demo)')
    .replace('permissionsRef: invoice-review-permissions\n', '');
  expectStatus(await h.as('owner').post('/api/v1/agents', { markdown: draft }), 201, 'register draft agent');
  await reportingService.runAggregation(h.ctx);
}

export const INTERACTIVE_LABEL = 'LOCAL INTERACTIVE DEMO — in-memory store, fictional company, simulated agents and costs; plain HTTP for localhost only. Never use in production.';

function releaseInfo(): { version: string; sourceCommit: string | null } {
  const version = (JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8')) as { version: string }).version;
  try {
    return { version, sourceCommit: execFileSync('git', ['-C', REPO_ROOT, 'rev-parse', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || null };
  } catch {
    return { version, sourceCommit: null };
  }
}

/** Local interactive demo: the same demo entry point a demo installation deploys, on in-memory storage. */
async function startInteractiveDemo(opts: DevServerOptions) {
  const host = opts.host ?? '127.0.0.1';
  const basePath = opts.basePath ?? '';
  if (basePath && !/^\/[a-z0-9-]+$/.test(basePath)) throw new Error('--base-path must match ^/[a-z0-9-]+$ (for example /demo)');
  const app: DemoApp = createDemoApp({
    store: new InMemoryTableStore(),
    blobs: new InMemoryBlobStore(),
    log: opts.quiet ? { info: () => undefined, warn: () => undefined, error: () => undefined } : consoleLogger,
    content: loadDemoContent(join(REPO_ROOT, 'config', 'demo')),
    release: releaseInfo(),
    allowedOrigins: [`http://127.0.0.1:${opts.port}`, `http://localhost:${opts.port}`],
    secureCookies: false,
    cookiePath: basePath || '/',
  });
  await app.baseline(); // warm up: build the fictional company once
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
        json(res, 200, { data: { local: false } }); // not the single-tenant local server
        return;
      }
      if (path.startsWith('/local/') || path.startsWith('/agent/') || path.startsWith('/deploy/')) {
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
            origin: typeof req.headers.origin === 'string' ? req.headers.origin : undefined,
            'x-acp-csrf': typeof req.headers['x-acp-csrf'] === 'string' ? req.headers['x-acp-csrf'] : undefined,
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

export async function startDevServer(opts: DevServerOptions) {
  if (opts.interactiveDemo) return startInteractiveDemo(opts);
  const h = await createHarness();
  if (opts.demo) await seedDemo(h);
  const log = (msg: string) => {
    if (!opts.quiet) console.log(`[acp-local] ${msg}`);
  };

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', 'http://localhost');
      const path = url.pathname;
      if (path === '/local/info') {
        json(res, 200, { data: { local: true, label: LOCAL_LABEL, demo: opts.demo } });
        return;
      }
      if (path === '/local/users') {
        json(res, 200, { data: DEMO_USERS.map((u) => ({ userId: u.userId, label: u.label, groups: u.groups })) });
        return;
      }
      if (path === '/config.json') {
        json(res, 200, { mode: 'local', apiUrl: '' });
        return;
      }
      if (path.startsWith('/api/') || path.startsWith('/agent/') || path.startsWith('/deploy/')) {
        const rawBody = req.method === 'GET' || req.method === 'HEAD' ? undefined : await readBody(req);
        const request: HttpRequest = {
          method: req.method ?? 'GET',
          path,
          query: Object.fromEntries(url.searchParams),
          headers: {},
          rawBody: rawBody || undefined,
        };
        if (path.startsWith('/api/')) {
          const userId = String(req.headers['x-acp-dev-user'] ?? '');
          const u = h.ctx.directory.users.get(userId);
          if (u) request.claims = { sub: u.userId, username: u.userId, email: u.email, token_use: 'access', groups: u.groups };
        } else {
          const roleArn = String(req.headers['x-acp-dev-role-arn'] ?? '');
          if (roleArn) {
            try {
              const roleId = req.headers['x-acp-dev-role-id'] ? String(req.headers['x-acp-dev-role-id']) : undefined;
              request.workload = workloadFromRoleArn(roleArn, roleId);
            } catch {
              // leave unauthenticated
            }
          }
        }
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

  // Keep aggregates fresh (~ every minute locally).
  const timer = setInterval(() => {
    reportingService.runAggregation(h.ctx).catch(() => undefined);
  }, 60_000);
  timer.unref();

  await new Promise<void>((r) => server.listen(opts.port, opts.host ?? '127.0.0.1', r));
  log(LOCAL_LABEL);
  log(`listening on http://${opts.host ?? '127.0.0.1'}:${opts.port}${opts.demo ? ' (demo data seeded)' : ' (fresh installation)'}`);
  return {
    server,
    harness: h,
    close: () =>
      new Promise<void>((r) => {
        clearInterval(timer);
        server.close(() => r());
      }),
  };
}
