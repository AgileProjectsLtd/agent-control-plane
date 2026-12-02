// SPDX-License-Identifier: Apache-2.0
// Wire types (kept local so the SDK can be published without internal packages).

export type Stage = 'sandbox' | 'production';
export type ActionStatus =
  | 'allowed'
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

export interface ModelMessage {
  role: 'user' | 'assistant';
  content: Array<{ text: string }>;
}
export interface InvokeModelInput {
  /** Catalogue alias, e.g. `primary-model`. Never a provider model ID. */
  model: string;
  messages: ModelMessage[];
  system?: Array<{ text: string }>;
  maxOutputTokens: number;
  temperature?: number;
  topP?: number;
  stopSequences?: string[];
  idempotencyKey: string;
}
export interface UsageSummary {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  costMicroUsd: number;
  costIncomplete: boolean;
  tokensSource: 'provider_reported' | 'estimated' | 'synthetic';
  latencyMs: number;
}
export interface ModelOutput {
  actionId: string;
  output: { role: 'assistant'; content: Array<{ text: string }> } | null;
  stopReason: string;
  usage: UsageSummary;
  model: { ref: string; effectiveModelId: string; provider: string; synthetic: boolean };
  providerRequestId?: string;
  /** True when this response is an idempotent replay; model output is not persisted and will be null. */
  replayed: boolean;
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
