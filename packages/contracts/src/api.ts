// SPDX-License-Identifier: Apache-2.0
// Wire types for the API (/api/v1).
import type {
  ActivitySource,
  AgentControlMode,
  AgentSwitchProblem,
  AgentSwitchState,
  AwsAgentKind,
  ApprovalKind,
  ApprovalState,
  BenefitState,
  BenefitType,
  BuiltinRole,
  CoverageLevel,
  Currency,
  DataCategory,
  Permission,
  ReasonCode,
  RiskLevel,
  RuleId,
  SetupStep,
  UseCaseState,
  UseCaseType,
} from './vocabulary';
import type { OrganisationDocument, UseCaseCardDocument } from './generated/config-types';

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

// ---------------- account and workspace ----------------

export interface ServiceInfo {
  name: string;
  version: string;
  /** Exact source commit of the running build, when known. */
  sourceCommit?: string;
  /** True only for the synthetic demo. */
  demo: boolean;
  /**
   * True for an installation: it holds one organisation, set up by the administrator named at install, and
   * inviting someone makes them a sign-in account that is emailed a temporary password. False for the demo and
   * for the local test harness, where nothing is emailed.
   */
  singleOrganisation: boolean;
}

export interface WorkspaceSummary {
  workspaceId: string;
  name: string;
  roles: BuiltinRole[];
}

export interface InvitationView {
  invitationId: string;
  workspaceId: string;
  workspaceName: string;
  email: string;
  roles: BuiltinRole[];
  invitedBy: string;
  invitedAt: string;
  expiresAt: string;
}

/** The signed-in person, the workspaces they belong to and, when one is selected, what they can do in it. */
export interface MeResponse {
  userId: string;
  email?: string;
  workspaces: WorkspaceSummary[];
  /** Invitations waiting for this person's email address. */
  invitations: InvitationView[];
  /**
   * True when this person may set an organisation up now. In an installation that is only the administrator
   * named at install, and only while the installation has no organisation.
   */
  canCreateWorkspace: boolean;
  /** Present when the request named a workspace the person belongs to (or they belong to exactly one). */
  workspace?: WorkspaceSummary & { permissions: Permission[]; currency: Currency; setupComplete: boolean };
  service: ServiceInfo;
}

export interface WorkspaceView {
  workspaceId: string;
  name: string;
  createdAt: string;
  organisation: OrganisationDocument;
  organisationRevision: number;
  setup: { steps: Array<{ id: SetupStep; completed: boolean }>; complete: boolean };
  counts: { useCases: number; members: number; pendingInvitations: number };
}

export interface Member {
  userId: string;
  email: string;
  displayName?: string;
  roles: BuiltinRole[];
  addedAt: string;
  addedBy: string;
}

export interface Invitation {
  invitationId: string;
  email: string;
  roles: BuiltinRole[];
  invitedBy: string;
  invitedAt: string;
  expiresAt: string;
  status: 'pending' | 'accepted' | 'declined' | 'revoked';
}

/** A new invitation, with what the sign-in service did for its address (absent where nothing is emailed). */
export interface InvitationCreated extends Invitation {
  /** `created`: a temporary password was emailed. `resent`: emailed again. `exists`: they already sign in; nothing was emailed. */
  account?: 'created' | 'resent' | 'exists';
}

// ---------------- use cases ----------------

export interface RuleFlag {
  ruleId: RuleId;
  message: string;
  /** An approved exception covers this flag: it is shown, and no longer counted as a breach. */
  exception: boolean;
}

/**
 * `lapsed`: approved earlier, then changed to a higher risk or to handle information about people. The earlier
 * approval no longer counts and the use case needs approving again.
 */
export type ApprovalStatus = 'none' | 'pending' | 'approved' | 'rejected' | 'lapsed';

export interface UseCaseSummary {
  useCaseId: string;
  name: string;
  type: UseCaseType;
  provider: string;
  product?: string;
  businessUnitId: string;
  ownerName?: string;
  ownerEmail?: string;
  /** What it is for, in its owner's words. Absent on an entry last saved before lists carried it. */
  purpose?: string;
  risk: RiskLevel;
  dataCategories: DataCategory[];
  state: UseCaseState;
  /**
   * How far the control plane reaches into this use case. `declared` unless it is linked to an agent found in the
   * installation's AWS account: then `connected`, or `enforced` when the installation may also switch that agent.
   */
  coverage: CoverageLevel;
  /** Present when the entry is linked to an agent found in the installation's AWS account. */
  awsAgent?: AwsAgentLink;
  /** Latest approval decision for this use case. */
  approval: ApprovalStatus;
  /** False when the card has changed since it was approved. */
  approvalCurrent?: boolean;
  /** Who has to sign the latest approval request, and what each has decided so far. Absent when none was made. */
  signoffs?: Array<Pick<ApprovalSignoff, 'role' | 'decision'>>;
  flags: RuleFlag[];
  reviewDue: boolean;
  lastReviewedAt: string;
  revision: number;
  cardRevision: number;
  cardHash: string;
  createdAt: string;
  updatedAt: string;
  pausedReason?: string;
  /** The stage a use case was at when it was paused before going live (only one linked to an AWS agent can be). Resuming returns it there. */
  pausedFrom?: 'idea' | 'assessed' | 'approved';
}

export interface UseCaseDetail extends UseCaseSummary {
  purpose: string;
  /** The card's structured fields, as parsed by the server (what forms edit). */
  card: UseCaseCardDocument;
  /** Free-text notes kept with the card. */
  notes: string;
  /** Most recent month with a recorded activity figure (YYYY-MM). */
  lastActivityMonth?: string;
  budget: { month: string; limitMicros: number; spentMicros: number };
}

/** The editable fields of a card: everything but the document header. */
export type UseCaseCardInput = Omit<UseCaseCardDocument, 'kind' | 'schemaVersion'>;

/** One row of a spreadsheet import: what a single registration takes. */
export interface UseCaseImportRow {
  card: UseCaseCardInput;
  notes?: string;
  /** True when the organisation is using it today: it is recorded as live and not yet approved. */
  alreadyInUse?: boolean;
}

export interface UseCaseImportRequest {
  /** 1 to 200 rows, in the order of the spreadsheet. */
  useCases: UseCaseImportRow[];
  /** True to be told what would happen without anything being written. */
  check?: boolean;
}

/**
 * What became of a row. `ready` and `needs_fixing` describe a check (nothing was written); `imported`, `failed` and
 * `not_attempted` describe an import: a row that could not be written, and the rows that were not tried after it.
 */
export type UseCaseImportOutcome = 'ready' | 'needs_fixing' | 'imported' | 'failed' | 'not_attempted';

export interface UseCaseImportRowResult {
  /** Position in the request, counting from 1. */
  row: number;
  name?: string;
  /** The id the row has, or would be given. */
  useCaseId?: string;
  outcome: UseCaseImportOutcome;
  issues: ValidationIssue[];
}

export interface UseCaseImportResult {
  /** True when nothing was written: a check was asked for, or a row needs fixing. */
  check: boolean;
  total: number;
  /** Use cases written by this request. */
  imported: number;
  /** A check: every row is ready. An import: every row was written. */
  complete: boolean;
  rows: UseCaseImportRowResult[];
}

export interface ActivityRecord {
  useCaseId: string;
  /** UTC calendar month, YYYY-MM. */
  month: string;
  uses: number;
  /** People who used it that month, when known. */
  activeUsers: number | null;
  costMicros: number;
  /** Where `uses` came from. Cost is never read from a provider: a person enters it. */
  source: ActivitySource;
  /**
   * The number of uses Amazon CloudWatch reported for the linked AWS agent, and when it was read. Kept beside a
   * figure a person entered, which it never replaces. In the demo the reading is simulated.
   */
  awsUses?: number;
  awsReadAt?: string;
  /** Where the figure came from, in the recorder's words, e.g. "Microsoft invoice 1042". */
  note?: string;
  recordedBy: string;
  recordedAt: string;
  /** Rises each time the month's figure is corrected. */
  version: number;
}

// ---------------- AWS agents ----------------

/** What ties an entry to an agent in the installation's own AWS account, and what AWS last said about it. */
export interface AwsAgentLink {
  agentKey: string;
  kind: AwsAgentKind;
  region: string;
  resourceId: string;
  arn: string;
  name: string;
  linkedAt: string;
  linkedBy: string;
  /** True when the installation holds permission to switch this agent off and on. */
  canSwitch: boolean;
  /** What ACP's decision asks for: `off` when the entry is paused or retired, `on` otherwise. */
  wanted: 'on' | 'off';
  /** Whether the agent takes new requests, as AWS last reported it. */
  reported: AgentSwitchState;
  checkedAt?: string;
  /** Present when ACP's decision and what AWS reports differ. Never hidden. */
  problem?: { code: AgentSwitchProblem; message: string; at: string };
  /** True only in the demo, where "AWS" is a simulation and nothing is switched anywhere. */
  simulated: boolean;
  /** An estimate of what the agent cost at AWS, in US dollars. Absent until a look at AWS has read one. Never the bill. */
  cost?: AwsAgentCost;
}

/** What one line of an AWS cost estimate counts. */
export type AwsCostUnit = 'input-tokens' | 'output-tokens' | 'vcpu-hours' | 'gb-hours';

/** One kind of usage Amazon CloudWatch reported for an agent in a month, and what AWS's public price list says it costs. */
export interface AwsCostLine {
  unit: AwsCostUnit;
  /** For tokens: the model, as CloudWatch names it. */
  model?: string;
  /** How much was used in the month. */
  quantity: number;
  /** Usage times the list price, in millionths of a US dollar. Absent: no price was found, and none is guessed. */
  usdMicros?: number;
  /** The price list entry the figure used, in AWS's own words (for example "Nova Micro"). */
  pricedAs?: string;
  /** Why there is no price, when there is none. */
  unpriced?: string;
}

/**
 * An estimate for one agent in one UTC calendar month: usage read from Amazon CloudWatch multiplied by AWS's public
 * list prices. It is not the bill: no discount, credit, free tier or tax is in it, and it covers only what the lines
 * count (model tokens for a Bedrock agent, compute for an AgentCore runtime).
 */
export interface AwsCostEstimate {
  /** YYYY-MM. */
  month: string;
  /** False: CloudWatch lists no usage figures for this agent, so nothing is known for the month. */
  known: boolean;
  lines: AwsCostLine[];
  /** The priced lines added up, in millionths of a US dollar. Absent when usage was found and none of it could be priced. */
  usdMicros?: number;
  /** True when some usage has no price: the total leaves that usage out. */
  incomplete: boolean;
  /** When ACP read this month's figures from AWS. Set by ACP, not by the connection. */
  readAt?: string;
}

/** The estimates kept for one agent: last month and this month, as a look at AWS last read them. */
export interface AwsAgentCost {
  months: AwsCostEstimate[];
  /** True only in the demo: the figures are made up. */
  simulated: boolean;
}

/** One agent found in the installation's AWS account. */
export interface AwsAgentView {
  agentKey: string;
  kind: AwsAgentKind;
  region: string;
  resourceId: string;
  arn: string;
  name: string;
  /** Its status in AWS's own words, e.g. PREPARED or READY. */
  status: string;
  firstSeenAt: string;
  lastSeenAt: string;
  /** False when the latest check no longer found it at AWS. */
  present: boolean;
  /** True when the installation holds permission to switch this agent off and on. */
  canSwitch: boolean;
  /** The entry it is linked to. Absent: nobody has listed this agent. */
  useCase?: { useCaseId: string; name: string; state: UseCaseState };
  /** An estimate of what the agent cost at AWS, in US dollars. Absent until a look at AWS has read one. Never the bill. */
  cost?: AwsAgentCost;
}

export interface AwsAgentsView {
  /** `off`: this installation was not given the AWS connection, or runs somewhere without one. */
  mode: AgentControlMode;
  /** True only in the demo: the agents are made up and nothing is read from or switched at AWS. */
  simulated: boolean;
  regions: string[];
  /** Set when switching is limited to agents that carry this tag at AWS. */
  switchTag?: { key: string; value: string };
  /** The latest look at AWS. `complete` is false when a region or a kind of agent could not be read. */
  lastCheck?: { at: string; by: string; complete: boolean; errors: Array<{ region: string; kind: AwsAgentKind | 'usage' | 'cost'; message: string }> };
  agents: AwsAgentView[];
  counts: { found: number; unregistered: number; problems: number };
}

/**
 * What became of a pause, retire or resume at AWS. `not_linked`: the entry is not linked to an AWS agent, so the
 * decision is recorded and nothing else happens. `read_only`: linked, but this installation may not switch agents.
 * `applied`: AWS confirmed the new state. `partly_applied` and `not_applied`: it did not, and the entry says so.
 */
export type AtAwsOutcome = 'not_linked' | 'read_only' | 'applied' | 'partly_applied' | 'not_applied';

export interface LifecycleResult {
  useCase: UseCaseSummary;
  notice: string;
  atAws: AtAwsOutcome;
}

/** Something on an executive view that needs a person's attention, with where to deal with it. */
export interface DashboardNotice {
  code: 'aws_agents_unregistered' | 'aws_switch_problems' | 'aws_check_incomplete';
  message: string;
  /** A console path. */
  href: string;
}

export interface ApprovalSignoff {
  role: BuiltinRole;
  decision?: 'approve' | 'reject';
  by?: string;
  at?: string;
  comment?: string;
}

export interface ApprovalRecord {
  approvalId: string;
  useCaseId: string;
  useCaseName: string;
  kind: ApprovalKind;
  /** For an exception: the rule it asks to be excused from. */
  ruleId?: RuleId;
  state: ApprovalState;
  requestedBy: string;
  requestedAt: string;
  comment?: string;
  /** Every listed role must sign. One rejection rejects the request. */
  signoffs: ApprovalSignoff[];
  /** The card revision the request was made against. */
  cardHash: string;
  /** What the approvers were asked to approve: an approval does not cover a later change to something riskier. */
  scope?: { risk: RiskLevel; sensitiveData: boolean };
  decidedAt?: string;
}

export interface RuleSetting {
  id: RuleId;
  label: string;
  description: string;
  appliedBy: 'register' | 'declared';
  enabled: boolean;
}
export interface RulesView {
  rules: RuleSetting[];
  revision: number;
}

export interface BudgetsView {
  /** Current UTC month, YYYY-MM. */
  month: string;
  organisationMonthlyLimitMicros: number;
  organisationSpentMicros: number;
  defaultUseCaseMonthlyLimitMicros: number;
  alertThresholdPercent: number;
  useCases: Array<{ useCaseId: string; name: string; limitMicros: number; spentMicros: number; /** False when the default limit applies. */ explicit: boolean }>;
  revision: number;
}

export interface BenefitRecord {
  benefitId: string;
  useCaseId: string;
  businessUnitId: string;
  version: number;
  type: BenefitType;
  periodStart: string;
  periodEnd: string;
  quantity: number;
  unit: string;
  unitValueMicros: number | null;
  amountMicros: number | null;
  monetary: boolean;
  evidence: string;
  assumptions: string;
  attributionRef: string;
  state: BenefitState;
  createdBy: string;
  createdAt: string;
  validation?: { by: string; at: string; decision: 'approve' | 'reject' | 'request_correction'; comment?: string; convertedAmountMicros?: number | null };
  supersedes?: string;
  /** Revenue uplift is recorded margin-adjusted: amount = gross × marginPercent / 100. */
  marginPercent?: number;
  grossAmountMicros?: number | null;
  realisation?: { by: string; at: string; comment?: string };
}

export interface AuditEvent {
  eventId: string;
  at: string;
  actor: { type: 'human' | 'system'; id: string };
  action: string;
  target: { type: string; id: string };
  outcome: 'success' | 'denied' | 'failed';
  reason?: string;
  useCaseId?: string;
  beforeHash?: string;
  afterHash?: string;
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

// ---------------- reporting ----------------

export interface MetricValue {
  metric: string;
  value: number | null; // null => N/A
  unit: 'count' | 'percent' | 'money' | 'hours';
  complete: boolean;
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
  question: string;
  /** Whole UTC months, inclusive, YYYY-MM. */
  period: { from: string; to: string; preset: string };
  currency: Currency;
  widgets: DashboardWidgetData[];
  completeness: { benefitDataAvailable: boolean; notes: string[] };
  /** Things that need attention, on the views of the people who can deal with them. */
  notices?: DashboardNotice[];
  demo: boolean;
}

/** Everything a workspace holds, for the customer to keep or take elsewhere. Audit events are exported separately. */
export interface WorkspaceExport {
  exportedAt: string;
  workspace: { workspaceId: string; name: string; createdAt: string };
  documents: Array<{ docId: string; revision: number; markdown: string }>;
  useCases: Array<{ summary: UseCaseSummary; markdown: string }>;
  activity: ActivityRecord[];
  benefits: BenefitRecord[];
  approvals: ApprovalRecord[];
  members: Member[];
  invitations: Invitation[];
}
