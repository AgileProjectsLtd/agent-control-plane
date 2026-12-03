// SPDX-License-Identifier: Apache-2.0
// Wire types for the human (/api/v1), machine (/agent/v1) and deployment (/deploy/v1) APIs.
import type {
  AccessProfile,
  ActionState,
  AgentState,
  ApprovalState,
  BenefitState,
  BenefitType,
  Capability,
  CoverageLevel,
  Permission,
  PolicyEffect,
  ReasonCode,
  RiskLevel,
  RunState,
  Stage,
  VersionState,
  BuiltinRole,
} from './vocabulary';
import type { AgentCardDocument } from './generated/config-types';

export interface ApiError {
  error: { code: ReasonCode; message: string; requestId: string; retryable: boolean; details?: unknown };
}
export interface ListResponse<T> {
  data: T[];
  meta: { nextCursor?: string; count: number; [k: string]: unknown };
}
export interface ItemResponse<T> {
  data: T;
  meta?: Record<string, unknown>;
}

export interface MeResponse {
  userId: string;
  email?: string;
  groups: string[];
  roles: BuiltinRole[];
  permissions: Permission[];
  businessUnits: string[] | '*';
  installation: InstallationStatus;
}

export interface InstallationStatus {
  installationName: string;
  /** Exact source commit of the running build, when known. */
  sourceCommit?: string;
  /** True only for an explicitly enabled synthetic demo installation. */
  demo?: boolean;
  region: string;
  stageLabel: string;
  inferenceMode: 'demo' | 'live';
  demoMode: boolean;
  configRevision: number;
  setupComplete: boolean;
  degraded: Array<{ feature: string; reason: string }>;
  version: string;
}

export interface CoverageDimension {
  level: CoverageLevel;
  lastVerifiedAt?: string;
  evidence?: string;
}
/**
 * Whether ACP has checked the agent's IAM role on AWS. `not_managed`: the agent is registered only, so ACP
 * compiles no role for it. `simulated`: checked against a simulated controller (local or demo), which is not
 * evidence of AWS enforcement.
 */
export type IamVerification = 'verified' | 'simulated' | 'unverified' | 'not_managed';
export interface Coverage {
  overall: CoverageLevel;
  iam: IamVerification;
  model: CoverageDimension;
  tool: CoverageDimension;
  approvals: CoverageDimension;
  telemetry: CoverageDimension;
  networkNonBypass: 'not_claimed' | 'evidenced';
  limitations: string[];
}

export interface AgentSummary {
  agentId: string;
  name: string;
  businessUnitId: string;
  businessOwnerUserId?: string;
  technicalOwnerUserId?: string;
  risk: RiskLevel;
  state: AgentState;
  accessProfile: AccessProfile;
  activeReleaseId?: string;
  activeVersion?: string;
  modelRefs: string[];
  toolRefs: string[];
  coverage: Coverage;
  revision: number;
  cardRevision: number;
  cardHash: string;
  createdAt: string;
  updatedAt: string;
  suspendedReason?: string;
}

export interface AgentDetail extends AgentSummary {
  purpose: string;
  /** The Agent Card's structured front matter, as parsed by the server (what forms edit). */
  card: AgentCardDocument;
  cardMarkdown: string;
  bindings: BindingRecord[];
  lastRunAt?: string;
}

/**
 * The release workspace in one response, so that a screen showing every agent's releases does not ask once
 * per agent: the versions of every agent the caller can see (retired agents left out) and the runs those
 * agents report as in progress.
 */
export interface ReleaseOverview {
  versions: Array<{ agentId: string; agentName: string; activeVersion?: string; version: ReleaseVersion }>;
  /** Runs reported as running. Absent when the caller may not read runs. */
  runningRuns?: RunRecord[];
}

export interface BindingRecord {
  bindingId: string;
  kind: 'workload' | 'deployer';
  agentId: string;
  stage: Stage;
  roleArn: string;
  roleId?: string;
  accountId: string;
  roleName: string;
  status: 'pending_verification' | 'active' | 'revoked';
  releaseId?: string;
  createdAt: string;
  verifiedAt?: string;
}

export interface ArtifactRef {
  digest: string; // sha256 hex of the deployment package
  sourceCommit: string;
  uri?: string;
}

export interface EvaluationSummary {
  evaluationRunId: string;
  templateId: string;
  templateVersion: number;
  evaluatorVersion?: string;
  passed: number;
  failed: number;
  unknown: number;
  sampleSize: number;
  passRatePercent: number;
  accepted: boolean;
  syntheticProvider: boolean;
  submittedAt: string;
}

export interface DeploymentEvidence {
  functionArn: string;
  functionVersion: string;
  reportedCodeSha256: string;
  observedCodeSha256?: string;
  observedRoleArn?: string;
  verified: boolean;
  /** How the deployment was observed. `simulated` is only possible in demo installations and is never AWS evidence. */
  verificationMethod?: 'aws-lambda-getfunction' | 'simulated';
  verificationErrors: string[];
  submittedAt: string;
  verifiedAt?: string;
}

export interface ReleaseVersion {
  agentId: string;
  releaseId: string;
  version: string;
  state: VersionState;
  cardRevision: number;
  cardHash: string;
  artifact: ArtifactRef;
  promptHash?: string;
  modelRefs: string[];
  toolRefs: string[];
  configRevisionAtSubmit?: number;
  evaluations: EvaluationSummary[];
  testRequests: Array<{ requestedBy: string; requestedAt: string; manifestHash: string }>;
  submittedBy?: string;
  submittedAt?: string;
  decision?: { by: string; at: string; decision: 'approve' | 'reject'; comment?: string; manifestHash: string };
  deployment?: DeploymentEvidence;
  activeFrom?: string;
  rollbackOf?: string;
  createdBy: string;
  createdAt: string;
  revision: number;
}

export interface ReleaseManifest {
  agentId: string;
  releaseId: string;
  version: string;
  artifactDigest: string;
  sourceCommit: string;
  cardRevision: number;
  cardHash: string;
  configRevision: number;
  modelRefs: string[];
  toolRefs: string[];
  targetStage: Stage;
  targetRoleArn?: string;
  approvedBy?: string;
  approvedAt?: string;
  manifestHash: string;
}

export interface RunRecord {
  runId: string;
  agentId: string;
  stage: Stage;
  releaseId: string;
  status: RunState;
  selfReportedStatus?: RunState;
  functionalStatus?: 'passed' | 'failed' | 'unknown';
  startedAt: string;
  lastHeartbeatAt: string;
  completedAt?: string;
  modelCalls: number;
  toolCalls: number;
  totalTokens: number;
  costMicroUsd: number;
  costIncomplete: boolean;
  interventions: number;
  blockedActions: number;
}

export interface ActionRecord {
  runId: string;
  actionId: string;
  type: 'model' | 'tool';
  target: string;
  status: ActionState;
  decision: PolicyEffect | 'invariant_deny';
  reason?: ReasonCode;
  matchedRuleIds: string[];
  policyRevision: number;
  payloadHash: string;
  approvalId?: string;
  createdAt: string;
  updatedAt: string;
  result?: unknown;
  usage?: UsageSummary;
}

export interface UsageSummary {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  costMicroUsd: number;
  costIncomplete: boolean;
  /** Where token counts came from: the agent's report, Bedrock's invocation log, synthetic, or charged in full when unreported. */
  tokensSource: 'provider_reported' | 'agent_reported' | 'invocation_log' | 'unreported_worst_case' | 'estimated' | 'synthetic';
  latencyMs: number;
}

export interface ApprovalRecord {
  approvalId: string;
  state: ApprovalState;
  agentId: string;
  agentName?: string;
  stage: Stage;
  runId: string;
  actionId: string;
  releaseId: string;
  toolId: string;
  adapter: string;
  adapterVersion: number;
  capability: Capability;
  payload?: Record<string, unknown>;
  payloadHash: string;
  policyRevision: number;
  matchedRuleIds: string[];
  requiredApproverRole: BuiltinRole;
  businessUnitId: string;
  createdAt: string;
  expiresAt: string;
  decision?: { by: string; at: string; decision: 'approve' | 'reject'; comment?: string };
  dispatch?: { at?: string; status?: string; reason?: ReasonCode };
}

export interface BenefitRecord {
  benefitId: string;
  agentId: string;
  businessUnitId: string;
  version: number;
  type: BenefitType;
  periodStart: string;
  periodEnd: string;
  quantity: number;
  unit: string;
  unitValueMicroUsd: number | null;
  amountMicroUsd: number | null;
  monetary: boolean;
  evidence: string;
  assumptions: string;
  attributionRef: string;
  state: BenefitState;
  createdBy: string;
  createdAt: string;
  validation?: { by: string; at: string; decision: 'approve' | 'reject' | 'request_correction'; comment?: string; convertedAmountMicroUsd?: number | null };
  supersedes?: string;
  /** Revenue uplift is recorded margin-adjusted: amount = gross × marginPercent / 100. */
  marginPercent?: number;
  grossAmountMicroUsd?: number | null;
  realisation?: { by: string; at: string; comment?: string };
}

export interface AuditEvent {
  eventId: string;
  at: string;
  actor: { type: 'human' | 'workload' | 'deployer' | 'system'; id: string };
  action: string;
  target: { type: string; id: string };
  outcome: 'success' | 'denied' | 'failed';
  reason?: string;
  agentId?: string;
  stage?: Stage;
  beforeHash?: string;
  afterHash?: string;
  policyRevision?: number;
  requestId?: string;
  details?: Record<string, string | number | boolean | null>;
}

export interface ConfigDocumentMeta {
  docId: string;
  kind: string;
  schemaVersion: number;
  revision: number;
  hash: string;
  author: string;
  createdAt: string;
  status: 'draft' | 'active' | 'superseded';
  sizeBytes: number;
}

export interface ConfigManifest {
  revision: number;
  activatedAt: string;
  activatedBy: string;
  documents: Record<string, { revision: number; hash: string; kind: string; schemaVersion: number }>;
}

export interface ValidationIssue {
  path: string;
  message: string;
  severity: 'error' | 'warning';
}

export interface MetricValue {
  metric: string;
  value: number | null; // null => N/A
  unit: 'count' | 'percent' | 'micro_usd' | 'tokens' | 'ms' | 'ratio' | 'hours';
  complete: boolean;
  provisional?: boolean;
  note?: string;
}

export interface DashboardWidgetData {
  type: 'kpi' | 'line' | 'bar' | 'table';
  title: string;
  metrics: string[];
  groupBy?: string;
  values?: MetricValue[];
  series?: Array<{ key: string; label: string; values: MetricValue[] }>;
  alternativeText: string;
}

export interface DashboardResponse {
  dashboardId: string;
  title: string;
  stage: 'production' | 'sandbox' | 'combined';
  period: { from: string; to: string; preset: string };
  widgets: DashboardWidgetData[];
  freshness: { computedAt?: string; stale: boolean; watermark?: string };
  completeness: { costComplete: boolean; benefitDataAvailable: boolean; notes: string[] };
  demo: boolean;
}

// ---- Machine API ----

export interface StartRunRequest {
  idempotencyKey: string;
  externalRef?: string;
}
export interface StartRunResponse {
  runId: string;
  agentId: string;
  stage: Stage;
  releaseId: string;
  limits: { maxModelCalls: number; maxToolCalls: number; maxTotalTokens: number; timeoutSeconds: number };
}

/**
 * Permission for ONE model call. ACP never calls the model: the agent calls Amazon Bedrock itself with its own
 * workload role (which IAM limits to the approved models), passing `requestMetadata` so the call can be matched
 * to this permit in Bedrock's invocation logs, then reports the actual usage.
 */
export interface ModelPermitRequest {
  /** Catalogue alias granted in the agent's Agent Card. */
  model: string;
  /** Upper bound on input tokens for this call (used for the worst-case budget reservation). */
  maxInputTokens: number;
  maxOutputTokens: number;
  idempotencyKey: string;
}
export interface ModelPermitResponse {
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
  /** Pass unchanged as Bedrock `requestMetadata` so ACP can match the logged call to this permit. */
  requestMetadata: { acpPermitId: string; acpRunId: string };
}
export interface ModelUsageReport {
  /** `not_called`: the model was not invoked (reservation released). */
  status: 'succeeded' | 'failed' | 'not_called';
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  latencyMs?: number;
  providerRequestId?: string;
}
export interface ModelUsageResponse {
  permitId: string;
  status: 'settled' | 'released' | 'already_settled';
  usage?: UsageSummary;
}

export interface InvokeToolRequest {
  input: Record<string, unknown>;
  idempotencyKey: string;
}
export interface InvokeToolResponse {
  actionId: string;
  status: ActionState;
  reason?: ReasonCode;
  approvalId?: string;
  result?: unknown;
  statusUrl?: string;
}

export interface CompleteRunRequest {
  technicalStatus: 'succeeded' | 'failed' | 'cancelled';
  functionalStatus?: 'passed' | 'failed' | 'unknown';
  summary?: string;
}

export interface OutcomeRequest {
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

// ---- Deployment API ----

export interface EvaluationEvidenceRequest {
  evaluationRunId: string;
  templateId: string;
  templateVersion: number;
  evaluatorVersion?: string;
  syntheticProvider: boolean;
  results: Array<{ caseId: string; status: 'pass' | 'fail' | 'unknown'; latencyMs?: number; costMicroUsd?: number; note?: string }>;
}
export interface DeploymentEvidenceRequest {
  functionArn: string;
  functionVersion: string;
  codeSha256: string; // base64 SHA-256 as reported by Lambda
}
