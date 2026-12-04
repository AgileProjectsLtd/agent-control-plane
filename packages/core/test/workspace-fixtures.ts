// SPDX-License-Identifier: Apache-2.0
// Shared setup for the workspace, membership and tenancy tests: the real router and handlers over the in-memory
// store, with the hosted tenancy (membership records decide the workspace). Nothing here is AWS evidence.
import { expect } from 'vitest';
import { WORKSPACE_HEADER } from '@acp/contracts';
import { createLocalContext, type LocalContext } from '../src/local-context';
import { createRouter } from '../src/http';
import { hostedTenancy } from '../src/tenancy';
import { handlers } from '../src/api/handlers';

export const START = '2026-12-02T10:00:00.000Z';
export const DAY_MS = 86_400_000;

export interface TestClock {
  now(): Date;
  advance(ms: number): void;
}
export const testClock = (iso = START): TestClock => {
  let t = new Date(iso).getTime();
  return { now: () => new Date(t), advance: (ms) => void (t += ms) };
};

export interface Reply {
  status: number;
  /** The parsed JSON body; undefined for a download. */
  body: any;
  text: string;
}

export interface World {
  root: LocalContext;
  clock: TestClock;
  /** Registers a person with the sign-in service (address verified unless told otherwise) and returns their id. */
  person(userId: string, opts?: { email?: string; verified?: boolean }): string;
  /** An API client for a signed-in person, optionally naming a workspace. */
  as(userId: string, workspaceId?: string): Client;
  /** Signs a founder up and creates a workspace through the API. */
  workspace(founder: string, name?: string): Promise<string>;
  /** Invites and accepts through the API. */
  join(workspaceId: string, admin: string, userId: string, roles?: string[]): Promise<void>;
}

export interface Client {
  get(path: string): Promise<Reply>;
  post(path: string, body?: unknown): Promise<Reply>;
  put(path: string, body?: unknown): Promise<Reply>;
  del(path: string, body?: unknown): Promise<Reply>;
}

export function world(): World {
  const clock = testClock();
  const root = createLocalContext({ clock });
  const handle = createRouter(root, { handlers, tenancy: hostedTenancy() });
  const call = async (userId: string, workspaceId: string | undefined, method: string, url: string, body?: unknown): Promise<Reply> => {
    const [path, qs = ''] = url.split('?');
    const res = await handle({
      method,
      path: path!,
      query: Object.fromEntries(new URLSearchParams(qs)),
      headers: workspaceId === undefined ? {} : { [WORKSPACE_HEADER]: workspaceId },
      rawBody: body === undefined ? undefined : JSON.stringify(body),
      claims: { sub: userId, username: userId, token_use: 'access' },
    });
    const json = (res.headers['content-type'] ?? '').startsWith('application/json');
    return { status: res.status, body: json && res.body ? JSON.parse(res.body) : undefined, text: res.body };
  };
  const w: World = {
    root,
    clock,
    person(userId, opts = {}) {
      root.directory.add(userId, opts.email ?? `${userId}@example.org`, opts.verified ?? true);
      return userId;
    },
    as: (userId, workspaceId) => ({
      get: (path) => call(userId, workspaceId, 'GET', path),
      post: (path, body) => call(userId, workspaceId, 'POST', path, body),
      put: (path, body) => call(userId, workspaceId, 'PUT', path, body),
      del: (path, body) => call(userId, workspaceId, 'DELETE', path, body),
    }),
    async workspace(founder, name = `${founder} organisation`) {
      if (!root.directory.users.has(founder)) w.person(founder);
      const r = await w.as(founder).post('/api/v1/workspaces', { name, currency: 'AUD' });
      expect(r.status, JSON.stringify(r.body)).toBe(201);
      return r.body.data.workspaceId as string;
    },
    async join(workspaceId, admin, userId, roles = ['owner']) {
      if (!root.directory.users.has(userId)) w.person(userId);
      const email = root.directory.users.get(userId)!.email;
      const inv = await w.as(admin, workspaceId).post('/api/v1/invitations', { email, roles });
      expect(inv.status, JSON.stringify(inv.body)).toBe(201);
      const acc = await w.as(userId).post(`/api/v1/invitations/${inv.body.data.invitationId}/accept`);
      expect(acc.status, JSON.stringify(acc.body)).toBe(200);
    },
  };
  return w;
}

/** A valid body for registering a use case. */
export const useCaseBody = (id: string, extra: Record<string, unknown> = {}) => ({
  card: { id, name: `Use case ${id}`, type: 'assistant', provider: 'Example Provider', businessUnitId: 'whole-organisation', risk: 'low', purpose: 'Drafts replies for staff to check.', dataCategories: ['internal'], ...extra },
});

export const errorOf = async (p: Promise<unknown>): Promise<any> => p.then(() => { throw new Error('expected an error'); }, (e) => e);
