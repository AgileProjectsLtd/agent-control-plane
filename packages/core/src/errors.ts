// SPDX-License-Identifier: Apache-2.0
import type { ReasonCode } from '@acp/contracts';

const STATUS: Partial<Record<ReasonCode, number>> = {
  unauthenticated: 401,
  not_found: 404,
  run_not_found: 404,
  unsupported_tool: 404,
  conflict: 409,
  idempotency_conflict: 409,
  approval_not_pending: 409,
  validation_failed: 422,
  invalid_tool_input: 422,
  config_invalid: 422,
  unsupported_input: 422,
  payload_too_large: 413,
  rate_limited: 429,
  budget_exceeded: 429,
  budget_contention: 429,
  run_limit_exceeded: 429,
  concurrency_limit_exceeded: 429,
  dependency_unavailable: 503,
  config_unavailable: 503,
  provider_error: 502,
  outcome_unknown: 502,
  internal_error: 500,
};

const RETRYABLE = new Set<ReasonCode>(['rate_limited', 'budget_contention', 'dependency_unavailable', 'config_unavailable', 'concurrency_limit_exceeded']);

export class AcpError extends Error {
  readonly status: number;
  readonly retryable: boolean;
  constructor(
    readonly code: ReasonCode,
    message: string,
    opts: { status?: number; retryable?: boolean; details?: unknown } = {},
  ) {
    super(message);
    this.name = 'AcpError';
    this.status = opts.status ?? STATUS[code] ?? 403;
    this.retryable = opts.retryable ?? RETRYABLE.has(code);
    this.details = opts.details;
  }
  readonly details: unknown;
}

export const notFound = (what = 'resource') => new AcpError('not_found', `${what} not found`, { status: 404 });
export const forbidden = (message = 'forbidden') => new AcpError('forbidden', message, { status: 403 });
export const conflict = (message: string, details?: unknown) => new AcpError('conflict', message, { status: 409, details });
export const invalid = (message: string, details?: unknown) => new AcpError('validation_failed', message, { status: 422, details });
export const unauthenticated = (message = 'authentication required') => new AcpError('unauthenticated', message, { status: 401 });
/** Optimistic-concurrency retries exhausted: a retryable 409. */
export const contention = (message: string) => new AcpError('conflict', message, { status: 409, retryable: true });

/** Thrown by stores when a condition fails. Never exposed directly to clients. */
export class ConditionFailedError extends Error {
  constructor(readonly failedIndex?: number) {
    super('condition check failed');
    this.name = 'ConditionFailedError';
  }
}

/** Thrown by stores when the backing service is unavailable: callers fail closed. */
export class StoreUnavailableError extends Error {
  constructor(cause?: unknown) {
    super('authoritative storage unavailable');
    this.name = 'StoreUnavailableError';
    this.cause = cause;
  }
}
