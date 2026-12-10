// SPDX-License-Identifier: Apache-2.0
import type { ReasonCode } from '@acp/contracts';

const STATUS: Partial<Record<ReasonCode, number>> = {
  unauthenticated: 401,
  not_found: 404,
  conflict: 409,
  validation_failed: 422,
  config_invalid: 422,
  payload_too_large: 413,
  rate_limited: 429,
  rule_blocked: 409,
  workspace_required: 400,
  dependency_unavailable: 503,
  config_unavailable: 503,
  internal_error: 500,
};

const RETRYABLE = new Set<ReasonCode>(['rate_limited', 'dependency_unavailable', 'config_unavailable']);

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
/** A switched-on rule stops this step. `ruleId` names it so the console can explain and link to the rule. */
export const ruleBlocked = (ruleId: string, message: string) => new AcpError('rule_blocked', message, { status: 409, details: { ruleId } });
/** Optimistic-concurrency retries exhausted: a retryable 409. */
export const contention = (message: string) => new AcpError('conflict', message, { status: 409, retryable: true });

/**
 * For an error about an identifier that was not recognised: names it when it is shaped like an identifier.
 * Anything else a caller sent in its place (free text, an object, nothing at all) is not repeated back.
 */
export const namedId = (v: unknown): string => (typeof v === 'string' && /^[a-z0-9][a-z0-9_-]{0,63}$/.test(v) ? ` "${v}"` : '');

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
