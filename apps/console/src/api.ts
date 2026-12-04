// SPDX-License-Identifier: Apache-2.0
// Typed client for the API (/api/v1). Responses use {data, meta}; errors use
// {error:{code,message,requestId,retryable,details}}. Every request names the workspace it is for.
import { WORKSPACE_HEADER } from '@acp/contracts';
import { authHeaders, getConfig } from './auth';
import { getWorkspaceId } from './workspace';

/** Who is asking and for which workspace. */
export function requestHeaders(method = 'GET'): Record<string, string> {
  const workspaceId = getWorkspaceId();
  return { ...authHeaders(method), ...(workspaceId ? { [WORKSPACE_HEADER]: workspaceId } : {}) };
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly requestId?: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export interface Envelope<T> {
  data: T;
  meta?: Record<string, unknown> & { nextCursor?: string; count?: number };
}

const base = () => getConfig()?.apiUrl ?? '';
/** Demo sessions use an HttpOnly cookie; other modes never send cookies. */
export const credentialsMode = (): RequestCredentials => (getConfig()?.mode === 'demo' ? (base() ? 'include' : 'same-origin') : 'omit');

// Identical reads asked for at the same moment share one request: the cards on a screen and the screen
// itself often ask for the same list on every refresh. Nothing is kept once the response has arrived. A read never shares a request that began before a change was sent, or under
// another identity, so nobody is shown what was true before their own action.
const inFlight = new Map<string, Promise<Envelope<unknown>>>();
/** Forget reads in progress: call when who is asking has changed in a way the request headers do not show. */
export const forgetInFlight = (): void => inFlight.clear();

async function request<T>(method: string, path: string, body?: unknown): Promise<Envelope<T>> {
  if (method !== 'GET') {
    inFlight.clear();
    try {
      return await send<T>(method, path, body);
    } finally {
      inFlight.clear();
    }
  }
  const key = `${base()}${path}\n${JSON.stringify(requestHeaders('GET'))}`;
  const shared = inFlight.get(key);
  if (shared) return shared as Promise<Envelope<T>>;
  const mine: Promise<Envelope<unknown>> = send<unknown>('GET', path).finally(() => {
    if (inFlight.get(key) === mine) inFlight.delete(key);
  });
  inFlight.set(key, mine);
  return mine as Promise<Envelope<T>>;
}

/**
 * True when the server says the request named no workspace, or one this person no longer belongs to (they were
 * removed, or it was deleted). The console then returns to the list of the person's workspaces.
 */
export function workspaceLost(e: unknown): boolean {
  if (!(e instanceof ApiError)) return false;
  return e.code === 'workspace_required' || (e.status === 404 && e.code === 'not_found' && /^workspace not found/i.test(e.message));
}

let onWorkspaceLost: (() => void) | undefined;
/** Registers what happens when a request finds the workspace gone. Returns a function that removes it. */
export function whenWorkspaceLost(fn: () => void): () => void {
  onWorkspaceLost = fn;
  return () => {
    if (onWorkspaceLost === fn) onWorkspaceLost = undefined;
  };
}

async function send<T>(method: string, path: string, body?: unknown): Promise<Envelope<T>> {
  const headers: Record<string, string> = { accept: 'application/json', ...requestHeaders(method) };
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(`${base()}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), credentials: credentialsMode() });
  const text = await res.text();
  let parsed: unknown;
  try {
    parsed = text ? JSON.parse(text) : {};
  } catch {
    throw new ApiError(res.status, 'invalid_response', `unexpected response (${res.status})`);
  }
  if (!res.ok) {
    const e = (parsed as { error?: { code?: string; message?: string; requestId?: string; details?: unknown } }).error;
    const failure = new ApiError(res.status, e?.code ?? 'error', e?.message ?? `request failed (${res.status})`, e?.requestId, e?.details);
    if (path !== '/api/v1/me' && workspaceLost(failure)) onWorkspaceLost?.();
    throw failure;
  }
  return parsed as Envelope<T>;
}

/**
 * Every page of a list, joined. The API returns at most 200 rows at a time; a register can hold more. Stops
 * after ten pages, which is beyond what a workspace can hold.
 */
async function all<T>(path: string): Promise<Envelope<T[]>> {
  const first = await request<T[]>('GET', path);
  const rows = [...first.data];
  let cursor = first.meta?.nextCursor as string | undefined;
  for (let page = 1; cursor && page < 10; page++) {
    const next = await request<T[]>('GET', `${path}${path.includes('?') ? '&' : '?'}cursor=${encodeURIComponent(cursor)}`);
    rows.push(...next.data);
    cursor = next.meta?.nextCursor as string | undefined;
  }
  return { ...first, data: rows };
}

export const api = {
  all,
  get: <T>(path: string) => request<T>('GET', path),
  post: <T>(path: string, body?: unknown) => request<T>('POST', path, body ?? {}),
  put: <T>(path: string, body?: unknown) => request<T>('PUT', path, body ?? {}),
  del: <T>(path: string, body?: unknown) => request<T>('DELETE', path, body),
  data: async <T>(path: string) => (await request<T>('GET', path)).data,
};

/** Downloads an export (CSV or a card as a document) via an object URL. */
export async function download(path: string, fallbackName: string): Promise<void> {
  const res = await fetch(`${base()}${path}`, { headers: requestHeaders(), credentials: credentialsMode() });
  if (!res.ok) {
    let msg = `export failed (${res.status})`;
    try {
      msg = ((await res.json()) as { error?: { message?: string } }).error?.message ?? msg;
    } catch {
      // ignore
    }
    throw new ApiError(res.status, 'export_failed', msg);
  }
  const blob = await res.blob();
  const cd = res.headers.get('content-disposition') ?? '';
  const name = /filename="([^"]+)"/.exec(cd)?.[1] ?? fallbackName;
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Saves text the page already holds as a file, without asking the server again. */
export function saveFile(filename: string, text: string, type = 'text/plain'): void {
  const url = URL.createObjectURL(new Blob([text], { type: `${type};charset=utf-8` }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function qs(params: Record<string, string | number | undefined | null>): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : '';
}

export function issuesOf(e: unknown): Array<{ path: string; message: string; severity?: string }> {
  if (!(e instanceof ApiError)) return [];
  const d = e.details as { issues?: Array<{ path: string; message: string; severity?: string } | string> } | undefined;
  return (d?.issues ?? []).map((i) => (typeof i === 'string' ? { path: '/', message: i } : i));
}
