// SPDX-License-Identifier: Apache-2.0
// LOCAL DEMO / TEST HARNESS ONLY. Simulates human sign-in (JWT claims) and AWS SigV4
// workload identities in-process. Never deployed; AWS Lambdas take identity exclusively
// from API Gateway authorizer context.
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLocalContext, createRouter, handlers, seedFromDirectory, type HttpRequest, type HttpResponse, type LocalContext, type WorkloadPrincipal, type Clock } from '@acp/core';

export const REPO_ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..', '..');
export const DEFAULTS_DIR = join(REPO_ROOT, 'config', 'defaults');

export const DEMO_USERS: Array<{ userId: string; email: string; groups: string[]; label: string }> = [
  { userId: 'admin', email: 'admin@example.org', groups: ['acp-administrators'], label: 'Administrator' },
  { userId: 'ceo', email: 'ceo@example.org', groups: ['acp-ceo'], label: 'CEO' },
  { userId: 'cfo', email: 'cfo@example.org', groups: ['acp-cfo'], label: 'CFO' },
  { userId: 'cto', email: 'cto@example.org', groups: ['acp-cto'], label: 'CTO' },
  { userId: 'compliance', email: 'compliance@example.org', groups: ['acp-compliance'], label: 'Compliance' },
  { userId: 'owner', email: 'owner@example.org', groups: ['acp-agent-owners'], label: 'Agent owner (business)' },
  { userId: 'techowner', email: 'techowner@example.org', groups: ['acp-agent-owners'], label: 'Agent owner (technical)' },
  { userId: 'approver', email: 'approver@example.org', groups: ['acp-approvers'], label: 'Approver' },
];

export interface Harness {
  ctx: LocalContext;
  handle: (req: HttpRequest) => Promise<HttpResponse>;
  /** Calls a human API route as a seeded user. */
  as: (userId: string) => Api;
  /** Calls the machine/deploy API as a simulated assumed-role session. */
  role: (roleArn: string, roleId?: string) => Api;
}

export interface ApiResult<T = any> {
  status: number;
  body: T;
  text: string;
}
export interface Api {
  get<T = any>(path: string): Promise<ApiResult<T>>;
  post<T = any>(path: string, body?: unknown): Promise<ApiResult<T>>;
  patch<T = any>(path: string, body?: unknown): Promise<ApiResult<T>>;
  put<T = any>(path: string, body?: unknown): Promise<ApiResult<T>>;
  del<T = any>(path: string): Promise<ApiResult<T>>;
}

export function workloadFromRoleArn(roleArn: string, roleId?: string): WorkloadPrincipal {
  const m = /^arn:(aws[a-z-]*):iam::(\d{12}):role\/(?:.*\/)?([^/]+)$/.exec(roleArn);
  if (!m) throw new Error(`bad role arn ${roleArn}`);
  return { kind: 'workload', partition: m[1]!, accountId: m[2]!, roleName: m[3]!, roleId, sourceArn: `arn:${m[1]}:sts::${m[2]}:assumed-role/${m[3]}/local-session` };
}

export async function createHarness(opts: { clock?: Clock; queue?: boolean; seed?: boolean } = {}): Promise<Harness> {
  const ctx = createLocalContext({ clock: opts.clock, queue: opts.queue });
  for (const u of DEMO_USERS) ctx.directory.add(u.userId, u.email, u.groups);
  if (opts.seed !== false) await seedFromDirectory(ctx, DEFAULTS_DIR);
  const handle = createRouter(ctx, { handlers });
  const call = (base: Partial<HttpRequest>) => async (method: string, path: string, body?: unknown): Promise<ApiResult> => {
    const [p, qs] = path.split('?');
    const query = Object.fromEntries(new URLSearchParams(qs ?? ''));
    const res = await handle({ method, path: p!, query, headers: {}, rawBody: body === undefined ? undefined : JSON.stringify(body), ...base });
    let parsed: unknown;
    try {
      parsed = JSON.parse(res.body);
    } catch {
      parsed = res.body;
    }
    return { status: res.status, body: parsed, text: res.body };
  };
  const api = (base: () => Partial<HttpRequest>): Api => {
    const c = (m: string) => (path: string, body?: unknown) => call(base())(m, path, body);
    return { get: (p) => c('GET')(p), post: c('POST'), patch: c('PATCH'), put: c('PUT'), del: (p) => c('DELETE')(p) } as Api;
  };
  return {
    ctx,
    handle,
    as: (userId) =>
      api(() => {
        const u = ctx.directory.users.get(userId);
        if (!u) throw new Error(`unknown demo user ${userId}`);
        return { claims: { sub: userId, username: userId, email: u.email, token_use: 'access', groups: u.groups } };
      }),
    role: (roleArn, roleId) => api(() => ({ workload: workloadFromRoleArn(roleArn, roleId) })),
  };
}
