// SPDX-License-Identifier: Apache-2.0
// Ports to external systems. AWS implementations live in @acp/aws-adapters;
// in-memory/simulated implementations live in ./adapters and are labelled as such.
import type { AgentSwitchState, AwsAgentKind, AwsCostEstimate } from '@acp/contracts';
import type { Clock } from './ids';
import type { TableStore } from './store';

export interface BlobStore {
  /** Writes an immutable object. Implementations must refuse to overwrite. */
  putImmutable(key: string, body: string, contentType: string): Promise<void>;
  get(key: string): Promise<string | undefined>;
  /** Deletes every object whose key starts with `prefix`, all versions included (workspace deletion). Returns the count. */
  deletePrefix(prefix: string): Promise<number>;
}

export interface DirectoryUser {
  userId: string;
  email: string;
  /** True when the sign-in service has verified the person controls this address. */
  emailVerified: boolean;
  enabled: boolean;
}
/**
 * What the sign-in service did for an address: `created` an account and emailed a temporary password, `resent`
 * that email to an account nobody has signed in to yet, or found that one `exists` and is in use (no email).
 */
export type AccountOutcome = 'created' | 'resent' | 'exists';
/** The sign-in service's record of a person. Nobody can make their own account: one is made when they are invited. */
export interface IdentityDirectory {
  readonly simulated: boolean;
  getUser(userId: string): Promise<DirectoryUser | undefined>;
  /** Makes sure `email` has an account to sign in with. The sign-in service, not the product, sends the email. */
  ensureAccount(email: string): Promise<AccountOutcome>;
}

// ---------------- AI agents at a provider ----------------

/** Names one agent at the provider. */
export interface AgentRef {
  kind: AwsAgentKind;
  region: string;
  resourceId: string;
  arn: string;
}
export interface FoundAgent extends AgentRef {
  name: string;
  /** Its status in the provider's own words. */
  status: string;
  /** True when this installation holds permission to switch this agent off and on. */
  canSwitch: boolean;
}
export interface AgentListing {
  agents: FoundAgent[];
  /** Regions or kinds that could not be read. A listing with errors is incomplete, and is never treated as "nothing there". */
  errors: Array<{ region: string; kind: AwsAgentKind; message: string }>;
}
/** Whether an agent takes new requests, as the provider reports it now. */
export interface AgentReading {
  state: AgentSwitchState;
  /** One plain sentence saying what was found. */
  detail: string;
}
/** What a switch-off changed, so that switching on puts back only that. */
export interface AgentRestore {
  /** Bedrock agent: the aliases that accepted requests before they were switched off. */
  aliasIds?: string[];
  /** AgentCore runtime: true when the switch-off added its statement to the runtime's resource-based policy. */
  statement?: boolean;
}
export interface AgentSwitchResult extends AgentReading {
  /** Switch-off only: what it changed. */
  restore?: AgentRestore;
  /** What could not be done, one plain sentence each. Empty when everything asked for was done. */
  failures: string[];
}

export type AgentConnectorErrorCode = 'access_denied' | 'not_found' | 'read_only' | 'unavailable' | 'invalid';
/** A call to the provider that failed as a whole. The message is safe to show and to keep in the audit trail. */
export class AgentConnectorError extends Error {
  constructor(readonly code: AgentConnectorErrorCode, message: string) {
    super(message);
    this.name = 'AgentConnectorError';
  }
}

/**
 * A connection to the place AI agents run. It finds them, reads how much they were used and switches them off
 * and on. It never runs, invokes, creates, changes or deletes an agent, and never sees a prompt or an answer.
 * One provider is implemented (AWS, in @acp/aws-adapters); a simulated one stands in for it in tests and the demo.
 */
/** One agent's cost estimates, a month each. */
export interface AgentCostReading {
  arn: string;
  months: AwsCostEstimate[];
}

export interface AgentConnector {
  /** True for the simulated connector: nothing it reports is evidence from a provider. */
  readonly simulated: boolean;
  /** `read-only`: switchOff and switchOn always fail with `read_only`. */
  readonly mode: 'full' | 'read-only';
  readonly regions: readonly string[];
  /** Set when switching is limited to agents carrying this tag. */
  readonly switchTag?: { key: string; value: string };
  list(): Promise<AgentListing>;
  /** Uses in one UTC calendar month (YYYY-MM) for each agent. `null`: the provider has no figure for it. */
  readUsage(agents: AgentRef[], month: string): Promise<Array<{ arn: string; uses: number | null }>>;
  /**
   * An estimate of what each agent cost at the provider in each of the UTC months asked for: usage the provider
   * reports multiplied by its public list prices, in US dollars. Never the bill. Usage with no price is returned
   * as usage, without a figure.
   */
  readCost(agents: AgentRef[], months: string[]): Promise<AgentCostReading[]>;
  readState(agent: AgentRef): Promise<AgentReading>;
  /** Makes the agent refuse new requests, then reads its state back. Never reports `off` unless the provider did. */
  switchOff(agent: AgentRef): Promise<AgentSwitchResult>;
  /** Undoes a switch-off: only what `restore` says was changed. Then reads the state back. */
  switchOn(agent: AgentRef, restore?: AgentRestore): Promise<AgentSwitchResult>;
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
  tablePrefix: string;
  version: string;
  /** True only for the local server; never true in AWS. */
  local: boolean;
  /** True only for the synthetic demo (never an installation). */
  demo?: boolean;
  /**
   * Set by every installation: it holds one organisation, and only this address (named when it was installed)
   * may set that organisation up. Everyone else joins by invitation. Not set by the demo, the local test
   * harness or unit tests, which keep many workspaces side by side.
   */
  singleOrganisation?: { adminEmail: string };
  /** Exact source commit of this build, when known (ACP_SOURCE_COMMIT). */
  sourceCommit?: string;
}

/**
 * What a unit of work runs against. The root context sees shared storage; a workspace context is the same thing
 * with storage narrowed to one workspace (`workspace` set), which is all a workspace route handler ever receives.
 */
export interface AppContext {
  store: TableStore;
  blobs: BlobStore;
  clock: Clock;
  log: Logger;
  installation: InstallationInfo;
  directory?: IdentityDirectory;
  /** The connection to AI agents in the installation's own AWS account. Absent when installed without one. */
  agents?: AgentConnector;
  workspace?: { workspaceId: string; name: string };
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
