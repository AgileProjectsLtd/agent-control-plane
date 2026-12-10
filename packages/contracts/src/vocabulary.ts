// SPDX-License-Identifier: Apache-2.0
// Closed vocabularies shared by every component. Extending any of these lists is a
// contract change: update schemas, docs and tests together.

export const ID_PATTERN = '^[a-z][a-z0-9-]{0,62}$';
export const ID_REGEX = new RegExp(ID_PATTERN);
export const MONTH_PATTERN = '^\\d{4}-(0[1-9]|1[0-2])$';
export const MONTH_REGEX = new RegExp(MONTH_PATTERN);
/** Plausible email address (shape only). */
export const EMAIL_PATTERN = '^[^@\\s]{1,64}@[^@\\s]{1,255}\\.[^@\\s]{2,}$';
export const EMAIL_REGEX = new RegExp(EMAIL_PATTERN);

export const RISK_LEVELS = ['low', 'medium', 'high', 'critical'] as const;
export type RiskLevel = (typeof RISK_LEVELS)[number];

/**
 * How far the control plane reaches into an AI use case. `declared`: recorded here by its owner, nothing checked.
 * `connected`: linked to an agent found at the provider, whose state and usage are read from it. `enforced`: as
 * `connected`, and pausing, retiring or resuming it here is applied at the provider. Only an entry linked to an
 * agent in the installation's own AWS account can be above `declared`; what a person typed never raises it.
 */
export const COVERAGE_LEVELS = ['enforced', 'connected', 'declared'] as const;
export type CoverageLevel = (typeof COVERAGE_LEVELS)[number];

/** One lifecycle for every use case: an idea is assessed, approved, goes live, can be paused, and is retired. */
export const USE_CASE_STATES = ['idea', 'assessed', 'approved', 'live', 'paused', 'retired'] as const;
export type UseCaseState = (typeof USE_CASE_STATES)[number];

/** What kind of AI activity an entry describes. Most of an organisation's AI is not an agent. */
export const USE_CASE_TYPES = ['assistant', 'embedded_feature', 'agent', 'custom_solution', 'public_tool'] as const;
export type UseCaseType = (typeof USE_CASE_TYPES)[number];
export const USE_CASE_TYPE_LABELS: Record<UseCaseType, string> = {
  assistant: 'Licensed assistant',
  embedded_feature: 'AI feature inside an application',
  agent: 'Agent that acts on its own',
  custom_solution: 'Built for us',
  public_tool: 'Public AI tool',
};

/** Kinds of information a use case handles. ACP holds these labels, never the information itself. */
export const DATA_CATEGORIES = ['public', 'internal', 'confidential', 'financial', 'personal', 'health', 'children'] as const;
export type DataCategory = (typeof DATA_CATEGORIES)[number];
/** Categories that describe information about people. */
export const SENSITIVE_DATA_CATEGORIES: readonly DataCategory[] = ['personal', 'health', 'children'];

/** A workspace keeps its money in one currency. Amounts are integers in millionths of that currency ("micros"). */
/** The currencies an organisation can keep its costs in, in the order they are offered. US dollars is the default. */
export const CURRENCIES = ['USD', 'SGD', 'AUD', 'MYR', 'INR', 'CNY', 'KRW', 'JPY'] as const;
/** Currencies written without decimal places. */
export const WHOLE_UNIT_CURRENCIES: readonly string[] = ['KRW', 'JPY'];
/** How each currency is written before an amount. The yen and the yuan share a sign, so each carries its country. */
export const CURRENCY_SYMBOLS: Record<string, string> = { USD: '$', SGD: 'S$', AUD: 'A$', MYR: 'RM', INR: '₹', CNY: 'CN¥', KRW: '₩', JPY: 'JP¥' };
export type Currency = (typeof CURRENCIES)[number];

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

/**
 * Where a recorded activity figure came from. Every figure carries one. `aws`: the number of uses was read from
 * Amazon CloudWatch for a linked AWS agent (never its cost, which AWS does not report per agent). `simulated-aws`:
 * the same path in the demo, where AWS is simulated and the figure is made up. A person can enter neither.
 */
export const ACTIVITY_SOURCES = ['manual', 'import', 'aws', 'simulated-aws', 'synthetic-demo'] as const;
/** Sources that mean "read from the provider by the connection", not entered by a person. */
export const PROVIDER_ACTIVITY_SOURCES: readonly (typeof ACTIVITY_SOURCES)[number][] = ['aws', 'simulated-aws'];
export type ActivitySource = (typeof ACTIVITY_SOURCES)[number];

/**
 * What an installation may do with AI agents in its own AWS account, chosen at install. `full`: find them, read
 * their usage and switch them off and on. `read-only`: find them and read their usage; no permission to change
 * anything at AWS is granted. `off`: nothing is deployed for it and every entry stays `declared`.
 */
export const AGENT_CONTROL_MODES = ['full', 'read-only', 'off'] as const;
export type AgentControlMode = (typeof AGENT_CONTROL_MODES)[number];

/** The kinds of AWS agent the connection covers. */
export const AWS_AGENT_KINDS = ['bedrock-agent', 'agentcore-runtime'] as const;
export type AwsAgentKind = (typeof AWS_AGENT_KINDS)[number];
export const AWS_AGENT_KIND_LABELS: Record<AwsAgentKind, string> = {
  'bedrock-agent': 'Amazon Bedrock agent',
  'agentcore-runtime': 'Amazon Bedrock AgentCore runtime',
};
/** `kind:region:id`, e.g. `agentcore-runtime:eu-west-1:enquiries-a1B2c3D4e5`. Names one agent in the installation's account. */
export const AWS_AGENT_KEY_PATTERN = '^(bedrock-agent|agentcore-runtime):[a-z]{2}(-[a-z]+)+-\\d:[A-Za-z0-9_-]{1,100}$';
export const AWS_AGENT_KEY_REGEX = new RegExp(AWS_AGENT_KEY_PATTERN);
export const AWS_REGION_REGEX = /^[a-z]{2}(-[a-z]+)+-\d$/;

/**
 * Whether an agent takes new requests, as AWS last reported it. `partly_off`: some of a Bedrock agent's aliases
 * refuse requests and others accept them. `unknown`: AWS could not be asked, or did not answer.
 */
export const AGENT_SWITCH_STATES = ['on', 'off', 'partly_off', 'unknown'] as const;
export type AgentSwitchState = (typeof AGENT_SWITCH_STATES)[number];

/**
 * Why what ACP says and what AWS reports differ. `not_applied`: the last attempt to switch the agent
 * failed. `partly_applied`: it worked for some aliases only. `drift`: a later check found the agent in another
 * state than ACP's decision. `agent_missing`: AWS no longer lists the agent.
 */
export const AGENT_SWITCH_PROBLEMS = ['not_applied', 'partly_applied', 'drift', 'agent_missing'] as const;
export type AgentSwitchProblem = (typeof AGENT_SWITCH_PROBLEMS)[number];

/** Closed set of application permissions. Roles map to these. */
export const PERMISSIONS = [
  'usecases.read',
  'usecases.write',
  'usecases.assess',
  'usecases.golive',
  'usecases.pause',
  'usecases.retire',
  'approvals.decide',
  'activity.write',
  'benefits.write',
  'benefits.validate',
  'budgets.write',
  'rules.write',
  'organisation.write',
  'audit.read',
  'dashboards.ceo',
  'dashboards.cfo',
  'dashboards.cto',
  'dashboards.compliance',
  'members.admin',
  'workspace.admin',
  'agents.read',
  'agents.manage',
] as const;
export type Permission = (typeof PERMISSIONS)[number];

export const BUILTIN_ROLES = ['ceo', 'cfo', 'cto', 'compliance', 'owner', 'administrator'] as const;
export type BuiltinRole = (typeof BUILTIN_ROLES)[number];

export interface RoleDefinition {
  label: string;
  description: string;
  /** Held across the whole workspace. */
  permissions: readonly Permission[];
  /** Held only for use cases the person is the named owner of. */
  ownedPermissions?: readonly Permission[];
}

/**
 * What each role can do. Fixed in code: a workspace assigns roles to people, it does not redefine them.
 * Everyone in a workspace can read the list. Separation-of-duty rules apply on top of these.
 */
export const ROLE_DEFINITIONS: Record<BuiltinRole, RoleDefinition> = {
  ceo: {
    label: 'Chief Executive',
    description: 'Sees adoption, cost and value across the organisation and signs off the highest-risk use cases.',
    permissions: ['usecases.read', 'dashboards.ceo', 'approvals.decide'],
  },
  cfo: {
    label: 'Finance lead',
    description: 'Sets budgets, records cost and usage, and validates benefit claims.',
    permissions: ['usecases.read', 'dashboards.cfo', 'budgets.write', 'activity.write', 'benefits.validate', 'approvals.decide'],
  },
  cto: {
    label: 'IT lead',
    description: 'Keeps the list: adds, assesses, approves, switches on and off, and retires use cases. Links entries to the AWS agents found in the account.',
    permissions: ['usecases.read', 'usecases.write', 'usecases.assess', 'usecases.golive', 'usecases.pause', 'usecases.retire', 'activity.write', 'dashboards.cto', 'audit.read', 'approvals.decide', 'agents.read', 'agents.manage'],
  },
  compliance: {
    label: 'Compliance lead',
    description: 'Sets the rules, assesses and pauses use cases, signs off sensitive ones and reads the audit trail.',
    permissions: ['usecases.read', 'usecases.assess', 'usecases.pause', 'rules.write', 'audit.read', 'dashboards.compliance', 'approvals.decide'],
  },
  owner: {
    label: 'Use-case owner',
    description: 'Proposes use cases and looks after the ones they are the named owner of.',
    permissions: ['usecases.read'],
    ownedPermissions: ['usecases.write', 'usecases.golive', 'usecases.pause', 'activity.write', 'benefits.write'],
  },
  administrator: {
    label: 'Administrator',
    description: 'Manages people and the organisation’s details, and can do everything the other roles can, except sign an approval: that is signed by someone holding the role it is waiting for.',
    permissions: PERMISSIONS.filter((p) => p !== 'approvals.decide'),
  },
};

/**
 * Roles the person who creates a workspace starts with: every role, until they invite colleagues and hand them
 * over. `owner` is included so that someone trying ACP alone can enter benefits for use cases that name them.
 */
export const FOUNDER_ROLES: readonly BuiltinRole[] = ['administrator', 'ceo', 'cfo', 'cto', 'compliance', 'owner'];

/**
 * Rules a workspace can switch on or off. No rule language: each rule is a fixed check with a plain description.
 * `register`: applied by ACP (it blocks a step here, or sends an approval to a role).
 * `declared`: a policy people follow outside ACP; entries that break it are flagged, nothing is stopped.
 */
export const RULE_IDS = [
  'owner_required',
  'approval_before_live',
  'independent_approval',
  'compliance_signs_high_risk',
  'compliance_signs_sensitive_data',
  'chief_executive_signs_critical',
  'finance_signs_off',
  'independent_benefit_validation',
  'review_every_six_months',
  'no_sensitive_data_in_public_tools',
] as const;
export type RuleId = (typeof RULE_IDS)[number];

export interface RuleDefinition {
  id: RuleId;
  label: string;
  description: string;
  appliedBy: 'register' | 'declared';
  defaultEnabled: boolean;
}

export const RULE_DEFINITIONS: RuleDefinition[] = [
  { id: 'owner_required', label: 'Every use case has a named owner', description: 'A use case cannot be assessed until it names an owner with an email address.', appliedBy: 'register', defaultEnabled: true },
  { id: 'approval_before_live', label: 'Approval before going live', description: 'A use case cannot be marked live until it has been approved. Use cases added as already in use are shown as not yet approved.', appliedBy: 'register', defaultEnabled: true },
  { id: 'independent_approval', label: 'Nobody approves their own request', description: 'The person who asks for an approval cannot sign it off.', appliedBy: 'register', defaultEnabled: true },
  { id: 'compliance_signs_high_risk', label: 'Compliance signs off high-risk use cases', description: 'High and critical risk use cases need a sign-off from the Compliance lead as well as the usual approver.', appliedBy: 'register', defaultEnabled: true },
  { id: 'compliance_signs_sensitive_data', label: 'Compliance signs off use of information about people', description: 'Use cases that handle personal, health or children’s information need a sign-off from the Compliance lead.', appliedBy: 'register', defaultEnabled: true },
  { id: 'chief_executive_signs_critical', label: 'The Chief Executive signs off critical-risk use cases', description: 'Critical risk use cases also need a sign-off from the Chief Executive.', appliedBy: 'register', defaultEnabled: true },
  { id: 'finance_signs_off', label: 'Finance signs off every use case', description: 'Every approval also needs a sign-off from the Finance lead.', appliedBy: 'register', defaultEnabled: false },
  { id: 'independent_benefit_validation', label: 'Benefits are validated by someone else', description: 'The person who enters a benefit claim cannot validate it.', appliedBy: 'register', defaultEnabled: true },
  { id: 'review_every_six_months', label: 'Owners confirm each entry every six months', description: 'An entry that nobody has confirmed or changed for six months is shown as due for review.', appliedBy: 'register', defaultEnabled: true },
  { id: 'no_sensitive_data_in_public_tools', label: 'No information about people in public AI tools', description: 'Public AI tools must not be used with personal, health or children’s information. Entries that say otherwise are flagged. Agent Control Plane cannot stop the use itself.', appliedBy: 'declared', defaultEnabled: true },
];
export const ruleDefinition = (id: string): RuleDefinition | undefined => RULE_DEFINITIONS.find((r) => r.id === id);

/** Rules whose flag can be lifted for one use case by an approved exception. */
export const EXCEPTION_RULES: readonly RuleId[] = ['no_sensitive_data_in_public_tools'];

export const APPROVAL_KINDS = ['use_case', 'exception'] as const;
export type ApprovalKind = (typeof APPROVAL_KINDS)[number];
export const APPROVAL_STATES = ['pending', 'approved', 'rejected', 'withdrawn'] as const;
export type ApprovalState = (typeof APPROVAL_STATES)[number];

/** Stable machine-readable error codes. */
export const REASON_CODES = [
  'unauthenticated',
  'config_unavailable',
  'config_invalid',
  'self_approval_forbidden',
  'rule_blocked',
  'workspace_required',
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

/** Documents kept as versioned Markdown. `ScenarioProfile` exists only in demo content files. */
export const CONFIG_KINDS = ['Organisation', 'UseCaseCard', 'Budgets', 'Rules', 'ScenarioProfile'] as const;
export type ConfigKind = (typeof CONFIG_KINDS)[number];

/** Kinds that are singletons within a workspace. */
export const SINGLETON_KINDS: readonly ConfigKind[] = ['Organisation', 'Budgets', 'Rules'];

/** Prefixes used to construct document IDs. */
export const KIND_DOC_PREFIX: Record<ConfigKind, string> = {
  Organisation: 'organisation',
  Budgets: 'budgets',
  Rules: 'rules',
  UseCaseCard: 'use-case-card',
  ScenarioProfile: 'scenario',
};

export const DASHBOARD_ROLES = ['ceo', 'cfo', 'cto', 'compliance'] as const;
export type DashboardRole = (typeof DASHBOARD_ROLES)[number];

export const WIDGET_TYPES = ['kpi', 'line', 'bar', 'table'] as const;
export type WidgetType = (typeof WIDGET_TYPES)[number];
/** Reporting periods are whole UTC calendar months. */
export const DATE_PRESETS = ['this_month', 'last_month', 'last_3_months', 'last_6_months', 'last_12_months', 'year_to_date'] as const;
export type DatePreset = (typeof DATE_PRESETS)[number];
export const GROUP_BY = ['month', 'use_case', 'business_unit', 'provider', 'type', 'risk'] as const;
export type GroupBy = (typeof GROUP_BY)[number];

/** Request header that names the workspace a request is for. */
export const WORKSPACE_HEADER = 'x-acp-workspace';
export const WORKSPACE_ID_PATTERN = '^[a-z0-9]{20,40}$';
export const WORKSPACE_ID_REGEX = new RegExp(WORKSPACE_ID_PATTERN);

/** Setup checklist shown to a new workspace. Steps marked `derived` complete themselves from the data. */
export const SETUP_STEPS = ['organisation', 'first-use-case', 'rules', 'budget', 'invite'] as const;
export type SetupStep = (typeof SETUP_STEPS)[number];

/** Limits applied at API boundaries. */
export const LIMITS = {
  configDocumentBytes: 256 * 1024,
  requestBodyBytes: 512 * 1024,
  pageSizeDefault: 50,
  pageSizeMax: 200,
  useCasesPerWorkspace: 1000,
  /** Rows one spreadsheet import can carry. */
  importRows: 200,
  membersPerWorkspace: 200,
  pendingInvitationsPerWorkspace: 100,
  workspacesPerUser: 3,
  invitationDays: 30,
  /** How long an invited person has to sign in for the first time before they need inviting again. */
  temporaryPasswordDays: 7,
  reviewMonths: 6,
  reportMonths: 24,
} as const;
