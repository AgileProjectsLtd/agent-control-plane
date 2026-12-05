// SPDX-License-Identifier: Apache-2.0
// What one demo visitor works in: a private slice of the demo's storage that behaves like a whole installation
// with a single workspace in it. No AWS clients, and no identity service: the people are the fictional ones in
// the content files.
import type { AgentConnector, AppContext, BlobStore, DirectoryUser, IdentityDirectory, InstallationInfo, Logger, SimulatedAgent, TableStore, VerifiedClaims } from '@acp/core';
import { ScopedBlobStore, ScopedTableStore, SimulatedAgentConnector, scopePrefix, storedAgentState } from '@acp/core';
import type { DemoAwsAgents, Person } from './content';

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

/** The made-up agents of the demo's simulated AWS account, as that account starts out. */
export const simulatedAgents = (a: DemoAwsAgents): SimulatedAgent[] => a.agents.map(({ kind, resourceId, name, status, monthlyUses, aliases }) => ({ kind, region: a.region, resourceId, name, status, ...(monthlyUses === undefined ? {} : { monthlyUses }), ...(aliases ? { aliases: aliases.map((x) => ({ ...x })) } : {}) }));

/**
 * The demo's stand-in for the connection to AWS agents: a simulated account kept in the visitor's own storage, so
 * that switching an agent off is seen to work and is theirs alone. It reaches no AWS account, and everything it
 * reports is labelled simulated. Undefined when the content has no simulated account.
 */
export function simulatedConnection(store: TableStore, a: DemoAwsAgents | undefined): AgentConnector | undefined {
  return a ? new SimulatedAgentConnector({ state: storedAgentState(store, simulatedAgents(a)), regions: [a.region], accountId: DEMO_ACCOUNT }) : undefined;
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
  /** The simulated AWS account, when the demo content has one. */
  awsAgents?: DemoAwsAgents;
  release: { version: string; sourceCommit: string | null };
  now: () => Date;
}

/**
 * The root context for one visitor. Everything they read or write is prefixed with their own scope, so the
 * product's account and workspace services run inside it unchanged and cannot reach another visitor's data.
 */
export function visitorContext(i: VisitorContextInput): AppContext {
  const prefix = scopePrefix(i.workspaceId, i.generation);
  const store = new ScopedTableStore(i.store, prefix, i.ttlEpochSeconds);
  const agents = simulatedConnection(store, i.awsAgents);
  return {
    store,
    blobs: new ScopedBlobStore(i.blobs, prefix),
    clock: { now: i.now },
    log: i.log,
    installation: demoInstallation(i.release),
    directory: new DemoDirectory(i.people),
    ...(agents ? { agents } : {}),
  };
}
