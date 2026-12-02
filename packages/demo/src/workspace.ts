// SPDX-License-Identifier: Apache-2.0
// Builds the per-request AppContext for one demo workspace: scoped storage, the workspace's
// virtual clock, synthetic providers only (no Bedrock, SES, IAM or AWS clients), a fictional
// people directory and simulated, labelled verifiers.
import { createHash } from 'node:crypto';
import type { AppContext, BlobStore, DirectoryUser, IdentityDirectory, InstallationInfo, Logger, ModelInvocation, ModelProvider, ModelResult, TableStore } from '@acp/core';
import { AcpError, SimulatedDeploymentVerifier, SimulatedIamController } from '@acp/core';
import { ScopedBlobStore, ScopedTableStore } from './scope';

export interface Person {
  userId: string;
  displayName: string;
  title?: string;
  groups: string[];
}

/** Read-only fictional directory used to resolve Agent Card owners in demo workspaces. */
export class DemoDirectory implements IdentityDirectory {
  readonly simulated = true;
  private readonly byId: Map<string, DirectoryUser>;
  constructor(people: Person[]) {
    this.byId = new Map(people.map((p) => [p.userId, { userId: p.userId, email: `${p.userId}@example.org`, enabled: true, status: 'FICTIONAL', groups: p.groups }]));
  }
  async getUser(userId: string) {
    return this.byId.get(userId);
  }
  async listUsers() {
    return [...this.byId.values()];
  }
  async invite(): Promise<DirectoryUser> {
    throw new AcpError('forbidden', 'user administration is not available in the demo', { status: 403 });
  }
  async setGroups(): Promise<DirectoryUser> {
    throw new AcpError('forbidden', 'user administration is not available in the demo', { status: 403 });
  }
}

/**
 * Deterministic synthetic model for scenarios: never calls a provider. Input tokens are derived
 * from the request text (bytes / 4); output tokens equal the requested maximum, so the scenario
 * driver controls usage while costs are computed by the real gateway from catalogue prices.
 */
export class ScenarioModelProvider implements ModelProvider {
  readonly name = 'synthetic-demo' as const;
  calls = 0;
  async invoke(req: ModelInvocation): Promise<ModelResult> {
    this.calls++;
    const prompt = req.messages.map((m) => m.content.map((c) => c.text).join('\n')).join('\n');
    const digest = createHash('sha256').update(prompt).digest('hex').slice(0, 10);
    const inputTokens = Math.max(1, Math.ceil(Buffer.byteLength(prompt, 'utf8') / 4) + (req.system ? 8 : 0));
    return {
      outputText: `[synthetic output ${digest}] Fictional result for a simulated agent. No model was invoked.`,
      stopReason: 'end_turn',
      usage: { inputTokens, outputTokens: req.maxOutputTokens, cacheReadTokens: 0, cacheWriteTokens: 0 },
      latencyMs: 200 + (parseInt(digest.slice(0, 4), 16) % 1800),
      providerRequestId: `synthetic-${digest}`,
      effectiveModelId: req.modelId,
    };
  }
}

export const DEMO_ACCOUNT = '000000000000';

export function demoInstallation(release: { version: string; sourceCommit: string | null }): InstallationInfo {
  return {
    installationName: 'demo',
    region: 'us-east-1',
    accountId: DEMO_ACCOUNT,
    partition: 'aws',
    agentApiId: 'demoapi000',
    tablePrefix: 'acp-demo-',
    secretPrefix: 'acp/demo/',
    version: release.version,
    sourceCommit: release.sourceCommit ?? undefined,
    local: false,
    demo: true,
  };
}

export interface WorkspaceContextInput {
  store: TableStore;
  blobs: BlobStore;
  log: Logger;
  prefix: string;
  ttlEpochSeconds?: number;
  virtualNow: Date;
  people: Person[];
  release: { version: string; sourceCommit: string | null };
  provider?: ScenarioModelProvider;
}

export type WorkspaceContext = AppContext & { provider: ScenarioModelProvider; deployments: SimulatedDeploymentVerifier; setVirtualNow(d: Date): void };

export function workspaceContext(i: WorkspaceContextInput): WorkspaceContext {
  const provider = i.provider ?? new ScenarioModelProvider();
  let virtual = new Date(i.virtualNow.getTime());
  const installation = demoInstallation(i.release);
  return {
    store: new ScopedTableStore(i.store, i.prefix, i.ttlEpochSeconds),
    blobs: new ScopedBlobStore(i.blobs, i.prefix),
    clock: { now: () => new Date(virtual.getTime()) },
    log: i.log,
    installation,
    models: { 'synthetic-demo': provider },
    provider,
    // Simulated, labelled verifiers. Demo coverage is never reported as AWS-managed.
    iam: new SimulatedIamController(DEMO_ACCOUNT),
    deployments: new SimulatedDeploymentVerifier(),
    directory: new DemoDirectory(i.people),
    setVirtualNow(d: Date) {
      virtual = new Date(d.getTime());
    },
  };
}
