// SPDX-License-Identifier: Apache-2.0
// Wire types (kept local so the SDK can be published without internal packages).

export type Stage = 'sandbox' | 'production';
export type ActionStatus =
  | 'allowed'
  | 'permitted'
  | 'denied'
  | 'waiting_approval'
  | 'dispatching'
  | 'succeeded'
  | 'failed'
  | 'rejected'
  | 'expired'
  | 'cancelled'
  | 'outcome_unknown';

export interface RunLimits {
  maxModelCalls: number;
  maxToolCalls: number;
  maxTotalTokens: number;
  timeoutSeconds: number;
}
export interface Run {
  /** Opaque run ID. Registering a run never starts or executes an agent. */
  id: string;
  agentId: string;
  stage: Stage;
  releaseId: string;
  limits: RunLimits;
  replayed: boolean;
}

export interface ModelPermitInput {
  /** Catalogue alias granted in the Agent Card, e.g. `primary-model`. Never a provider model ID. */
  model: string;
  /** Upper bound on input tokens for this call (used for the worst-case budget reservation). */
  maxInputTokens: number;
  /** Upper bound on output tokens; pass it to Bedrock as `inferenceConfig.maxTokens`. */
  maxOutputTokens: number;
  idempotencyKey: string;
}
/**
 * Permission for ONE model call. ACP never calls the model: the agent calls Amazon Bedrock itself with its own
 * workload role (which IAM limits to the approved models), using `invokeModelId`, passing `requestMetadata`
 * unchanged, and staying within the token limits. Report the actual usage with `reportModelUsage`; permits
 * that are not reported before `expiresAt` are charged at the full reserved amount.
 */
export interface ModelPermit {
  permitId: string;
  actionId: string;
  decision: 'allow';
  model: { ref: string; provider: string; modelId: string; inferenceProfileArn: string | null; region: string; synthetic: boolean };
  /** The model identifier to pass to Bedrock (inference profile ARN when configured, else the model ID). */
  invokeModelId: string;
  maxInputTokens: number;
  maxOutputTokens: number;
  reservedMicroUsd: number;
  expiresAt: string;
  /** Pass unchanged as Bedrock Converse `requestMetadata` so ACP can match the logged call to this permit. */
  requestMetadata: { acpPermitId: string; acpRunId: string };
  /** True when this response is an idempotent replay of an earlier permit request. */
  replayed: boolean;
}
/** Token usage of one permitted model call, as reported by the provider (e.g. Bedrock Converse `usage`). */
export interface ModelCallUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  latencyMs?: number;
  providerRequestId?: string;
}
export interface ModelUsageReport extends Partial<ModelCallUsage> {
  /** `not_called`: the model was not invoked (the reservation is released). */
  status: 'succeeded' | 'failed' | 'not_called';
}
export interface UsageSummary {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  costMicroUsd: number;
  costIncomplete: boolean;
  tokensSource: 'provider_reported' | 'agent_reported' | 'invocation_log' | 'unreported_worst_case' | 'estimated' | 'synthetic';
  latencyMs: number;
}
export interface ModelUsageResult {
  permitId: string;
  status: 'settled' | 'released' | 'already_settled';
  usage?: UsageSummary;
}
/** What the `call` passed to `withModelPermit` returns: the caller's result plus the provider-reported usage. */
export interface ModelCallOutcome<T> {
  result: T;
  usage: ModelCallUsage;
}
export interface ModelPermitCallResult<T> {
  permit: ModelPermit;
  result: T;
  usage: ModelCallUsage;
}

export interface InvokeToolInput {
  input: Record<string, unknown>;
  idempotencyKey: string;
}
export interface ToolResult {
  actionId: string;
  status: ActionStatus;
  reason?: string;
  approvalId?: string;
  result?: unknown;
  statusUrl?: string;
  replayed: boolean;
}
/** Returned (never thrown) when a human must approve the exact action. Persist runId/actionId and resume later. */
export interface ApprovalPendingResult extends ToolResult {
  status: 'waiting_approval';
  approvalId: string;
}

export interface ActionRecord {
  runId: string;
  actionId: string;
  type: 'model' | 'tool';
  target: string;
  status: ActionStatus;
  reason?: string;
  approvalId?: string;
  result?: unknown;
  createdAt: string;
  updatedAt: string;
}

export interface CompleteRunInput {
  technicalStatus: 'succeeded' | 'failed' | 'cancelled';
  functionalStatus?: 'passed' | 'failed' | 'unknown';
  summary?: string;
}
export interface OutcomeInput {
  outcomeId: string;
  type: string;
  success: boolean;
  value?: number;
  unit?: string;
}
export interface TelemetryEvent {
  eventId: string;
  type: 'heartbeat' | 'step' | 'note';
  at: string;
  attributes?: Record<string, string | number | boolean>;
}
export interface AgentConfig {
  agentId: string;
  stage: Stage;
  releaseId: string | null;
  configRevision: number;
  models: Array<{ id: string; provider: string; maxOutputTokens: number | null; enabled: boolean }>;
  tools: Array<{ id: string; adapter: string; capability: string; inputSchemaRef: string }>;
  limits: RunLimits;
}

export const TERMINAL_ACTION_STATES: ReadonlySet<ActionStatus> = new Set(['succeeded', 'failed', 'rejected', 'expired', 'cancelled', 'denied', 'outcome_unknown']);
