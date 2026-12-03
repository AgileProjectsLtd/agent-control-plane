// SPDX-License-Identifier: Apache-2.0
// Typed errors. Messages never include request content (prompts, tool input).

export interface ApiErrorBody {
  code: string;
  message: string;
  requestId?: string;
  retryable?: boolean;
  details?: unknown;
}

export class AcpApiError extends Error {
  readonly code: string;
  readonly status: number;
  readonly retryable: boolean;
  readonly requestId?: string;
  readonly details?: unknown;
  constructor(status: number, body: ApiErrorBody) {
    super(`${body.code}: ${body.message}`);
    this.name = 'AcpApiError';
    this.code = body.code;
    this.status = status;
    this.retryable = body.retryable === true;
    this.requestId = body.requestId;
    this.details = body.details;
  }
}

/** 403 with a deterministic policy/grant/invariant reason. Never retried. */
export class PolicyDeniedError extends AcpApiError {
  constructor(status: number, body: ApiErrorBody) {
    super(status, body);
    this.name = 'PolicyDeniedError';
  }
}

/** Budget admission refused (429 budget_exceeded). Not retried automatically. */
export class BudgetExceededError extends AcpApiError {
  constructor(status: number, body: ApiErrorBody) {
    super(status, body);
    this.name = 'BudgetExceededError';
  }
}

/** The outcome of an external side effect or provider call is unknown. Never retried automatically. */
export class OutcomeUnknownError extends AcpApiError {
  constructor(status: number, body: ApiErrorBody) {
    super(status, body);
    this.name = 'OutcomeUnknownError';
  }
}

/** Transport-level failure (network, timeout) before a response was received. */
export class AcpTransportError extends Error {
  constructor(
    message: string,
    readonly timedOut: boolean,
  ) {
    super(message);
    this.name = 'AcpTransportError';
  }
}

const POLICY_CODES = new Set([
  'policy_denied',
  'no_matching_rule',
  'unregistered_principal',
  'binding_revoked',
  'binding_unverified',
  'principal_id_mismatch',
  'stage_mismatch',
  'critical_iam_drift',
  'agent_suspended',
  'agent_retired',
  'no_eligible_release',
  'release_not_active',
  'model_not_granted',
  'model_not_approved',
  'model_disabled',
  'model_preflight_missing',
  'model_unknown',
  'model_access_suspended',
  'price_unknown',
  'tool_not_granted',
  'tool_not_approved',
  'tool_unavailable_in_stage',
  'sandbox_real_side_effect',
  'resource_not_allowed',
  'run_limit_exceeded',
  'forbidden',
]);

export function toApiError(status: number, raw: unknown): AcpApiError {
  const body: ApiErrorBody =
    raw && typeof raw === 'object' && 'error' in raw && typeof (raw as { error: unknown }).error === 'object' && (raw as { error: unknown }).error !== null
      ? ((raw as { error: ApiErrorBody }).error)
      : { code: status >= 500 ? 'dependency_unavailable' : 'internal_error', message: `HTTP ${status}`, retryable: status >= 500 && status !== 502 };
  const safe: ApiErrorBody = {
    code: typeof body.code === 'string' ? body.code : 'internal_error',
    message: typeof body.message === 'string' ? body.message.slice(0, 500) : `HTTP ${status}`,
    requestId: typeof body.requestId === 'string' ? body.requestId : undefined,
    retryable: body.retryable === true,
    details: body.details,
  };
  if (safe.code === 'budget_exceeded') return new BudgetExceededError(status, safe);
  if (safe.code === 'outcome_unknown') return new OutcomeUnknownError(status, safe);
  if (status === 403 && POLICY_CODES.has(safe.code)) return new PolicyDeniedError(status, safe);
  if (status === 403 && safe.code.endsWith('_denied')) return new PolicyDeniedError(status, safe);
  return new AcpApiError(status, safe);
}
