// SPDX-License-Identifier: Apache-2.0
// LOCAL DEVELOPMENT AND TEST HARNESS ONLY. Runs the real router and handlers in-process on in-memory storage, with
// the same tenancy as an installation (membership records decide who sees what). By default it keeps many test
// organisations side by side, which an installation never does; `adminEmail` makes it behave as an installation
// (one organisation, set up by that address, joined by invitation). Sign-in is simulated: a request is made "as"
// one of a few test people. This is not authentication and is never deployed; in AWS identity comes only from
// the API Gateway authoriser.
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WORKSPACE_HEADER } from '@acp/contracts';
import { createLocalContext, createRouter, handlers, hostedTenancy, type AgentConnector, type Clock, type HttpRequest, type HttpResponse, type LocalContext, type VerifiedClaims } from '@acp/core';

export const REPO_ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..', '..');
/** The made-up organisation used by the interactive demo and by `--demo` (see config/demo/README.md). */
export const DEMO_CONTENT_DIR = join(REPO_ROOT, 'config', 'demo');

/** Someone who can sign in to the local server. */
export interface LocalPerson {
  userId: string;
  displayName: string;
  email: string;
  /** False stands for an account whose address the sign-in service has not verified. */
  emailVerified: boolean;
  title?: string;
  /** What this person is useful for when trying things out. */
  note?: string;
}

/** The test people a fresh local server starts with. None of them belongs to a workspace yet. */
export const LOCAL_PEOPLE: LocalPerson[] = [
  { userId: 'alex', displayName: 'Alex Morgan', email: 'alex@example.org', emailVerified: true, note: 'No workspace yet: can create one.' },
  { userId: 'sam', displayName: 'Sam Rivera', email: 'sam@example.org', emailVerified: true, note: 'No workspace yet: invite sam@example.org, then accept as Sam.' },
  { userId: 'jordan', displayName: 'Jordan Lee', email: 'jordan@example.org', emailVerified: true, note: 'No workspace yet.' },
  { userId: 'casey', displayName: 'Casey Wright', email: 'casey@example.org', emailVerified: false, note: 'Address not confirmed: cannot create a workspace or accept an invitation.' },
];

/** The same four people when the server behaves as an installation: Alex is the administrator named at install. */
export const INSTALLED_ADMIN = 'alex@example.org';
export const INSTALLED_PEOPLE: LocalPerson[] = [
  { userId: 'alex', displayName: 'Alex Morgan', email: INSTALLED_ADMIN, emailVerified: true, note: 'Named as the first administrator at install: sets the organisation up.' },
  { userId: 'sam', displayName: 'Sam Rivera', email: 'sam@example.org', emailVerified: true, note: 'Not invited yet: invite sam@example.org as Alex, then accept as Sam.' },
  { userId: 'jordan', displayName: 'Jordan Lee', email: 'jordan@example.org', emailVerified: true, note: 'Has an account and no invitation: can do nothing.' },
  { userId: 'casey', displayName: 'Casey Wright', email: 'casey@example.org', emailVerified: false, note: 'Address not verified: cannot accept an invitation.' },
];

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
  del<T = any>(path: string, body?: unknown): Promise<ApiResult<T>>;
}

export interface Harness {
  /** The shared (unscoped) context: every workspace lives inside its storage. */
  root: LocalContext;
  handle: (req: HttpRequest) => Promise<HttpResponse>;
  /** Everyone who can sign in, in the order they were added. */
  people: LocalPerson[];
  /** Adds someone who can sign in, or changes them (for example to confirm their address). */
  addPerson(p: LocalPerson): LocalPerson;
  /** The sign-in details the router sees for a person, or undefined for a stranger. */
  claimsFor(userId: string): VerifiedClaims | undefined;
  /** Calls the API as a person, optionally naming the workspace the request is for. */
  as(userId: string, workspaceId?: string): Api;
}

export function createHarness(opts: { clock?: Clock; people?: LocalPerson[]; adminEmail?: string; /** A simulated connection to AWS agents. */ agents?: AgentConnector } = {}): Harness {
  const root = createLocalContext({ clock: opts.clock, installation: opts.adminEmail ? { singleOrganisation: { adminEmail: opts.adminEmail } } : {} });
  if (opts.agents) root.agents = opts.agents;
  const handle = createRouter(root, { handlers, tenancy: hostedTenancy() });
  const people = new Map<string, LocalPerson>();
  const addPerson = (p: LocalPerson): LocalPerson => {
    const person = { ...p, email: p.email.trim().toLowerCase() };
    people.set(person.userId, person);
    // The directory stands in for the sign-in service: it is the only source of a verified address.
    root.directory.add(person.userId, person.email, person.emailVerified);
    return person;
  };
  for (const p of opts.people ?? (opts.adminEmail ? INSTALLED_PEOPLE : LOCAL_PEOPLE)) addPerson(p);
  const claimsFor = (userId: string): VerifiedClaims | undefined => {
    const p = people.get(userId);
    return p ? { sub: p.userId, username: p.userId, email: p.email, token_use: 'access' } : undefined;
  };
  const call = async (userId: string, workspaceId: string | undefined, method: string, url: string, body?: unknown): Promise<ApiResult> => {
    const [path, qs] = url.split('?');
    const res = await handle({
      method,
      path: path!,
      query: Object.fromEntries(new URLSearchParams(qs ?? '')),
      headers: workspaceId === undefined ? {} : { [WORKSPACE_HEADER]: workspaceId },
      rawBody: body === undefined ? undefined : JSON.stringify(body),
      claims: claimsFor(userId),
    });
    let parsed: unknown;
    try {
      parsed = JSON.parse(res.body);
    } catch {
      parsed = res.body;
    }
    return { status: res.status, body: parsed, text: res.body };
  };
  return {
    root,
    handle,
    get people() {
      return [...people.values()];
    },
    addPerson,
    claimsFor,
    as: (userId, workspaceId) => ({
      get: (p) => call(userId, workspaceId, 'GET', p),
      post: (p, b) => call(userId, workspaceId, 'POST', p, b),
      patch: (p, b) => call(userId, workspaceId, 'PATCH', p, b),
      put: (p, b) => call(userId, workspaceId, 'PUT', p, b),
      del: (p, b) => call(userId, workspaceId, 'DELETE', p, b),
    }),
  };
}
