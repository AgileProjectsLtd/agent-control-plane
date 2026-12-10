// SPDX-License-Identifier: Apache-2.0
// The example organisation's installation: no AWS clients, and no identity service. The people are the made-up ones
// in the content files, and its AWS account, if any, is simulated.
import type { AgentConnector, DirectoryUser, IdentityDirectory, InstallationInfo, SimulatedAgent, TableStore, VerifiedClaims } from '@acp/core';
import { SimulatedAgentConnector, storedAgentState } from '@acp/core';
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
export const simulatedAgents = (a: DemoAwsAgents): SimulatedAgent[] => a.agents.map(({ kind, resourceId, name, status, monthlyUses, monthlyCost, aliases }) => ({ kind, region: a.region, resourceId, name, status, ...(monthlyUses === undefined ? {} : { monthlyUses }), ...(monthlyCost ? { monthlyCost: monthlyCost.map((l) => ({ ...l })) } : {}), ...(aliases ? { aliases: aliases.map((x) => ({ ...x })) } : {}) }));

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
