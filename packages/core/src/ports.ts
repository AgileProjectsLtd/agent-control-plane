// SPDX-License-Identifier: Apache-2.0
// Ports to external systems. AWS implementations live in @acp/aws-adapters;
// in-memory/simulated implementations live in ./adapters and are labelled as such.
import type { CompiledWorkloadRole, ObservedRole } from '@acp/iam-policy-compiler';
import type { Clock } from './ids';
import type { TableStore } from './store';

export interface BlobStore {
  /** Writes an immutable object. Implementations must refuse to overwrite. */
  putImmutable(key: string, body: string, contentType: string): Promise<void>;
  get(key: string): Promise<string | undefined>;
}

export interface ModelInvocation {
  modelId: string;
  inferenceProfileArn?: string | null;
  messages: Array<{ role: 'user' | 'assistant'; content: Array<{ text: string }> }>;
  system?: Array<{ text: string }>;
  maxOutputTokens: number;
  temperature?: number;
  topP?: number;
  stopSequences?: string[];
  timeoutMs: number;
}

export interface ModelResult {
  outputText: string;
  stopReason: string;
  usage: { inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number };
  latencyMs: number;
  providerRequestId?: string;
  effectiveModelId: string;
}

/** Error classes the gateway distinguishes for reservation handling. */
export class ProviderRejectedError extends Error {
  // Definitive failure before any billable processing (validation, access denied, throttled).
  constructor(message: string, readonly throttled = false) {
    super(message);
    this.name = 'ProviderRejectedError';
  }
}
export class ProviderAmbiguousError extends Error {
  // Outcome unknown (timeout, 5xx, connection reset). Reservation is retained.
  constructor(message: string) {
    super(message);
    this.name = 'ProviderAmbiguousError';
  }
}

export interface ModelProvider {
  readonly name: 'aws-bedrock' | 'synthetic-demo';
  invoke(req: ModelInvocation): Promise<ModelResult>;
}

export interface ModelPreflightResult {
  ok: boolean;
  modelId: string;
  checks: Array<{ name: string; ok: boolean; detail: string }>;
}

export interface ModelCatalogueInspector {
  /** Verifies model availability metadata without inference permissions. */
  preflight(modelId: string, region: string, inferenceProfileArn?: string | null): Promise<ModelPreflightResult>;
}

export interface EmailMessage {
  sender: string;
  recipient: string;
  subject: string;
  body: string;
  idempotencyKey: string;
}
export interface EmailSender {
  send(msg: EmailMessage): Promise<{ messageId: string }>;
}

export interface IamController {
  readonly simulated: boolean;
  /** Creates or updates an ACP-owned role to the compiled desired state. */
  apply(desired: CompiledWorkloadRole): Promise<ObservedRole>;
  /** Reads actual configuration of a role (by name) without modifying it. */
  observe(roleName: string, path?: string): Promise<ObservedRole>;
}

export interface LambdaObservation {
  functionArn: string;
  version: string;
  codeSha256: string; // base64
  roleArn: string;
  state?: string;
  lastModified?: string;
}
export interface DeploymentVerifier {
  readonly simulated: boolean;
  observeLambda(functionArn: string, version: string): Promise<LambdaObservation | undefined>;
}

export interface DirectoryUser {
  userId: string;
  email: string;
  enabled: boolean;
  status: string;
  groups: string[];
}
export interface IdentityDirectory {
  readonly simulated: boolean;
  getUser(userId: string): Promise<DirectoryUser | undefined>;
  listUsers(): Promise<DirectoryUser[]>;
  invite(email: string, groups: string[]): Promise<DirectoryUser>;
  setGroups(userId: string, groups: string[]): Promise<DirectoryUser>;
}

export interface QueueMessage {
  type: 'approval.dispatch' | 'telemetry.event';
  id: string;
  payload: Record<string, unknown>;
}
export interface QueuePublisher {
  publish(queue: 'approvals' | 'telemetry', msg: QueueMessage): Promise<void>;
}

export interface Logger {
  info(msg: string, fields?: Record<string, unknown>): void;
  warn(msg: string, fields?: Record<string, unknown>): void;
  error(msg: string, fields?: Record<string, unknown>): void;
}

export interface InstallationInfo {
  installationName: string;
  region: string;
  accountId: string;
  partition: string;
  agentApiId: string;
  tablePrefix: string;
  secretPrefix: string;
  version: string;
  /** True only for the local demo server; never true in AWS. */
  local: boolean;
  /** True only for an explicitly enabled synthetic demo installation (never a customer installation). */
  demo?: boolean;
  /** Exact source commit of this build, when known (ACP_SOURCE_COMMIT). */
  sourceCommit?: string;
}

export interface AppContext {
  store: TableStore;
  blobs: BlobStore;
  clock: Clock;
  log: Logger;
  installation: InstallationInfo;
  models: Partial<Record<'aws-bedrock' | 'synthetic-demo', ModelProvider>>;
  modelInspector?: ModelCatalogueInspector;
  email?: EmailSender;
  iam?: IamController;
  deployments?: DeploymentVerifier;
  directory?: IdentityDirectory;
  queue?: QueuePublisher;
}

export const consoleLogger: Logger = {
  info: (msg, fields) => console.log(JSON.stringify({ level: 'info', msg, ...redactFields(fields) })),
  warn: (msg, fields) => console.warn(JSON.stringify({ level: 'warn', msg, ...redactFields(fields) })),
  error: (msg, fields) => console.error(JSON.stringify({ level: 'error', msg, ...redactFields(fields) })),
};

const SENSITIVE = /(prompt|messages|content|body|text|secret|password|token|authorization|credential|payload|input|output)/i;

/** Drops sensitive keys from structured log fields (no prompt or secret logging by default). */
export function redactFields(fields: Record<string, unknown> | undefined): Record<string, unknown> {
  if (!fields) return {};
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(fields)) {
    if (SENSITIVE.test(k)) out[k] = '[redacted]';
    else if (v && typeof v === 'object' && !Array.isArray(v)) out[k] = redactFields(v as Record<string, unknown>);
    else out[k] = v;
  }
  return out;
}
