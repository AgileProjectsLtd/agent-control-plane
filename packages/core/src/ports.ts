// SPDX-License-Identifier: Apache-2.0
// Ports to external systems. AWS implementations live in @acp/aws-adapters;
// in-memory/simulated implementations live in ./adapters and are labelled as such.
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
/** The sign-in service's record of a person. Read-only: people sign themselves up. */
export interface IdentityDirectory {
  readonly simulated: boolean;
  getUser(userId: string): Promise<DirectoryUser | undefined>;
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
  /** True only for the synthetic demo (never the hosted service). */
  demo?: boolean;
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
