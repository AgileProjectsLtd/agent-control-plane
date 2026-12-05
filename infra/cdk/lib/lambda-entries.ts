// SPDX-License-Identifier: Apache-2.0
// Lambda bundles built by scripts/build-lambdas.ts and deployed by the application stack.
// Entry paths are relative to the repository root.

export interface LambdaEntry {
  name: string;
  entry: string;
  description: string;
}

export const LAMBDA_ENTRIES = [
  { name: 'api', entry: 'services/api/src/index.ts', description: 'The API: account, workspaces, register, decisions, activity, reports and audit' },
  { name: 'ops', entry: 'services/api/src/ops.ts', description: 'Actions for whoever holds the AWS account (status, invite an administrator, purge); invoked with AWS credentials only' },
  { name: 'housekeeping', entry: 'services/api/src/housekeeping.ts', description: 'Erases the contents of deleted workspaces (scheduled)' },
  { name: 'agents', entry: 'services/api/src/agents.ts', description: 'Finds AI agents in this AWS account, reads their usage and switches them off and on; invokes no agent or model and holds no data' },
  { name: 'agent-sync', entry: 'services/api/src/agent-sync.ts', description: 'Daily look at the AWS agents found in this account: state, drift and usage (scheduled; changes nothing at AWS)' },
] as const satisfies readonly LambdaEntry[];

/** Deployed only when the installation has the AWS agent connection (agentControl is not `off`). */
export const AGENT_FUNCTIONS: readonly string[] = ['agents', 'agent-sync'];

export type FunctionKey = (typeof LAMBDA_ENTRIES)[number]['name'];

/**
 * Bundles for the OPT-IN interactive demo stack only (infra/cdk/bin/demo.ts). The customer
 * application stack never iterates this list, so no demo code or endpoint is deployed by default.
 */
export const DEMO_LAMBDA_ENTRIES: Array<LambdaEntry & { embedDemoContent: true }> = [
  { name: 'demo-api', entry: 'services/demo-api/src/index.ts', description: 'Interactive demo: session-scoped product API over a fictional baseline (demo installations only)', embedDemoContent: true },
];
