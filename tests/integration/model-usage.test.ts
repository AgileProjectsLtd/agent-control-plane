// Model access without ACP calling a model: invocation-log reconciliation, the circuit breaker's IAM effect and
// the IAM model allowlist compiled from configuration. Executed locally against simulated adapters; Bedrock's
// real log delivery and IAM enforcement are not verified here.
import { describe, expect, it } from 'vitest';
import { gzipSync } from 'node:zlib';
import { createHarness } from '../../scripts/local/harness';
import { governedReleaseScenario } from '../../scripts/local/scenario';
import { modelUsageService, permissionService, registryService } from '@acp/core';
import { activateDoc, activeMarkdown } from './helpers';

const roleName = (arn: string) => arn.split('/').pop()!;
const record = (over: Record<string, unknown>) => ({
  schemaType: 'ModelInvocationLog',
  schemaVersion: '1.0',
  timestamp: '2026-12-01T10:00:00Z',
  accountId: '111111111111',
  region: 'us-east-1',
  operation: 'Converse',
  modelId: 'acp-synthetic-v1',
  input: { inputTokenCount: 100, inputBodyJson: { messages: [{ role: 'user', content: [{ text: 'SECRET PROMPT' }] }] } },
  output: { outputTokenCount: 50, outputBodyJson: { output: 'SECRET OUTPUT' } },
  ...over,
});

async function setup() {
  const h = await createHarness();
  const s = await governedReleaseScenario(h);
  const agent = h.role(s.prodRoleArn, s.prodRoleId);
  const run = (await agent.post('/agent/v1/runs', { idempotencyKey: 'r' })).body.data.runId as string;
  const permit = async (key: string) => (await agent.post(`/agent/v1/runs/${run}/model-permits`, { model: 'demo-model', maxInputTokens: 500, maxOutputTokens: 128, idempotencyKey: key })).body.data;
  const identity = { arn: `arn:aws:sts::111111111111:assumed-role/${roleName(s.prodRoleArn)}/session` };
  return { h, s, agent, run, permit, identity };
}

describe('Bedrock invocation-log reconciliation', () => {
  it('parses gzipped JSON lines and drops prompt and output bodies immediately', () => {
    const body = gzipSync(Buffer.from([JSON.stringify(record({ requestId: 'r1' })), 'not json', JSON.stringify({ schemaType: 'Other' })].join('\n')));
    const parsed = modelUsageService.parseInvocationLogObject(body);
    expect(parsed).toHaveLength(1);
    expect(parsed[0]).toMatchObject({ requestId: 'r1', input: { inputTokenCount: 100 }, output: { outputTokenCount: 50 } });
    expect(JSON.stringify(parsed)).not.toMatch(/SECRET/);
  });

  it('settles an unreported permit from the log, and ignores duplicates and roles that are not ACP agents', async () => {
    const { h, run, permit, identity, agent } = await setup();
    const p = await permit('p1');
    const rec = record({ requestId: 'req-1', identity, requestMetadata: { acpPermitId: p.permitId, acpRunId: run } });
    const other = record({ requestId: 'req-2', identity: { arn: 'arn:aws:sts::111111111111:assumed-role/someone-else/s' } });
    const r1 = await modelUsageService.reconcileInvocationRecords(h.ctx, modelUsageService.parseInvocationLogObject(Buffer.from(`${JSON.stringify(rec)}\n${JSON.stringify(other)}`)));
    expect(r1).toMatchObject({ records: 2, matched: 1, settledFromLog: 1, ignored: 1, unpermitted: 0, breakersTripped: 0 });
    const action = (await agent.get(`/agent/v1/runs/${run}/actions/${p.permitId}`)).body.data;
    expect(action).toMatchObject({ status: 'succeeded', usage: { inputTokens: 100, outputTokens: 50, tokensSource: 'invocation_log' } });
    // The agent's later report finds the permit already settled.
    expect((await agent.post(`/agent/v1/runs/${run}/model-permits/${p.permitId}/usage`, { status: 'succeeded', inputTokens: 100, outputTokens: 50 })).body.data.status).toBe('already_settled');
    const again = await modelUsageService.reconcileInvocationRecords(h.ctx, [rec as never]);
    expect(again.duplicates).toBe(1);
  });

  it('a call without a permit trips the breaker: permits refused and an IAM deny applied to the ACP-owned role', async () => {
    const { h, s, agent, run, identity } = await setup();
    const r = await modelUsageService.reconcileInvocationRecords(h.ctx, [record({ requestId: 'req-x', identity }) as never]);
    expect(r).toMatchObject({ unpermitted: 1, breakersTripped: 1 });
    const breaker = (await h.as('cto').get(`/api/v1/agents/${s.agentId}/model-breaker`)).body.data.production;
    expect(breaker).toMatchObject({ tripped: true, reason: 'unpermitted_model_call', iamApplied: true });
    const policy = h.ctx.iam.roles.get(roleName(s.prodRoleArn))!.inlinePolicies['acp-workload'] as { Statement: Array<{ Sid: string; Effect: string }> };
    expect(policy.Statement.find((st) => st.Sid === 'ModelCircuitBreaker')?.Effect).toBe('Deny');
    expect((await agent.post(`/agent/v1/runs/${run}/model-permits`, { model: 'demo-model', maxInputTokens: 10, maxOutputTokens: 10, idempotencyKey: 'after' })).body.error.code).toBe('model_access_suspended');
    const audit = (await h.as('admin').get('/api/v1/audit?action=model.breaker.trip')).body.data;
    expect(audit.length).toBeGreaterThan(0);
    // Reset removes the deny again.
    expect((await h.as('cto').post(`/api/v1/agents/${s.agentId}/model-breaker/reset`, { stage: 'production', reason: 'contained and explained' })).status).toBe(200);
    const after = h.ctx.iam.roles.get(roleName(s.prodRoleArn))!.inlinePolicies['acp-workload'] as { Statement: Array<{ Sid: string }> };
    expect(after.Statement.some((st) => st.Sid === 'ModelCircuitBreaker')).toBe(false);
  });

  it('usage above what the agent reported is a violation; a second call under one permit counts as unpermitted', async () => {
    const { h, run, permit, identity, agent, s } = await setup();
    const p = await permit('u1');
    await agent.post(`/agent/v1/runs/${run}/model-permits/${p.permitId}/usage`, { status: 'succeeded', inputTokens: 10, outputTokens: 5 });
    const md = { acpPermitId: p.permitId, acpRunId: run };
    const r = await modelUsageService.reconcileInvocationRecords(h.ctx, [record({ requestId: 'a', identity, requestMetadata: md }), record({ requestId: 'b', identity, requestMetadata: md })] as never);
    expect(r).toMatchObject({ matched: 1, underreported: 1, unpermitted: 1 });
    expect((await h.as('cto').get(`/api/v1/agents/${s.agentId}/model-breaker`)).body.data.production).toMatchObject({ tripped: true, reason: 'usage_underreported' });
  });

  it('records whether invocation logging is configured; simulated status never makes coverage managed', async () => {
    const { h, s } = await setup();
    const st = await modelUsageService.recordBedrockLoggingStatus(h.ctx);
    expect(st).toMatchObject({ verified: true, simulated: true });
    const agent = await registryService.requireAgent(h.ctx, s.agentId);
    const cov = await registryService.computeCoverage(h.ctx, agent);
    expect(cov.model.level).not.toBe('managed');
    expect(cov.limitations.join(' ')).toMatch(/invocation logging not verified/);
  });
});

describe('model matching helpers', () => {
  it('matches a logged foundation-model ARN, model ID or profile to the catalogue entry', async () => {
    const { catalogueModelFor } = await import('../../packages/core/src/services/model-usage');
    const { isGlobalProfile } = await import('../../packages/core/src/services/model-access');
    const config = { models: { models: [{ id: 'm', modelId: 'amazon.nova-micro-v1:0', inferenceProfileArn: 'arn:aws:bedrock:ap-southeast-1:111111111111:inference-profile/apac.amazon.nova-micro-v1:0' }] } } as never;
    for (const id of ['amazon.nova-micro-v1:0', 'arn:aws:bedrock:ap-northeast-1::foundation-model/amazon.nova-micro-v1:0', 'apac.amazon.nova-micro-v1:0', 'arn:aws:bedrock:ap-southeast-1:111111111111:inference-profile/apac.amazon.nova-micro-v1:0']) {
      expect(catalogueModelFor(config, id)?.id).toBe('m');
    }
    expect(catalogueModelFor(config, 'arn:aws:bedrock:us-east-1::foundation-model/other-model')).toBeUndefined();
    expect(isGlobalProfile('arn:aws:bedrock:us-east-1:111111111111:inference-profile/global.anthropic.claude-haiku-5-5')).toBe(true);
    expect(isGlobalProfile('global.x')).toBe(true);
    expect(isGlobalProfile('arn:aws:bedrock:us-east-1:111111111111:inference-profile/us.x')).toBe(false);
    expect(isGlobalProfile(null)).toBe(false);
  });
});

describe('IAM model allowlist from configuration', () => {
  it('grants only approved, policy-allowed Bedrock models in live mode, and none in demo mode', async () => {
    const { h, s } = await setup();
    // Demo mode with the synthetic model: no Bedrock grant at all.
    const demo = await permissionService.compileDesired(h.ctx, s.agentId, 'production');
    // (Deny statements name the action; the test is that nothing allows it.)
    expect(JSON.stringify(demo.inlinePolicy.Statement.filter((st) => st.Effect === 'Allow'))).not.toMatch(/bedrock:/);
    // Live mode with a priced, preflighted Bedrock model granted in the card.
    const models = (await activeMarkdown(h, 'models'))
      .replace('modelId: REPLACE_WITH_VERIFIED_REGION_MODEL_ID', 'modelId: vendor.model-a-v1:0')
      .replace(/(id: primary-model[\s\S]*?)enabled: false/, '$1enabled: true')
      .replace(/(id: primary-model[\s\S]*?)inputMicroUsdPerMillionTokens: null/, '$1inputMicroUsdPerMillionTokens: 3000000')
      .replace(/(id: primary-model[\s\S]*?)outputMicroUsdPerMillionTokens: null/, '$1outputMicroUsdPerMillionTokens: 15000000');
    await activateDoc(h, 'models', models);
    await activateDoc(h, 'deployment', (await activeMarkdown(h, 'deployment')).replace('inferenceMode: demo', 'inferenceMode: live'));
    await activateDoc(h, 'budgets', (await activeMarkdown(h, 'budgets')).replace('confirmedByAdministrator: false', 'confirmedByAdministrator: true'));
    await h.ctx.store.put('registry', { pk: 'MODEL#primary-model', sk: 'PREFLIGHT', ok: true, modelId: 'vendor.model-a-v1:0', inferenceProfileArn: null });
    const card = (await h.as('cto').get(`/api/v1/agents/${s.agentId}`)).body.data;
    const agent = await registryService.requireAgent(h.ctx, s.agentId);
    const { approvedModelGrants } = await import('../../packages/core/src/services/model-access');
    const { loadActiveConfig } = await import('../../packages/core/src/services/config');
    const grants = await approvedModelGrants(h.ctx, await loadActiveConfig(h.ctx), agent, ['primary-model', 'demo-model'], 'production');
    expect(grants).toEqual([{ ref: 'primary-model', foundationModelArns: ['arn:aws:bedrock:us-east-1::foundation-model/vendor.model-a-v1:0'], inferenceProfileArn: null }]);
    expect(card.agentId).toBe(s.agentId);
    // A policy denying the model removes it from IAM.
    await activateDoc(h, 'policy.no-primary', `---\nkind: PolicySet\nschemaVersion: 1\nid: no-primary\nscope:\n  level: stage\n  stage: production\nrules:\n  - id: ban\n    action: model.invoke\n    match: {modelRef: primary-model}\n    effect: deny\n---\n# Ban\n`);
    expect(await approvedModelGrants(h.ctx, await loadActiveConfig(h.ctx), agent, ['primary-model'], 'production')).toEqual([]);
  });
});
