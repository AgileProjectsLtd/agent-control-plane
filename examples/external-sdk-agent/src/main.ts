// SPDX-License-Identifier: Apache-2.0
// Minimal external agent using the ACP SDK from any AWS compute (EC2, ECS task, CodeBuild,
// a developer workstation with an assumed role). Credentials come from the default AWS
// provider chain; the calling role must be bound to the agent stage in ACP.
//
//   AGENT_CONTROL_ENDPOINT=https://<api>.execute-api.<region>.amazonaws.com AWS_REGION=<region> \
//     npx tsx examples/external-sdk-agent/src/main.ts inv-1001
import { randomUUID } from 'node:crypto';
import { AgentControlPlaneClient, PolicyDeniedError } from '@acp/sdk-js';

async function main() {
  const invoiceId = process.argv[2] ?? 'inv-1001';
  const ac = new AgentControlPlaneClient({ endpoint: process.env.AGENT_CONTROL_ENDPOINT!, region: process.env.AWS_REGION! });
  const taskId = `ext-${randomUUID()}`;
  const config = await ac.getConfig();
  console.log(`bound as ${config.agentId} (${config.stage}); release ${config.releaseId ?? 'none'}`);
  const run = await ac.startRun({ idempotencyKey: taskId });
  try {
    const fixture = await ac.invokeTool(run.id, 'fixture-invoices', { input: { resourceId: invoiceId }, idempotencyKey: `${taskId}:fixture` });
    const out = await ac.invokeModel(run.id, {
      model: config.models[0]?.id ?? 'demo-model',
      messages: [{ role: 'user', content: [{ text: `Summarise exceptions for ${JSON.stringify(fixture.result)}` }] }],
      maxOutputTokens: 256,
      idempotencyKey: `${taskId}:model`,
    });
    console.log(`model ${out.model.ref} (${out.model.synthetic ? 'synthetic' : out.model.effectiveModelId}); tokens in/out ${out.usage.inputTokens}/${out.usage.outputTokens}`);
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
