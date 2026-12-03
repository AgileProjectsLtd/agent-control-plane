// SPDX-License-Identifier: Apache-2.0
// Deterministic in-memory fetch for SDK tests. Never reaches the network.
import type { FetchLike } from '../src/index';

export type Call = { url: string; method: string; headers: Record<string, string>; body?: string };
export type Reply = { status: number; body?: unknown; raw?: string } | Error;

export function fakeFetch(responses: Reply[]): { fetch: FetchLike; calls: Call[] } {
  const calls: Call[] = [];
  const fetch: FetchLike = async (url, init) => {
    calls.push({ url, method: init.method, headers: init.headers, body: init.body });
    const r = responses.shift();
    if (!r) throw new Error('no more responses');
    if (r instanceof Error) throw r;
    const text = r.raw !== undefined ? r.raw : JSON.stringify(r.body);
    return { status: r.status, text: async () => text };
  };
  return { fetch, calls };
}

export const creds = { accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY' };
export const apiError = (code: string, retryable = false) => ({ error: { code, message: `m ${code}`, requestId: 'req-1', retryable } });
