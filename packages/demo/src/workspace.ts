// SPDX-License-Identifier: Apache-2.0
// What one demo visitor works in: a private slice of the demo's storage that behaves like a whole installation
// with a single workspace in it. No AWS clients, and no identity service: the people are the fictional ones in
// the content files.
import type { AppContext, BlobStore, DirectoryUser, IdentityDirectory, InstallationInfo, Logger, TableStore, VerifiedClaims } from '@acp/core';
import { ScopedBlobStore, ScopedTableStore, scopePrefix } from '@acp/core';
import type { Person } from './content';

/** The fictional people, each with an address the workspace treats as verified. Read-only. */
export class DemoDirectory implements IdentityDirectory {
  readonly simulated = true;
  private readonly byId: Map<string, DirectoryUser>;
  constructor(people: Person[]) {
    this.byId = new Map(people.map((p) => [p.userId, { userId: p.userId, email: p.email, emailVerified: true, enabled: true }]));
  }
  async getUser(userId: string) {
    const u = this.byId.get(userId);
    return u ? { ...u } : undefined;
  }
  /** The demo has no accounts to make and emails nobody. */
  async ensureAccount(): Promise<never> {
    throw new Error('the demo has no sign-in accounts');
  }
}

export const DEMO_ACCOUNT = '000000000000';

export function demoInstallation(release: { version: string; sourceCommit: string | null }): InstallationInfo {
  return {
    installationName: 'demo',
    region: 'us-east-1',
    accountId: DEMO_ACCOUNT,
    partition: 'aws',
    tablePrefix: 'acp-demo-',
    version: release.version,
    sourceCommit: release.sourceCommit ?? undefined,
    local: false,
    demo: true,
  };
}

/** The sign-in details the product would see for one of the fictional people. */
export const claimsFor = (p: Pick<Person, 'userId' | 'email'>): VerifiedClaims => ({ sub: p.userId, username: p.userId, email: p.email, token_use: 'access' });

export interface VisitorContextInput {
  /** The demo's shared storage. */
  store: TableStore;
  blobs: BlobStore;
  log: Logger;
  /** The visitor's demo workspace id and generation: together they name the slice of storage. */
  workspaceId: string;
  generation: number;
  /** When set, everything the visitor writes is deleted by storage no later than this. */
  ttlEpochSeconds?: number;
  people: Person[];
  release: { version: string; sourceCommit: string | null };
  now: () => Date;
}

/**
 * The root context for one visitor. Everything they read or write is prefixed with their own scope, so the
 * product's account and workspace services run inside it unchanged and cannot reach another visitor's data.
 */
export function visitorContext(i: VisitorContextInput): AppContext {
  const prefix = scopePrefix(i.workspaceId, i.generation);
  return {
    store: new ScopedTableStore(i.store, prefix, i.ttlEpochSeconds),
    blobs: new ScopedBlobStore(i.blobs, prefix),
    clock: { now: i.now },
    log: i.log,
    installation: demoInstallation(i.release),
    directory: new DemoDirectory(i.people),
  };
}
