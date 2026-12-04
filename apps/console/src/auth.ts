// SPDX-License-Identifier: Apache-2.0
// Sign-in. Hosted service: the sign-in pages of Amazon Cognito (OAuth 2.0 authorization code + PKCE, no client
// secret, access token kept in memory only); people create their own account there with an email address and a
// password. Local server: a labelled identity switcher that sends `x-acp-dev-user` (not authentication).
import { withBase } from './base';

export interface RuntimeConfig {
  /** cognito: production sign-in. local: local demo server. demo: anonymous interactive demo installation. */
  mode: 'cognito' | 'local' | 'demo';
  apiUrl: string;
  cognitoDomain?: string;
  clientId?: string;
  redirectUri?: string;
  localLabel?: string;
  /** Local server only: the ready-made workspace for a made-up organisation, when the server was started with one. */
  exampleWorkspaceId?: string;
  installUrl?: string;
  sourceUrl?: string;
  /** Demo only: the website the demo is part of; the console's logo leads back to it. */
  homeUrl?: string;
}

/** A made-up person offered by the local server's identity switcher. */
export interface DemoUser {
  userId: string;
  label: string;
  /** What the local server says about them, e.g. their roles or that they have no workspace yet. */
  note?: string;
  email?: string;
}

let accessToken: string | null = null;
let devUser: string | null = null;
let config: RuntimeConfig | null = null;
/** Interactive demo CSRF token (memory only; the session itself is an HttpOnly cookie). */
let demoCsrf: string | null = null;
export const setDemoCsrf = (t: string | null) => {
  demoCsrf = t;
};

const VERIFIER_KEY = 'acp.pkce.verifier';
const STATE_KEY = 'acp.pkce.state';
const DEV_USER_KEY = 'acp.local.user';

export const getConfig = () => config;
export const getAccessToken = () => accessToken;
export const getDevUser = () => devUser;

export function setDevUser(userId: string | null) {
  devUser = userId;
  try {
    if (userId) sessionStorage.setItem(DEV_USER_KEY, userId);
    else sessionStorage.removeItem(DEV_USER_KEY);
  } catch {
    // storage unavailable: identity lasts for this page only
  }
}

export function authHeaders(method = 'GET'): Record<string, string> {
  if (config?.mode === 'demo') return method !== 'GET' && demoCsrf ? { 'x-acp-csrf': demoCsrf } : {};
  if (config?.mode === 'local') return devUser ? { 'x-acp-dev-user': devUser } : {};
  return accessToken ? { authorization: `Bearer ${accessToken}` } : {};
}

function b64url(bytes: ArrayBuffer | Uint8Array): string {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let s = '';
  arr.forEach((b) => (s += String.fromCharCode(b)));
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function randomString(n = 48): string {
  const bytes = new Uint8Array(n);
  crypto.getRandomValues(bytes);
  return b64url(bytes);
}

async function challenge(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return b64url(digest);
}

/** Loads runtime configuration: local demo server first, then /config.json published by the CDK stack. */
export async function loadRuntimeConfig(): Promise<RuntimeConfig> {
  try {
    const info = await fetch(withBase('/local/info'), { headers: { accept: 'application/json' } });
    if (info.ok && (info.headers.get('content-type') ?? '').includes('json')) {
      const body = (await info.json()) as { data?: { local?: boolean; label?: string; demoWorkspaceId?: string | null } };
      if (body.data?.local) {
        config = { mode: 'local', apiUrl: '', localLabel: body.data.label, exampleWorkspaceId: body.data.demoWorkspaceId ?? undefined };
        try {
          devUser = sessionStorage.getItem(DEV_USER_KEY);
        } catch {
          devUser = null;
        }
        return config;
      }
    }
  } catch {
    // not the local server
  }
  const res = await fetch(withBase('/config.json'), { cache: 'no-store' });
  if (!res.ok) throw new Error('console configuration (/config.json) is unavailable');
  const c = (await res.json()) as Partial<RuntimeConfig>;
  if (c.mode === 'demo') {
    config = { mode: 'demo', apiUrl: (c.apiUrl ?? '').replace(/\/$/, ''), installUrl: c.installUrl, sourceUrl: c.sourceUrl, homeUrl: c.homeUrl };
    return config;
  }
  if (!c.cognitoDomain || !c.clientId) throw new Error('console configuration is incomplete');
  config = {
    mode: 'cognito',
    apiUrl: (c.apiUrl ?? '').replace(/\/$/, ''),
    cognitoDomain: c.cognitoDomain.replace(/^https?:\/\//, '').replace(/\/$/, ''),
    clientId: c.clientId,
    redirectUri: c.redirectUri ?? `${window.location.origin}${withBase('/')}`,
  };
  return config;
}

/** Sends the browser to the sign-in page, or with `createAccount` to the page where a new account is made. */
export async function signIn(opts: { createAccount?: boolean } = {}): Promise<void> {
  if (!config || config.mode !== 'cognito') return;
  const verifier = randomString(64);
  const state = randomString(24);
  sessionStorage.setItem(VERIFIER_KEY, verifier);
  sessionStorage.setItem(STATE_KEY, state);
  const params = new URLSearchParams({
    response_type: 'code',
    client_id: config.clientId!,
    redirect_uri: config.redirectUri!,
    scope: 'openid email profile',
    state,
    code_challenge: await challenge(verifier),
    code_challenge_method: 'S256',
  });
  window.location.assign(`https://${config.cognitoDomain}/${opts.createAccount ? 'signup' : 'oauth2/authorize'}?${params.toString()}`);
}

/** Completes the redirect leg when ?code= is present. Returns true if signed in. */
export async function completeSignIn(): Promise<boolean> {
  if (!config || config.mode !== 'cognito') return false;
  const url = new URL(window.location.href);
  const code = url.searchParams.get('code');
  const state = url.searchParams.get('state');
  if (!code) return Boolean(accessToken);
  const expected = sessionStorage.getItem(STATE_KEY);
  const verifier = sessionStorage.getItem(VERIFIER_KEY);
  sessionStorage.removeItem(STATE_KEY);
  sessionStorage.removeItem(VERIFIER_KEY);
  window.history.replaceState(null, '', url.pathname);
  if (!expected || state !== expected || !verifier) throw new Error('sign-in state mismatch; please sign in again');
  const res = await fetch(`https://${config.cognitoDomain}/oauth2/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'authorization_code', client_id: config.clientId!, code, redirect_uri: config.redirectUri!, code_verifier: verifier }).toString(),
  });
  if (!res.ok) throw new Error('token exchange failed');
  const tokens = (await res.json()) as { access_token?: string };
  accessToken = tokens.access_token ?? null;
  return Boolean(accessToken);
}

export function signOut(): void {
  accessToken = null;
  if (config?.mode === 'local') {
    setDevUser(null);
    window.location.assign(withBase('/'));
    return;
  }
  if (config?.cognitoDomain) {
    const params = new URLSearchParams({ client_id: config.clientId!, logout_uri: config.redirectUri! });
    window.location.assign(`https://${config.cognitoDomain}/logout?${params.toString()}`);
  }
}

export async function listDemoUsers(): Promise<DemoUser[]> {
  const res = await fetch(withBase('/local/users'));
  if (!res.ok) return [];
  const users = ((await res.json()) as { data?: Array<{ userId: string; displayName?: string; label?: string; email?: string; note?: string }> }).data ?? [];
  return users.map((u) => ({ userId: u.userId, label: u.displayName ?? u.label ?? u.userId, email: u.email, note: u.note }));
}
