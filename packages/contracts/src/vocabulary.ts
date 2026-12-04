// SPDX-License-Identifier: Apache-2.0
// Closed vocabularies shared by every component. Extending any of these lists is a
// contract change: update schemas, docs and tests together.

export const ID_PATTERN = '^[a-z][a-z0-9-]{0,62}$';
export const ID_REGEX = new RegExp(ID_PATTERN);

export const STAGES = ['sandbox', 'production'] as const;
export type Stage = (typeof STAGES)[number];

export const RISK_LEVELS = ['low', 'medium', 'high', 'critical'] as const;
export type RiskLevel = (typeof RISK_LEVELS)[number];

/**
 * How far the control plane reaches into an AI use case. `declared`: recorded here by its owner, nothing checked.
 * `connected`: activity is read from the provider. `enforced`: a decision made here is applied at the provider.
 * Nothing is reported above `declared` until a connection exists.
 */
export const COVERAGE_LEVELS = ['enforced', 'connected', 'declared'] as const;
export type CoverageLevel = (typeof COVERAGE_LEVELS)[number];

export const AGENT_STATES = ['draft', 'active', 'suspended', 'retired'] as const;
export type AgentState = (typeof AGENT_STATES)[number];

export const MODEL_PROVIDERS = ['aws-bedrock', 'synthetic-demo'] as const;
export type ModelProvider = (typeof MODEL_PROVIDERS)[number];

export const WEIGHT_AVAILABILITY = ['open', 'closed', 'unknown'] as const;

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
  'agents.activate',
  'agents.suspend',
  'agents.retire',
  'config.read',
  'config.write',
  'config.activate',
  'config.activate.budget',
  'config.activate.models',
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

/** Stable machine-readable error codes. */
export const REASON_CODES = [
  'unauthenticated',
  'config_unavailable',
  'config_invalid',
  'self_approval_forbidden',
  'forbidden',
  'not_found',
  'conflict',
  'validation_failed',
  'rate_limited',
  'dependency_unavailable',
  'internal_error',
  'payload_too_large',
] as const;
export type ReasonCode = (typeof REASON_CODES)[number];

export const CONFIG_KINDS = ['Organisation', 'AgentCard', 'ModelCatalogue', 'Budgets', 'Roles', 'Dashboard', 'DeploymentSettings', 'ScenarioProfile'] as const;
export type ConfigKind = (typeof CONFIG_KINDS)[number];

/** Kinds that are singletons within an installation. */
export const SINGLETON_KINDS: readonly ConfigKind[] = ['Organisation', 'ModelCatalogue', 'Budgets', 'Roles', 'DeploymentSettings'];

/** Prefixes used to construct document IDs for multi-instance kinds. */
export const KIND_DOC_PREFIX: Record<ConfigKind, string> = {
  Organisation: 'organisation',
  ModelCatalogue: 'models',
  Budgets: 'budgets',
  Roles: 'roles',
  DeploymentSettings: 'deployment',
  AgentCard: 'agent-card',
  Dashboard: 'dashboard',
  ScenarioProfile: 'scenario',
};

export const DASHBOARD_ROLES = ['ceo', 'cfo', 'cto', 'compliance'] as const;
export type DashboardRole = (typeof DASHBOARD_ROLES)[number];

export const WIDGET_TYPES = ['kpi', 'line', 'bar', 'table'] as const;
export const DATE_PRESETS = ['last_7_days', 'last_30_days', 'last_90_days', 'month_to_date', 'previous_month'] as const;
export type DatePreset = (typeof DATE_PRESETS)[number];
export const GROUP_BY = ['day', 'month', 'agent', 'business_unit', 'model', 'stage'] as const;

/** Limits applied at API boundaries. */
export const LIMITS = {
  configDocumentBytes: 256 * 1024,
  requestBodyBytes: 512 * 1024,
  pageSizeDefault: 50,
  pageSizeMax: 200,
} as const;
