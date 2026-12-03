// SPDX-License-Identifier: Apache-2.0
// Human API calls against a real installation: `Authorization: Bearer <Cognito access token>`, same result shape
// as the local harness Api. Retries throttling and transient errors; refreshes the token once on 401.
import type { Api, ApiResult } from './release';

export type Fetch = (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => Promise<{ status: number; text(): Promise<string> }>;

export function bearerApi(baseUrl: string, token: (force: boolean) => Promise<string>, fetchImpl: Fetch = fetch as unknown as Fetch, wait: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms))): Api {
  const base = baseUrl.replace(/\/+$/u, '');
  const call = async (method: string, path: string, body?: unknown): Promise<ApiResult> => {
    let force = false;
    for (let attempt = 0; ; attempt++) {
      const headers: Record<string, string> = { authorization: `Bearer ${await token(force)}`, accept: 'application/json' };
      if (body !== undefined) headers['content-type'] = 'application/json';
      const res = await fetchImpl(`${base}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
      const text = await res.text();
      if (res.status === 401 && !force) {
        force = true;
        continue;
      }
      if ((res.status === 429 || res.status === 502 || res.status === 503) && attempt < 4) {
        await wait(500 * 2 ** attempt);
        continue;
      }
      let parsed: unknown = text;
      try {
        parsed = JSON.parse(text);
      } catch {
        // non-JSON body (kept as text)
      }
      return { status: res.status, body: parsed, text };
    }
  };
  return { get: (p) => call('GET', p), post: (p, b) => call('POST', p, b) };
}
