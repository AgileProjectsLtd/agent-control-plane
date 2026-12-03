// SPDX-License-Identifier: Apache-2.0
// Lambda entry points for the Invoice Review reference agent. Deployed by the agent team's
// own CDK app and pipeline under an ACP-provisioned workload role, which may invoke only the Bedrock models
// approved for this agent. Never installed with ACP. `ask` is the fleet-test entry point (infra/fleet-stack.ts).
import { randomUUID } from 'node:crypto';
import { AgentControlPlaneClient } from '@acp/sdk-js';
import { resumePending, reviewInvoice, type TaskEvent } from './agent';
import { runAsk, type AskEvent } from './ask';
import { bedrockConverse, defaultModel } from './model';
import { DynamoDbStateStore } from './state-dynamodb';

const env = (k: string, d?: string) => {
  const v = process.env[k] ?? d;
  if (!v) throw new Error(`missing environment variable ${k}`);
  return v;
};

let client: AgentControlPlaneClient | undefined;
const ac = () => (client ??= new AgentControlPlaneClient({ endpoint: env('AGENT_CONTROL_ENDPOINT'), region: env('AWS_REGION') }));
const store = () => new DynamoDbStateStore(env('STATE_TABLE'));
const settings = () => ({ model: env('ACP_MODEL', 'demo-model'), apMailbox: env('AP_MAILBOX', 'accounts-payable@example.org'), maxOutputTokens: Number(env('MAX_OUTPUT_TOKENS', '512')), maxInputTokens: Number(env('MAX_INPUT_TOKENS', '8000')) });

/** Task handler: invoked by the application (e.g. a queue or test pipeline) with {taskId, invoiceId}. */
export async function handler(event: TaskEvent) {
  return reviewInvoice(ac(), defaultModel, store(), settings(), event);
}

/** Scheduled resume handler: completes runs whose approval-gated actions have finished. */
export async function resume() {
  return { resumed: await resumePending(ac(), store()) };
}

/** Fleet-mode handler: one ACP run of 1-3 short permitted model calls, invoked by EventBridge Scheduler. */
export async function ask(event: AskEvent, context?: { awsRequestId?: string }) {
  const askSettings = { agentId: env('ACP_AGENT_ID'), model: env('ACP_MODEL'), maxInputTokens: Number(env('MAX_INPUT_TOKENS', '1000')), maxOutputTokens: Number(env('MAX_OUTPUT_TOKENS', '200')) };
  return runAsk(ac(), bedrockConverse, askSettings, event, { requestId: context?.awsRequestId ?? randomUUID() });
}
