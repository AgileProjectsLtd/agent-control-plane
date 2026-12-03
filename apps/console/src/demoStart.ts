// SPDX-License-Identifier: Apache-2.0
// What a failed start of the interactive demo means, and what the visitor is told. Kept apart
// from the React component so that the rule can be tested without a browser.

/** Which part of the start failed: asking for a session, or loading the visitor's workspace. */
export type StartStep = 'session' | 'workspace';

export type StartFailure =
  /** The demo cannot take another visitor right now. Only the demo service says this, and only when asked for a session. */
  | { kind: 'capacity'; message: string }
  /** This visitor's requests came too fast. With `retryInMs` the start is tried again by itself. */
  | { kind: 'throttled'; retryInMs?: number }
  | { kind: 'unavailable'; message: string }
  | { kind: 'error'; message: string };

/** The request allowance is counted per clock minute, so retrying for a little over a minute always reaches a new one. */
export const RETRY_MS = 5_000;
export const MAX_RETRIES = 14;

export const THROTTLED_RETRYING = 'Too many requests in the last minute. Retrying in a few seconds.';
export const THROTTLED_STUCK = 'The demo is still receiving too many requests from this browser. Close other tabs that show the demo, wait a minute, then try again.';

/**
 * A 429 has two different causes that must not be confused. The demo service refuses a new
 * session when every workspace is taken or the hourly admission quota is used: that is capacity,
 * and waiting a few seconds does not help. Every other 429 (the per-workspace request allowance
 * of an existing session, or throttling in front of the service) clears by itself within a minute.
 */
export function startFailure(step: StartStep, error: unknown, attempt: number): StartFailure {
  const e = error as { status?: unknown; code?: unknown; message?: unknown } | undefined;
  const status = typeof e?.status === 'number' ? e.status : 0;
  const message = typeof e?.message === 'string' && e.message ? e.message : 'The demo could not start.';
  if (status === 429) {
    if (step === 'session' && e?.code === 'rate_limited') return { kind: 'capacity', message };
    return attempt < MAX_RETRIES ? { kind: 'throttled', retryInMs: RETRY_MS } : { kind: 'throttled' };
  }
  if (status === 503) return { kind: 'unavailable', message };
  return { kind: 'error', message };
}
