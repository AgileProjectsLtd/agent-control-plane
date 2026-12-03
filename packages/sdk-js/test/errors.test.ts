// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { AcpApiError, AcpTransportError, BudgetExceededError, OutcomeUnknownError, PolicyDeniedError, toApiError } from '../src/errors';

describe('toApiError', () => {
  it('uses the error envelope when present', () => {
    const e = toApiError(409, { error: { code: 'state_conflict', message: 'nope', requestId: 'r1', retryable: false, details: { a: 1 } } });
    expect(e).toBeInstanceOf(AcpApiError);
    expect(e.constructor).toBe(AcpApiError);
    expect(e).toMatchObject({ name: 'AcpApiError', status: 409, code: 'state_conflict', message: 'state_conflict: nope', requestId: 'r1', retryable: false, details: { a: 1 } });
  });

  it.each([
    [500, 'dependency_unavailable', true],
    [503, 'dependency_unavailable', true],
    [502, 'dependency_unavailable', false],
    [404, 'internal_error', false],
    [400, 'internal_error', false],
  ])('synthesises an error for status %i without an envelope', (status, code, retryable) => {
    for (const raw of [undefined, null, 'oops', 42, { message: 'no envelope' }, { error: 'string-not-object' }]) {
      const e = toApiError(status, raw);
      expect(e).toMatchObject({ status, code, retryable, message: `${code}: HTTP ${status}`, requestId: undefined });
    }
  });

  it('sanitises malformed envelope fields', () => {
    const e = toApiError(400, { error: { code: 7, message: { nested: true }, requestId: 9, retryable: 'yes' } });
    expect(e).toMatchObject({ code: 'internal_error', message: 'internal_error: HTTP 400', requestId: undefined, retryable: false });
  });

  it('caps long server messages at 500 characters', () => {
    const e = toApiError(400, { error: { code: 'validation_failed', message: 'x'.repeat(2000) } });
    expect(e.message).toBe(`validation_failed: ${'x'.repeat(500)}`);
  });

  it('classifies budget and unknown-outcome errors regardless of status', () => {
    expect(toApiError(429, { error: { code: 'budget_exceeded', message: 'm' } })).toBeInstanceOf(BudgetExceededError);
    expect(toApiError(403, { error: { code: 'budget_exceeded', message: 'm' } }).name).toBe('BudgetExceededError');
    const u = toApiError(502, { error: { code: 'outcome_unknown', message: 'm', retryable: true } });
    expect(u).toBeInstanceOf(OutcomeUnknownError);
    expect(u.name).toBe('OutcomeUnknownError');
    expect(u.retryable).toBe(true);
  });

  it('classifies policy denials only on 403', () => {
    for (const code of ['policy_denied', 'binding_revoked', 'critical_iam_drift', 'forbidden', 'run_limit_exceeded']) {
      const e = toApiError(403, { error: { code, message: 'm' } });
      expect(e).toBeInstanceOf(PolicyDeniedError);
      expect(e.name).toBe('PolicyDeniedError');
    }
    expect(toApiError(403, { error: { code: 'custom_thing_denied', message: 'm' } })).toBeInstanceOf(PolicyDeniedError);
    expect(toApiError(409, { error: { code: 'policy_denied', message: 'm' } })).not.toBeInstanceOf(PolicyDeniedError);
    expect(toApiError(403, { error: { code: 'unauthenticated', message: 'm' } })).not.toBeInstanceOf(PolicyDeniedError);
  });
});

describe('AcpTransportError', () => {
  it('carries the timeout flag', () => {
    const e = new AcpTransportError('request timed out after 5ms', true);
    expect(e).toBeInstanceOf(Error);
    expect(e.name).toBe('AcpTransportError');
    expect(e.timedOut).toBe(true);
  });
});

describe('toApiError with a null error envelope', () => {
  it('maps {"error": null} to an AcpApiError from the status instead of throwing', () => {
    const e = toApiError(503, { error: null });
    expect(e).toBeInstanceOf(AcpApiError);
    expect(e).toMatchObject({ status: 503, code: 'dependency_unavailable', retryable: true });
    expect(toApiError(400, { error: null })).toMatchObject({ status: 400, code: 'internal_error', retryable: false });
  });
});
