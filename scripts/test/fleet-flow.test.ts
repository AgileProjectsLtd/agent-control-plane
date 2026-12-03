// The fleet driver's configuration and release flow (up steps e, h, j, l) against the local simulated harness,
// then simulated agent calls under permits and Bedrock invocation-log records driving the report checks end to end.
// Runs in LIVE inference mode with the fleet model: the harness's simulated model inspector is replaced by a test
// double that passes preflight (local mode cannot verify Bedrock). Nothing here touches AWS.
import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { createHarness, type Harness } from '../local/harness';
import { modelUsageService } from '@acp/core';
import { runOps } from '../../services/control-api/src/ops';
import { activateAgent, applyConfiguration, deployApiFrom, preflightModel, releaseAgent, type ConfigOps, type Humans } from '../fleet/release';
import { collectObservation } from '../fleet/collect';
import { buildReport } from '../fleet/report';
import type { AgentLogs } from '../fleet/runtime';
import { deployerRoleName, deployerPath } from '../fleet/iam';
import { MODEL } from './fleet-fixtures';

const ZIP = Buffer.from('fleet test artifact');
const DIGEST = createHash('sha256').update(ZIP).digest('hex');
const CODE_SHA = createHash('sha256').update(ZIP).digest('base64');
const AGENTS = ['fleet-01', 'fleet-02', 'fleet-03'];

function harnessOps(h: Harness): ConfigOps {
  return {
    exportConfig: async () => ((await runOps(h.ctx as never, { action: 'export-config' }, () => [])) as { documents: Array<{ docId: string; markdown: string }> }).documents,
    importConfig: async (documents, activate) => (await runOps(h.ctx as never, { action: 'import-config', documents, activate, actor: 'fleet-driver' }, () => [])) as never,
  };
}

async function setUp() {
  const h = await createHarness();
  (h.ctx as { modelInspector?: unknown }).modelInspector = { preflight: async (modelId: string) => ({ ok: true, modelId, checks: [{ name: 'test-double', ok: true, detail: 'local test: Bedrock not consulted' }] }) };
  const humans: Humans = { owner: h.as('owner'), reviewer: h.as('cto'), admin: h.as('admin') };
  const docs = await applyConfiguration(harnessOps(h), MODEL);
  expect(((await humans.reviewer.get('/api/v1/models')).body as any).data.models.find((m: { id: string }) => m.id === 'fleet-model')).toMatchObject({ enabled: true });
  await preflightModel(humans.reviewer);
  const agents: Array<{ agentId: string; prodRoleArn: string; prodRoleId: string }> = [];
  for (const [i, agentId] of AGENTS.entries()) {
    const dep = (stage: 'sandbox' | 'production') => {
      const name = deployerRoleName('fleet', agentId, stage);
      const arn = h.ctx.iam.createCustomerRole(name, deployerPath('fleet'));
      return { arn, api: deployApiFrom(h.role(arn, h.ctx.iam.roles.get(name)!.roleId)) };
    };
    const sbx = dep('sandbox');
    const prod = dep('production');
    const input = { agentId, businessUnitId: i % 2 ? 'operations' : 'finance', ownerUserId: 'owner', artifactDigest: DIGEST, sourceCommit: 'abc1234', sbxDeployerArn: sbx.arn, prodDeployerArn: prod.arn };
    const r = await releaseAgent(humans, { sbx: sbx.api, prod: prod.api }, input);
    // Re-running a released agent is a no-op (resumable "up").
    expect(await releaseAgent(humans, { sbx: sbx.api, prod: prod.api }, input)).toEqual(r);
    const functionArn = `arn:aws:lambda:us-east-1:111111111111:function:${agentId}-prod`;
    h.ctx.deployments.register({ functionArn, version: '1', codeSha256: CODE_SHA, roleArn: r.prodRoleArn });
    await activateAgent(humans, prod.api, agentId, { functionArn, functionVersion: '1', codeSha256: CODE_SHA });
    await activateAgent(humans, prod.api, agentId, { functionArn, functionVersion: '1', codeSha256: CODE_SHA });
    agents.push({ agentId, prodRoleArn: r.prodRoleArn, prodRoleId: h.ctx.iam.roles.get(r.prodRoleArn.split('/').pop()!)!.roleId });
  }
  return { h, humans, docs, agents };
}

/** One simulated agent invocation: run → permit → (Bedrock call) → usage → complete; returns its log lines and log record. */
async function agentRun(h: Harness, a: { agentId: string; prodRoleArn: string; prodRoleId: string }, key: string, logs: AgentLogs, records: unknown[], tokens = { in: 23, out: 61 }) {
  const api = h.role(a.prodRoleArn, a.prodRoleId);
  const runId = (await api.post('/agent/v1/runs', { idempotencyKey: key })).body.data.runId as string;
  const permit = await api.post(`/agent/v1/runs/${runId}/model-permits`, { model: 'fleet-model', maxInputTokens: 1000, maxOutputTokens: 200, idempotencyKey: `${key}:1` });
  expect(permit.status).toBe(201);
  expect(permit.body.data).toMatchObject({ invokeModelId: 'amazon.nova-micro-v1:0', model: { synthetic: false } });
  const permitId = permit.body.data.permitId as string;
  const requestId = `req-${key}`;
  expect((await api.post(`/agent/v1/runs/${runId}/model-permits/${permitId}/usage`, { status: 'succeeded', inputTokens: tokens.in, outputTokens: tokens.out, latencyMs: 300, providerRequestId: requestId })).status).toBe(200);
  expect((await api.post(`/agent/v1/runs/${runId}/complete`, { technicalStatus: 'succeeded', functionalStatus: 'passed' })).status).toBe(200);
  const at = new Date().toISOString();
  logs.calls.push({ agentId: a.agentId, runId, permitId, providerRequestId: requestId, status: 'succeeded', inputTokens: tokens.in, outputTokens: tokens.out, at });
  logs.runs.push({ agentId: a.agentId, runId, status: 'completed', calls: 1, at });
  records.push(logRecord(a.prodRoleArn, requestId, { acpPermitId: permitId, acpRunId: runId }, tokens));
}

const logRecord = (roleArn: string, requestId: string, requestMetadata: Record<string, string> | undefined, tokens: { in: number; out: number }) => ({
  schemaType: 'ModelInvocationLog',
  timestamp: new Date().toISOString(),
  accountId: '111111111111',
  region: 'ap-southeast-1',
  requestId,
  operation: 'Converse',
  modelId: 'amazon.nova-micro-v1:0',
  identity: { arn: `arn:aws:sts::111111111111:assumed-role/${roleArn.split('/').pop()}/${requestId}` },
  requestMetadata,
  input: { inputTokenCount: tokens.in },
  output: { outputTokenCount: tokens.out },
});

async function report(h: Harness, humans: Humans, agents: Array<{ agentId: string }>, logs: Map<string, AgentLogs>, startedAt: string) {
  const now = new Date();
  const rec = await h.ctx.store.get('registry', 'INSTALLATION', 'BEDROCK_LOGS');
  const obs = await collectObservation(humans.reviewer, {
    installation: 'fleet',
    startedAt,
    notAfter: new Date(now.getTime() + 10 * 60_000).toISOString(),
    now,
    agents: agents.map((a) => ({ agentId: a.agentId, maxRuns: 12 })),
    logs: async (id) => logs.get(id)!,
    reconciliation: rec ? { lastRecordAt: rec.lastRecordAt as string, lastSummary: rec.lastSummary as Record<string, number> } : undefined,
    budget: { perAgentProductionMicroUsd: 5_000_000, organisationMicroUsd: 50_000_000 },
  });
  return { obs, r: buildReport(obs) };
}

describe('fleet flow on the simulated harness', () => {
  it('configures live inference, releases and activates 3 agents, and a clean run reports PASS after log reconciliation', async () => {
    const startedAt = new Date(Date.now() - 60_000).toISOString();
    const { h, humans, docs, agents } = await setUp();
    expect(docs.map((d) => d.docId)).toContain('evaluation.fleet-basic');
    for (const a of agents) expect(((await humans.reviewer.get(`/api/v1/agents/${a.agentId}`)).body as any).data).toMatchObject({ state: 'production_active', businessUnitId: a.agentId === 'fleet-02' ? 'operations' : 'finance' });
    // Live mode with a preflighted model: each workload role may invoke exactly the fleet model (IAM allowlist).
    const policy = JSON.stringify(h.ctx.iam.roles.get(agents[0]!.prodRoleArn.split('/').pop()!)!.inlinePolicies['acp-workload']);
    expect(policy).toContain('arn:aws:bedrock:ap-southeast-1::foundation-model/amazon.nova-micro-v1:0');
    const logs = new Map(agents.map((a) => [a.agentId, { calls: [], runs: [], skipped: 0 } as AgentLogs]));
    const records: unknown[] = [];
    for (const [i, a] of agents.entries()) for (let k = 0; k <= i; k++) await agentRun(h, a, `${a.agentId}-${k}`, logs.get(a.agentId)!, records);

    // Before the Bedrock logs arrive: correct, but not yet reconciled (warning only).
    const before = await report(h, humans, agents, logs, startedAt);
    expect(before.r.overall).toBe('PASS');
    expect(before.r.checks.find((c) => c.id === 'log-reconciliation')!.severity).toBe('warn');

    const summary = await modelUsageService.reconcileInvocationRecords(h.ctx, records as never);
    expect(summary).toMatchObject({ records: 6, matched: 6, unpermitted: 0, underreported: 0, breakersTripped: 0 });
    const { r, obs } = await report(h, humans, agents, logs, startedAt);
    expect(obs.agents.map((a) => a.permits.length)).toEqual([1, 2, 3]);
    expect(obs.agents[0]!.permits[0]).toMatchObject({ status: 'succeeded', loggedRequestId: 'req-fleet-01-0', usage: { inputTokens: 23, outputTokens: 61, tokensSource: 'agent_reported' } });
    expect(r.overall).toBe('PASS');
    expect(r.logCoverage).toBe(1);
    expect(r.totals.costMicroUsd).toBe(obs.agents.flatMap((a) => a.permits).reduce((n, p) => n + p.usage!.costMicroUsd, 0));
    expect(r.totals.costMicroUsd).toBeGreaterThan(0);
  });

  it('a Bedrock call without a permit and under-reported usage fail the report (breaker tripped)', async () => {
    const startedAt = new Date(Date.now() - 60_000).toISOString();
    const { h, humans, agents } = await setUp();
    const logs = new Map(agents.map((a) => [a.agentId, { calls: [], runs: [], skipped: 0 } as AgentLogs]));
    const records: Array<ReturnType<typeof logRecord>> = [];
    for (const a of agents) await agentRun(h, a, `${a.agentId}-0`, logs.get(a.agentId)!, records);
    records[1]!.output.outputTokenCount = 150; // fleet-02 reported fewer output tokens than Bedrock logged
    records.push(logRecord(agents[2]!.prodRoleArn, 'req-rogue', undefined, { in: 10, out: 10 }));
    const summary = await modelUsageService.reconcileInvocationRecords(h.ctx, records as never);
    expect(summary).toMatchObject({ unpermitted: 1, underreported: 1 });
    const { r } = await report(h, humans, agents, logs, startedAt);
    expect(r.overall).toBe('FAIL');
    expect(r.checks.filter((c) => c.severity === 'fail').map((c) => c.id)).toEqual(['bedrock-log-tokens', 'no-unpermitted-calls', 'no-breaker-trip']);
    expect(r.rows.find((x) => x.agentId === 'fleet-03')!.breaker).toMatch(/TRIPPED/);
  });
});
