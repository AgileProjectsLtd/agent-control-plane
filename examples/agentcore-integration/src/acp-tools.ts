// SPDX-License-Identifier: Apache-2.0
// UNVERIFIED RECIPE: adapter showing how an agent hosted on Amazon Bedrock AgentCore Runtime
// (or any framework) routes model and tool calls through Agent Control Plane. AgentCore is
// not a dependency of ACP and this code has not been tested against AgentCore.
import { AgentControlPlaneClient, type ModelMessage } from '@acp/sdk-js';

export interface AcpBridgeOptions {
  endpoint: string;
  region: string;
  model: string;
}

/**
 * Wraps one agent invocation (session) as one ACP run. The framework's own model client
 * must be replaced by `invokeModel` so inference is mediated; the workload role must not
 * hold bedrock:InvokeModel (ACP's boundary denies it).
 */
export class AcpBridge {
  private readonly ac: AgentControlPlaneClient;
  constructor(private readonly opts: AcpBridgeOptions) {
    this.ac = new AgentControlPlaneClient({ endpoint: opts.endpoint, region: opts.region });
  }

  async session<T>(sessionId: string, fn: (tools: { model(messages: ModelMessage[], step: number): Promise<string>; tool(toolId: string, input: Record<string, unknown>, step: number): Promise<unknown> }) => Promise<T>): Promise<T> {
    const run = await this.ac.startRun({ idempotencyKey: `agentcore:${sessionId}` });
    try {
      const result = await fn({
        model: async (messages, step) => {
          const out = await this.ac.invokeModel(run.id, { model: this.opts.model, messages, maxOutputTokens: 1024, idempotencyKey: `${sessionId}:model:${step}` });
          return out.output?.content.map((c) => c.text).join('') ?? '';
        },
        tool: async (toolId, input, step) => {
          const r = await this.ac.invokeTool(run.id, toolId, { input, idempotencyKey: `${sessionId}:tool:${toolId}:${step}` });
          // Approval-gated actions return immediately; surface to the framework as a pending result.
          return r.status === 'waiting_approval' ? { pending: true, actionId: r.actionId, runId: run.id } : r.result;
        },
      });
      await this.ac.completeRun(run.id, { technicalStatus: 'succeeded' });
      return result;
    } catch (e) {
      await this.ac.completeRun(run.id, { technicalStatus: 'failed' }).catch(() => undefined);
      throw e;
    }
  }
}
