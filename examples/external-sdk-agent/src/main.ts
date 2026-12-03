// SPDX-License-Identifier: Apache-2.0
// Minimal external agent using the ACP SDK from any AWS compute (EC2, ECS task, CodeBuild,
// a developer workstation with an assumed role). Credentials come from the default AWS
// provider chain; the calling role must be bound to the agent stage in ACP. ACP never calls the model:
// the agent asks ACP for a permit, calls Amazon Bedrock itself (the role may invoke only the approved
// models) and reports the usage.
//
//   AGENT_CONTROL_ENDPOINT=https://<api>.execute-api.<region>.amazonaws.com AWS_REGION=<region> \
//     npx tsx examples/external-sdk-agent/src/main.ts inv-1001
import { randomUUID } from 'node:crypto';
import { BedrockRuntimeClient, ConverseCommand } from '@aws-sdk/client-bedrock-runtime';
import { AgentControlPlaneClient, PolicyDeniedError, type ModelCallOutcome, type ModelPermit } from '@acp/sdk-js';

/** Calls Bedrock with the permit's model, metadata and output limit; the demo model is synthetic (no call). */
async function callModel(bedrock: BedrockRuntimeClient, permit: ModelPermit, prompt: string): Promise<ModelCallOutcome<string>> {
  if (permit.model.synthetic) {
    return { result: 'synthetic demo response: no model was called', usage: { inputTokens: Math.ceil(prompt.length / 4), outputTokens: 10, latencyMs: 0 } };
  }
  const started = Date.now();
  const out = await bedrock.send(
    new ConverseCommand({
      modelId: permit.invokeModelId,
      requestMetadata: permit.requestMetadata,
      inferenceConfig: { maxTokens: permit.maxOutputTokens },
      messages: [{ role: 'user', content: [{ text: prompt }] }],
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
}

async function main() {
  const invoiceId = process.argv[2] ?? 'inv-1001';
  const ac = new AgentControlPlaneClient({ endpoint: process.env.AGENT_CONTROL_ENDPOINT!, region: process.env.AWS_REGION! });
  const taskId = `ext-${randomUUID()}`;
  const config = await ac.getConfig();
  console.log(`bound as ${config.agentId} (${config.stage}); release ${config.releaseId ?? 'none'}`);
  const run = await ac.startRun({ idempotencyKey: taskId });
  try {
    const fixture = await ac.invokeTool(run.id, 'fixture-invoices', { input: { resourceId: invoiceId }, idempotencyKey: `${taskId}:fixture` });
    const bedrock = new BedrockRuntimeClient({ region: process.env.AWS_REGION });
    const prompt = `Summarise exceptions for ${JSON.stringify(fixture.result)}`;
    const { permit, usage } = await ac.withModelPermit(
      run.id,
      { model: config.models[0]?.id ?? 'demo-model', maxInputTokens: 4_000, maxOutputTokens: 256, idempotencyKey: `${taskId}:model` },
      (p) => callModel(bedrock, p, prompt),
    );
    console.log(`model ${permit.model.ref} (${permit.model.synthetic ? 'synthetic' : permit.invokeModelId}); tokens in/out ${usage.inputTokens}/${usage.outputTokens}`);
    await ac.completeRun(run.id, { technicalStatus: 'succeeded' });
  } catch (e) {
    if (e instanceof PolicyDeniedError) console.error(`denied by ACP: ${e.code}`);
    await ac.completeRun(run.id, { technicalStatus: 'failed' });
    throw e;
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? `${e.name}: ${e.message}` : e);
  process.exit(1);
});
