// SPDX-License-Identifier: Apache-2.0
// Lambda entry points for the Invoice Review reference agent. Deployed by the agent team's
// own CDK app and pipeline under an ACP-provisioned workload role. Never installed with ACP.
import { AgentControlPlaneClient } from '@acp/sdk-js';
import { resumePending, reviewInvoice, type TaskEvent } from './agent';
import { DynamoDbStateStore } from './state-dynamodb';

const env = (k: string, d?: string) => {
  const v = process.env[k] ?? d;
  if (!v) throw new Error(`missing environment variable ${k}`);
  return v;
};

let client: AgentControlPlaneClient | undefined;
const ac = () => (client ??= new AgentControlPlaneClient({ endpoint: env('AGENT_CONTROL_ENDPOINT'), region: env('AWS_REGION') }));
const store = () => new DynamoDbStateStore(env('STATE_TABLE'));
const settings = () => ({ model: env('ACP_MODEL', 'demo-model'), apMailbox: env('AP_MAILBOX', 'accounts-payable@example.org'), maxOutputTokens: Number(env('MAX_OUTPUT_TOKENS', '512')) });

/** Task handler: invoked by the application (e.g. a queue or test pipeline) with {taskId, invoiceId}. */
export async function handler(event: TaskEvent) {
  return reviewInvoice(ac(), store(), settings(), event);
}

/** Scheduled resume handler: completes runs whose approval-gated actions have finished. */
export async function resume() {
  return { resumed: await resumePending(ac(), store()) };
}
