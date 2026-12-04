// SPDX-License-Identifier: Apache-2.0
// Wire types for the human API (/api/v1).
import type { AgentState, BenefitState, BenefitType, CoverageLevel, Permission, ReasonCode, RiskLevel, Stage, BuiltinRole } from './vocabulary';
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
  demoMode: boolean;
  configRevision: number;
  setupComplete: boolean;
  degraded: Array<{ feature: string; reason: string }>;
  version: string;
}

export interface AgentSummary {
  agentId: string;
  name: string;
  businessUnitId: string;
  businessOwnerUserId?: string;
  technicalOwnerUserId?: string;
  risk: RiskLevel;
  state: AgentState;
  modelRefs: string[];
  /** How far the control plane reaches into this use case. Always `declared` until a provider connection exists. */
  coverage: CoverageLevel;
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
  /** Most recent day with recorded activity (YYYY-MM-DD), from daily summaries. */
  lastActivityDay?: string;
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
  actor: { type: 'human' | 'system'; id: string };
  action: string;
  target: { type: string; id: string };
  outcome: 'success' | 'denied' | 'failed';
  reason?: string;
  agentId?: string;
  stage?: Stage;
  beforeHash?: string;
  afterHash?: string;
  /** Configuration manifest revision the event belongs to, where relevant. */
  configRevision?: number;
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
  unit: 'count' | 'percent' | 'micro_usd' | 'tokens' | 'ratio' | 'hours';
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
  completeness: { benefitDataAvailable: boolean; notes: string[] };
  demo: boolean;
}
