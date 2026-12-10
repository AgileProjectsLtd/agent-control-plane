// SPDX-License-Identifier: Apache-2.0
// Lambda bundles built by scripts/build-lambdas.ts and deployed by the application stack (one, the emails'
// words, by the foundation stack).
// Entry paths are relative to the repository root.

export interface LambdaEntry {
  name: string;
  entry: string;
  description: string;
}

export const LAMBDA_ENTRIES = [
  { name: 'api', entry: 'services/api/src/index.ts', description: 'The API: account, workspaces, use cases, decisions, activity, reports and audit' },
  { name: 'ops', entry: 'services/api/src/ops.ts', description: 'Actions for whoever holds the AWS account (status, invite an administrator, purge); invoked with AWS credentials only' },
  { name: 'housekeeping', entry: 'services/api/src/housekeeping.ts', description: 'Erases the contents of deleted workspaces (scheduled)' },
  { name: 'agents', entry: 'services/api/src/agents.ts', description: 'Finds AI agents in this AWS account, reads their usage and switches them off and on; invokes no agent or model and holds no data' },
  { name: 'agent-sync', entry: 'services/api/src/agent-sync.ts', description: 'Daily look at the AWS agents found in this account: state, drift and usage (scheduled; changes nothing at AWS)' },
] as const satisfies readonly LambdaEntry[];

/** Deployed only when the installation has the AWS agent connection (agentControl is not `off`). */
export const AGENT_FUNCTIONS: readonly string[] = ['agents', 'agent-sync'];

export type FunctionKey = (typeof LAMBDA_ENTRIES)[number]['name'];

/**
 * The words of the emails Cognito sends. Deployed by the foundation stack, beside the user pool that calls it, and
 * given no permission to anything.
 */
export const MESSAGES_ENTRY = {
  name: 'messages',
  entry: 'services/api/src/messages.ts',
  description: 'Writes the text of the emails Cognito sends (invitation, password-reset code); holds no permission and calls nothing',
} as const satisfies LambdaEntry;
