// SPDX-License-Identifier: Apache-2.0
// LOCAL measurement of in-process decision overhead (policy + gateway + model-permit bookkeeping) using the
// in-memory store. This is NOT the AWS load test required by acceptance A27: it excludes
// network, Lambda cold starts and DynamoDB latency. Results are printed as JSON.
import { performance } from 'node:perf_hooks';
import { join } from 'node:path';
import { loadConfigDirectory } from '@acp/config';
import { evaluate, selectLayers } from '../../packages/policy/src/index';
import type { PolicySetDocument } from '@acp/contracts';
import { createHarness, DEFAULTS_DIR } from './harness';
import { governedReleaseScenario } from './scenario';

const pct = (xs: number[], p: number) => {
  const s = [...xs].sort((a, b) => a - b);
  return Math.round(s[Math.min(s.length - 1, Math.ceil(s.length * p) - 1)]! * 1000) / 1000;
};

async function main() {
  const loaded = loadConfigDirectory(DEFAULTS_DIR);
  const baseline = loaded.documents.get('policy.enterprise-baseline')!.data as unknown as PolicySetDocument;
  const layers = selectLayers([baseline], { stage: 'production' });
  const policyTimes: number[] = [];
  for (let i = 0; i < 20000; i++) {
    const t = performance.now();
    evaluate(layers, 'tool.invoke', { registered: true, stage: 'production', toolApproved: true, realSideEffect: false, capability: i % 2 ? 'read_only' : 'external_email' });
    policyTimes.push(performance.now() - t);
  }
  const h = await createHarness();
  const s = await governedReleaseScenario(h);
  const agent = h.role(s.prodRoleArn, s.prodRoleId);
  const modelTimes: number[] = [];
  const toolTimes: number[] = [];
  const RUNS = 100;
  for (let r = 0; r < RUNS; r++) {
    const run = (await agent.post('/agent/v1/runs', { idempotencyKey: `perf-${r}` })).body.data.runId;
    for (let i = 0; i < 5; i++) {
      let t = performance.now();
      // Model permit + usage report (ACP never calls the model; token counts are synthetic).
      const m = await agent.post(`/agent/v1/runs/${run}/model-permits`, { model: 'demo-model', maxInputTokens: 200, maxOutputTokens: 64, idempotencyKey: `m-${r}-${i}` });
      if (m.status !== 201) throw new Error(m.text);
      const u = await agent.post(`/agent/v1/runs/${run}/model-permits/${m.body.data.permitId}/usage`, { status: 'succeeded', inputTokens: 20 + i, outputTokens: 32, latencyMs: 0 });
      modelTimes.push(performance.now() - t);
      if (u.status !== 200) throw new Error(u.text);
      t = performance.now();
      await agent.post(`/agent/v1/runs/${run}/tools/fixture-invoices`, { input: { resourceId: 'inv-1001' }, idempotencyKey: `t-${r}-${i}` });
      toolTimes.push(performance.now() - t);
    }
    await agent.post(`/agent/v1/runs/${run}/complete`, { technicalStatus: 'succeeded' });
  }
  console.log(
    JSON.stringify(
      {
        environment: `local in-process, in-memory store, Node ${process.version}; NOT an AWS measurement`,
        policyEvaluationMs: { samples: policyTimes.length, p50: pct(policyTimes, 0.5), p95: pct(policyTimes, 0.95), p99: pct(policyTimes, 0.99) },
        gatewayModelPermitAndUsageMs: { samples: modelTimes.length, p50: pct(modelTimes, 0.5), p95: pct(modelTimes, 0.95), provider: 'synthetic-demo', note: 'permit request + usage report; ACP never calls the model' },
        gatewayToolRequestMs: { samples: toolTimes.length, p50: pct(toolTimes, 0.5), p95: pct(toolTimes, 0.95), adapter: 'fixture-read' },
        storeOperations: h.ctx.store.operationCount,
      },
      null,
      2,
    ),
  );
}
void main();
void join;
