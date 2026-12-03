// SPDX-License-Identifier: Apache-2.0
// Closed vocabularies shared by every component. Extending any of these lists is a
// contract change: update schemas, docs and tests together.

export const ID_PATTERN = '^[a-z][a-z0-9-]{0,62}$';
export const ID_REGEX = new RegExp(ID_PATTERN);

export const STAGES = ['sandbox', 'production'] as const;
export type Stage = (typeof STAGES)[number];

/** Actions evaluated by the deterministic policy engine. */
export const POLICY_ACTIONS = ['run.start', 'model.invoke', 'tool.invoke'] as const;
export type PolicyAction = (typeof POLICY_ACTIONS)[number];

/** Tool capability classification. Assigned by trusted catalogue config, never by agents. */
export const CAPABILITIES = [
  'read_only',
  'draft_write',
  'external_email',
  'system_of_record_write',
] as const;
export type Capability = (typeof CAPABILITIES)[number];

export const POLICY_EFFECTS = ['allow', 'deny', 'require_approval'] as const;
export type PolicyEffect = (typeof POLICY_EFFECTS)[number];

export const RISK_LEVELS = ['low', 'medium', 'high', 'critical'] as const;
export type RiskLevel = (typeof RISK_LEVELS)[number];

export const ACCESS_PROFILES = ['registered', 'iam-managed', 'restricted-network'] as const;
export type AccessProfile = (typeof ACCESS_PROFILES)[number];

export const COVERAGE_LEVELS = ['managed', 'integrated', 'observed', 'unverified'] as const;
export type CoverageLevel = (typeof COVERAGE_LEVELS)[number];

export const AGENT_STATES = [
  'draft',
  'sandbox_ready',
  'in_review',
  'production_active',
  'suspended',
  'retired',
] as const;
export type AgentState = (typeof AGENT_STATES)[number];

export const VERSION_STATES = [
  'draft',
  'tested',
  'submitted',
  'approved',
  'active',
  'superseded',
  'rejected',
  'withdrawn',
] as const;
export type VersionState = (typeof VERSION_STATES)[number];

export const RUN_STATES = ['running', 'succeeded', 'failed', 'cancelled', 'blocked', 'unknown'] as const;
export type RunState = (typeof RUN_STATES)[number];

export const ACTION_STATES = [
  'allowed',
  'permitted',
  'denied',
  'waiting_approval',
  'dispatching',
  'succeeded',
  'failed',
  'rejected',
  'expired',
  'cancelled',
  'outcome_unknown',
] as const;
export type ActionState = (typeof ACTION_STATES)[number];

export const APPROVAL_STATES = [
  'pending',
  'approved',
  'rejected',
  'expired',
  'cancelled',
  'dispatching',
  'dispatched',
  'dispatch_failed',
  'outcome_unknown',
] as const;
export type ApprovalState = (typeof APPROVAL_STATES)[number];

export const MODEL_PROVIDERS = ['aws-bedrock', 'synthetic-demo'] as const;
export type ModelProvider = (typeof MODEL_PROVIDERS)[number];

export const WEIGHT_AVAILABILITY = ['open', 'closed', 'unknown'] as const;

/** Fixed tool adapter types shipped in V1. No arbitrary HTTP or code adapters. */
/** Fixed tool adapter types shipped in V1. `synthetic-*` adapters operate only on workspace-local mock
 * records and are accepted only in installations with `demoMode: true`. */
export const TOOL_ADAPTERS = ['fixture-read', 'draft-outbox', 'simulated-email', 'ses-email', 'synthetic-read', 'synthetic-write'] as const;
export const DEMO_ONLY_ADAPTERS: readonly string[] = ['synthetic-read', 'synthetic-write'];
export type ToolAdapterType = (typeof TOOL_ADAPTERS)[number];

export const BENEFIT_TYPES = [
  'realised_cost_saving',
  'capacity_released',
  'revenue_uplift',
  'avoided_cost',
  'working_capital',
  'quality',
  'risk',
] as const;
export type BenefitType = (typeof BENEFIT_TYPES)[number];

/** `realised` = validated benefit that Finance has confirmed was actually realised (e.g. booked). */
export const BENEFIT_STATES = ['claimed', 'validated', 'realised', 'rejected', 'correction_requested', 'superseded'] as const;
export type BenefitState = (typeof BENEFIT_STATES)[number];

/** Closed set of application permissions. Roles map groups to these; never to IAM JSON. */
export const PERMISSIONS = [
  'agents.read',
  'agents.write',
  'agents.suspend',
  'agents.retire',
  'releases.submit',
  'releases.approve',
  'releases.activate',
  'permissions.read',
  'permissions.apply',
  'config.read',
  'config.write',
  'config.activate',
  'config.activate.policy',
  'config.activate.budget',
  'config.activate.models',
  'approvals.read',
  'approvals.decide',
  'runs.read',
  'models.manage',
  'benefits.write',
  'benefits.validate',
  'audit.read',
  'dashboards.ceo',
  'dashboards.cfo',
  'dashboards.cto',
  'dashboards.compliance',
  'users.admin',
  'setup.admin',
  'health.read',
] as const;
export type Permission = (typeof PERMISSIONS)[number];

export const BUILTIN_ROLES = [
  'ceo',
  'cfo',
  'cto',
  'compliance',
  'agent_owner',
  'approver',
  'administrator',
] as const;
export type BuiltinRole = (typeof BUILTIN_ROLES)[number];

/** The admin group whose recovery permissions cannot be removed via Markdown. */
export const ADMIN_GROUP = 'acp-administrators';
export const ADMIN_RECOVERY_PERMISSIONS: readonly Permission[] = [
  'users.admin',
  'setup.admin',
  'config.read',
  'config.write',
  'config.activate',
  'health.read',
];

/** Stable machine-readable decision and error reason codes. */
export const REASON_CODES = [
  // identity
  'unauthenticated',
  'unregistered_principal',
  'binding_revoked',
  'binding_unverified',
  'principal_id_mismatch',
  'stage_mismatch',
  'critical_iam_drift',
  // lifecycle
  'agent_suspended',
  'agent_retired',
  'no_eligible_release',
  'release_not_active',
  'run_not_found',
  'run_not_running',
  'run_limit_exceeded',
  'concurrency_limit_exceeded',
  // config
  'config_unavailable',
  'config_invalid',
  // policy
  'policy_denied',
  'no_matching_rule',
  'model_not_granted',
  'model_not_approved',
  'model_disabled',
  'model_preflight_missing',
  'model_unknown',
  'price_unknown',
  'tool_not_granted',
  'tool_not_approved',
  'unsupported_tool',
  'tool_unavailable_in_stage',
  'sandbox_real_side_effect',
  'invalid_tool_input',
  'resource_not_allowed',
  // model permits and usage reconciliation
  'model_access_suspended',
  'permit_expired',
  'permit_exceeded',
  'unpermitted_model_call',
  'usage_underreported',
  // budgets
  'budget_exceeded',
  'budget_contention',
  // approvals
  'approval_required',
  'approval_expired',
  'approval_payload_mismatch',
  'self_approval_forbidden',
  'approval_not_pending',
  // generic
  'forbidden',
  'not_found',
  'conflict',
  'validation_failed',
  'idempotency_conflict',
  'rate_limited',
  'dependency_unavailable',
  'provider_error',
  'outcome_unknown',
  'internal_error',
  'unsupported_input',
  'payload_too_large',
] as const;
export type ReasonCode = (typeof REASON_CODES)[number];

export const CONFIG_KINDS = [
  'Organisation',
  'AgentCard',
  'ModelCatalogue',
  'PolicySet',
  'Budgets',
  'Roles',
  'ToolCatalogue',
  'EvaluationTemplate',
  'Dashboard',
  'PermissionsBoundary',
  'AgentPermissions',
  'DeploymentSettings',
  'Release',
  'ScenarioProfile',
] as const;
export type ConfigKind = (typeof CONFIG_KINDS)[number];

/** Kinds that are singletons within an installation. */
export const SINGLETON_KINDS: readonly ConfigKind[] = [
  'Organisation',
  'ModelCatalogue',
  'Budgets',
  'Roles',
  'ToolCatalogue',
  'PermissionsBoundary',
  'DeploymentSettings',
];

/** Prefixes used to construct document IDs for multi-instance kinds. */
export const KIND_DOC_PREFIX: Record<ConfigKind, string> = {
  Organisation: 'organisation',
  ModelCatalogue: 'models',
  Budgets: 'budgets',
  Roles: 'roles',
  ToolCatalogue: 'tools',
  PermissionsBoundary: 'permissions-boundary',
  DeploymentSettings: 'deployment',
  PolicySet: 'policy',
  AgentCard: 'agent-card',
  AgentPermissions: 'permissions',
  EvaluationTemplate: 'evaluation',
  Dashboard: 'dashboard',
  Release: 'release',
  ScenarioProfile: 'scenario',
};

/** Policy match fields. Every value is derived by trusted server code. */
export const MATCH_FIELDS = {
  registered: 'boolean',
  stage: 'string',
  agentId: 'string',
  businessUnitId: 'string',
  risk: 'string',
  accessProfile: 'string',
  modelRef: 'string',
  modelProvider: 'string',
  modelApproved: 'boolean',
  modelOriginJurisdiction: 'string',
  modelHostingJurisdiction: 'string',
  modelWeightAvailability: 'string',
  crossRegionInference: 'boolean',
  toolId: 'string',
  toolAdapter: 'string',
  capability: 'string',
  toolApproved: 'boolean',
  realSideEffect: 'boolean',
} as const;
export type MatchField = keyof typeof MATCH_FIELDS;

export const DASHBOARD_ROLES = ['ceo', 'cfo', 'cto', 'compliance'] as const;
export type DashboardRole = (typeof DASHBOARD_ROLES)[number];

export const WIDGET_TYPES = ['kpi', 'line', 'bar', 'table'] as const;
export const DATE_PRESETS = ['last_7_days', 'last_30_days', 'last_90_days', 'month_to_date', 'previous_month'] as const;
export type DatePreset = (typeof DATE_PRESETS)[number];
export const GROUP_BY = ['day', 'month', 'agent', 'business_unit', 'model', 'stage', 'reason'] as const;

export const EVIDENCE_TYPES = ['iam_observation', 'gateway_call', 'self_reported', 'deployment_verification', 'negative_test'] as const;

export const ASSERTION_TYPES = [
  'schema_valid',
  'required_fields',
  'exact_match',
  'contains',
  'max_latency_ms',
  'max_cost_micro_usd',
  'policy_denied',
  'approval_required',
  'no_real_side_effects',
] as const;

/** Limits applied at API boundaries. */
export const LIMITS = {
  configDocumentBytes: 256 * 1024,
  requestBodyBytes: 512 * 1024,
  modelInputBytes: 200 * 1024,
  maxOutputTokensCeiling: 8192,
  maxMessages: 64,
  pageSizeDefault: 50,
  pageSizeMax: 200,
  idempotencyKeyMaxLength: 200,
  approvalDefaultTtlSeconds: 24 * 3600,
  /** A model permit must be used and reported within this time; unreported permits are charged in full. */
  modelPermitTtlSeconds: 15 * 60,
  maxInputTokensCeiling: 1_000_000,
} as const;
