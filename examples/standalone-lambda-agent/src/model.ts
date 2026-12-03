// SPDX-License-Identifier: Apache-2.0
// The agent's own model calls. ACP never calls the model: the agent asks ACP for a permit, then calls Amazon
// Bedrock itself with its workload role (which ACP's IAM controller allows to invoke only the approved models)
// and reports the usage. `bedrockConverse` is the default; tests inject a fake.
import { BedrockRuntimeClient, ConverseCommand } from '@aws-sdk/client-bedrock-runtime';
import type { ModelCallUsage } from '@acp/sdk-js';

export interface ModelRequest {
  /** `permit.invokeModelId`: the approved model ID or inference profile ARN. */
  modelId: string;
  /** `permit.requestMetadata`, passed unchanged so ACP can match the call in Bedrock invocation logs. */
  requestMetadata: Record<string, string>;
  /** `permit.maxOutputTokens`: never ask for more output than the permit allows. */
  maxTokens: number;
  /** `permit.model.synthetic`: the ACP demo model, which is not a Bedrock model. */
  synthetic: boolean;
  system: Array<{ text: string }>;
  messages: Array<{ role: 'user' | 'assistant'; content: Array<{ text: string }> }>;
}
export interface ModelReply {
  text: string;
  usage: ModelCallUsage;
}
export type ModelFn = (req: ModelRequest) => Promise<ModelReply>;

let bedrock: BedrockRuntimeClient | undefined;

/** Calls Amazon Bedrock (Converse API) with the function's own role. */
export const bedrockConverse: ModelFn = async (req) => {
  bedrock ??= new BedrockRuntimeClient({});
  const started = Date.now();
  const out = await bedrock.send(
    new ConverseCommand({
      modelId: req.modelId,
      requestMetadata: req.requestMetadata,
      inferenceConfig: { maxTokens: req.maxTokens },
      system: req.system,
      messages: req.messages,
    }),
  );
  return {
    text: out.output?.message?.content?.map((c) => c.text ?? '').join('') ?? '',
    usage: {
      inputTokens: out.usage?.inputTokens ?? 0,
      outputTokens: out.usage?.outputTokens ?? 0,
      cacheReadTokens: out.usage?.cacheReadInputTokens,
      cacheWriteTokens: out.usage?.cacheWriteInputTokens,
      latencyMs: out.metrics?.latencyMs ?? Date.now() - started,
      providerRequestId: out.$metadata.requestId,
    },
  };
};

/**
 * Stand-in for ACP's synthetic `demo-model` (usable only while ACP runs in demo inference mode): no model is
 * called, the reply is a fixed, clearly labelled summary and the token counts are estimates.
 */
export const syntheticModel: ModelFn = async (req) => {
  const prompt = req.messages.flatMap((m) => m.content.map((c) => c.text)).join('\n');
  const invoiceId = /inv-\d{4}/.exec(prompt)?.[0] ?? 'unknown';
  const text = JSON.stringify({ invoiceId, exceptions: ['synthetic demo response: no model was called'], recommendation: 'review' });
  const chars = prompt.length + req.system.reduce((n, s) => n + s.text.length, 0);
  return { text, usage: { inputTokens: Math.ceil(chars / 4), outputTokens: Math.min(Math.ceil(text.length / 4), req.maxTokens), latencyMs: 0 } };
};

/** Default model function: Bedrock for real models, the local stand-in for ACP's synthetic demo model. */
export const defaultModel: ModelFn = (req) => (req.synthetic ? syntheticModel(req) : bedrockConverse(req));
