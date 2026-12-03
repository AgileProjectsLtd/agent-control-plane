// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { MAX_RETRIES, RETRY_MS, startFailure } from '../src/demoStart';

const refused = (message: string, code = 'rate_limited') => ({ status: 429, code, message });

describe('why the interactive demo did not start', () => {
  it('is capacity only when the demo service refuses a new session', () => {
    expect(startFailure('session', refused('The demo is at capacity (all workspaces in use). Please try again in a few minutes.'), 0)).toEqual({
      kind: 'capacity',
      message: 'The demo is at capacity (all workspaces in use). Please try again in a few minutes.',
    });
  });

  it('is too many requests, retried by itself, when an existing workspace has used its allowance', () => {
    expect(startFailure('workspace', refused('Too many requests; slow down.'), 0)).toEqual({ kind: 'throttled', retryInMs: RETRY_MS });
    expect(startFailure('workspace', refused('Too many requests; slow down.'), MAX_RETRIES - 1)).toEqual({ kind: 'throttled', retryInMs: RETRY_MS });
  });

  it('treats throttling in front of the service as too many requests, not as capacity', () => {
    expect(startFailure('session', refused('request failed (429)', 'error'), 0)).toEqual({ kind: 'throttled', retryInMs: RETRY_MS });
    expect(startFailure('session', refused('unexpected response (429)', 'invalid_response'), 3)).toEqual({ kind: 'throttled', retryInMs: RETRY_MS });
  });

  it('retries for longer than the one-minute allowance, then leaves it to the visitor', () => {
    expect(MAX_RETRIES * RETRY_MS).toBeGreaterThan(60_000);
    expect(startFailure('workspace', refused('Too many requests; slow down.'), MAX_RETRIES)).toEqual({ kind: 'throttled' });
  });

  it('keeps the other outcomes as they were', () => {
    expect(startFailure('session', { status: 503, code: 'dependency_unavailable', message: 'The interactive demo is temporarily unavailable.' }, 0)).toEqual({ kind: 'unavailable', message: 'The interactive demo is temporarily unavailable.' });
    expect(startFailure('workspace', { status: 500, code: 'internal', message: 'boom' }, 0)).toEqual({ kind: 'error', message: 'boom' });
    expect(startFailure('session', new TypeError('Failed to fetch'), 0)).toEqual({ kind: 'error', message: 'Failed to fetch' });
    expect(startFailure('session', undefined, 0)).toEqual({ kind: 'error', message: 'The demo could not start.' });
  });
});
