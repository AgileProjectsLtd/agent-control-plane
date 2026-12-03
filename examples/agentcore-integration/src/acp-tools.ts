// SPDX-License-Identifier: Apache-2.0
// UNVERIFIED RECIPE: adapter showing how an agent hosted on Amazon Bedrock AgentCore Runtime
// (or any framework) brings its model and tool calls under Agent Control Plane. AgentCore is
// not a dependency of ACP and this code has not been tested against AgentCore.
import { BedrockRuntimeClient, ConverseCommand, type Message, type SystemContentBlock } from '@aws-sdk/client-bedrock-runtime';
import { AgentControlPlaneClient } from '@acp/sdk-js';

export interface AcpBridgeOptions {
  endpoint: string;
  region: string;
  /** ACP catalogue alias granted in the Agent Card (not a Bedrock model ID). */
  model: string;
  /** Token ceilings requested in each permit. Exceeding them trips ACP's model circuit breaker. */
  maxInputTokens?: number;
  maxOutputTokens?: number;
}

/**
 * Wraps one agent invocation (session) as one ACP run. ACP never calls the model: before each model
 * call the bridge asks ACP for a permit, then calls Amazon Bedrock itself with the runtime's execution
 * role — which holds bedrock:InvokeModel only on the approved model ARNs, granted by ACP — passing the
 * permit's `requestMetadata`, and reports the usage. The framework's own model client must go through
 * `model()` so that no call is made without a permit.
 */
export class AcpBridge {
  private readonly ac: AgentControlPlaneClient;
  private readonly bedrock: BedrockRuntimeClient;
  constructor(private readonly opts: AcpBridgeOptions) {
    this.ac = new AgentControlPlaneClient({ endpoint: opts.endpoint, region: opts.region });
    this.bedrock = new BedrockRuntimeClient({ region: opts.region });
  }

  async session<T>(
    sessionId: string,
    fn: (tools: { model(messages: Message[], step: number, system?: SystemContentBlock[]): Promise<string>; tool(toolId: string, input: Record<string, unknown>, step: number): Promise<unknown> }) => Promise<T>,
  ): Promise<T> {
    const run = await this.ac.startRun({ idempotencyKey: `agentcore:${sessionId}` });
    try {
      const result = await fn({
        model: async (messages, step, system) => {
          const { result } = await this.ac.withModelPermit(
            run.id,
            { model: this.opts.model, maxInputTokens: this.opts.maxInputTokens ?? 8_000, maxOutputTokens: this.opts.maxOutputTokens ?? 1_024, idempotencyKey: `${sessionId}:model:${step}` },
            async (permit) => {
              const started = Date.now();
              const out = await this.bedrock.send(
                new ConverseCommand({
                  modelId: permit.invokeModelId,
                  requestMetadata: permit.requestMetadata,
                  inferenceConfig: { maxTokens: permit.maxOutputTokens },
                  system,
                  messages,
                }),
              );
              return {
                result: out.output?.message?.content?.map((c) => c.text ?? '').join('') ?? '',
                usage: {
                  inputTokens: out.usage?.inputTokens ?? 0,
                  outputTokens: out.usage?.outputTokens ?? 0,
                  cacheReadTokens: out.usage?.cacheReadInputTokens,
                  cacheWriteTokens: out.usage?.cacheWriteInputTokens,
                  latencyMs: out.metrics?.latencyMs ?? Date.now() - started,
                  providerRequestId: out.$metadata.requestId,
                },
              };
            },
          );
          return result;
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
