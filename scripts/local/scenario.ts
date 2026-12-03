// SPDX-License-Identifier: Apache-2.0
// End-to-end governance scenario driven through the HTTP API, used by integration tests
// and the labelled local demo. "External" workloads here are simulated callers: in a real
// installation they are independently deployed Lambda functions using the SDK.
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { DEFAULTS_DIR, type Harness } from './harness';

export const SANDBOX_DEPLOYER = 'arn:aws:iam::111111111111:role/ci/invoice-review-sandbox-deployer';
export const PROD_DEPLOYER = 'arn:aws:iam::111111111111:role/ci/invoice-review-prod-deployer';
export const FUNCTION_ARN = 'arn:aws:lambda:us-east-1:111111111111:function:invoice-review-prod';

export function agentCardMarkdown(overrides: Record<string, string> = {}): string {
  let md = readFileSync(join(DEFAULTS_DIR, 'agent-card-template.md'), 'utf8');
  md = md.replace('REPLACE_WITH_BUSINESS_OWNER_USER_ID', overrides.businessOwner ?? 'owner').replace('REPLACE_WITH_TECHNICAL_OWNER_USER_ID', overrides.technicalOwner ?? 'techowner');
  if (overrides.id) md = md.replace('id: invoice-review', `id: ${overrides.id}`).replace('agentId: invoice-review', `agentId: ${overrides.id}`);
  if (overrides.businessUnitId) md = md.replace('businessUnitId: finance', `businessUnitId: ${overrides.businessUnitId}`);
  return md;
}

export const ARTIFACT = Buffer.from('synthetic deployment package for invoice-review v1');
export const ARTIFACT_DIGEST = createHash('sha256').update(ARTIFACT).digest('hex');
export const ARTIFACT_B64 = createHash('sha256').update(ARTIFACT).digest('base64');

export function expectStatus<T>(r: { status: number; body: T; text: string }, status: number | number[], label: string): T {
  const ok = Array.isArray(status) ? status.includes(r.status) : r.status === status;
  if (!ok) throw new Error(`${label}: expected ${String(status)} got ${r.status}: ${r.text.slice(0, 600)}`);
  return r.body;
}

export interface ScenarioResult {
  agentId: string;
  sandboxRoleArn: string;
  sandboxRoleId: string;
  prodRoleArn: string;
  prodRoleId: string;
  releaseId: string;
}

/** Registers an agent, provisions roles (simulated controller), runs a sandbox evaluation and activates a production release. */
export async function governedReleaseScenario(h: Harness, opts: { agentId?: string; businessUnitId?: string } = {}): Promise<ScenarioResult> {
  const agentId = opts.agentId ?? 'invoice-review';
  const owner = h.as('owner');
  const admin = h.as('admin');
  const cto = h.as('cto');
  const card = agentCardMarkdown({ id: agentId, businessUnitId: opts.businessUnitId ?? 'finance' });
  if (agentId !== 'invoice-review') {
    // Additional agents reuse the invoice-review permissions document only when ids match; drop the ref otherwise.
  }
  expectStatus(await owner.post('/api/v1/agents', { markdown: agentId === 'invoice-review' ? card : card.replace('permissionsRef: invoice-review-permissions\n', '') }), 201, 'register agent');
  const sbx = expectStatus(await admin.post(`/api/v1/agents/${agentId}/permissions/apply`, { stage: 'sandbox', mode: 'create' }), 202, 'apply sandbox IAM') as any;
  const prod = expectStatus(await admin.post(`/api/v1/agents/${agentId}/permissions/apply`, { stage: 'production', mode: 'create' }), 202, 'apply production IAM') as any;
  const sbxDeployer = h.ctx.iam.createCustomerRole(`${agentId}-sandbox-deployer`.slice(0, 64), '/ci/');
  const prodDeployer = h.ctx.iam.createCustomerRole(`${agentId}-prod-deployer`.slice(0, 64), '/ci/');
  expectStatus(await admin.post(`/api/v1/agents/${agentId}/bindings`, { kind: 'deployer', stage: 'sandbox', roleArn: sbxDeployer }), 201, 'bind sandbox deployer');
  expectStatus(await admin.post(`/api/v1/agents/${agentId}/bindings`, { kind: 'deployer', stage: 'production', roleArn: prodDeployer }), 201, 'bind production deployer');
  const v = expectStatus(await owner.post(`/api/v1/agents/${agentId}/versions`, { version: '1.0.0', artifactDigest: ARTIFACT_DIGEST, sourceCommit: 'abc1234' }), 201, 'create version') as any;
  expectStatus(await owner.post(`/api/v1/agents/${agentId}/versions/1.0.0/test`), 200, 'request test');
  const evalBody = {
    evaluationRunId: 'eval-1',
    templateId: 'invoice-review-basic',
    templateVersion: 1,
    syntheticProvider: true,
    results: [
      { caseId: 'schema-valid-summary', status: 'pass' },
      { caseId: 'record-write-denied', status: 'pass' },
      { caseId: 'email-requires-approval', status: 'pass' },
      { caseId: 'cost-ceiling', status: 'pass' },
    ],
  };
  const sbxDeployerApi = h.role(sbxDeployer, h.ctx.iam.roles.get(`${agentId}-sandbox-deployer`.slice(0, 64))!.roleId);
  expectStatus(await sbxDeployerApi.post(`/deploy/v1/agents/${agentId}/releases/1.0.0/evaluations`, evalBody), 201, 'submit evaluation');
  expectStatus(await owner.post(`/api/v1/agents/${agentId}/versions/1.0.0/submit`), 200, 'submit');
  expectStatus(await cto.post(`/api/v1/agents/${agentId}/versions/1.0.0/approve`, { decision: 'approve', comment: 'meets acceptance' }), 200, 'approve');
  const prodDeployerApi = h.role(prodDeployer, h.ctx.iam.roles.get(`${agentId}-prod-deployer`.slice(0, 64))!.roleId);
  expectStatus(await prodDeployerApi.get(`/deploy/v1/agents/${agentId}/releases/1.0.0/manifest`), 200, 'fetch manifest');
  const fnArn = FUNCTION_ARN.replace('invoice-review-prod', `${agentId}-prod`.slice(0, 64));
  h.ctx.deployments.register({ functionArn: fnArn, version: '1', codeSha256: ARTIFACT_B64, roleArn: prod.data.binding.roleArn });
  const ev = expectStatus(await prodDeployerApi.post(`/deploy/v1/agents/${agentId}/releases/1.0.0/evidence`, { functionArn: fnArn, functionVersion: '1', codeSha256: ARTIFACT_B64 }), 200, 'deployment evidence') as any;
  if (!ev.data.verified) throw new Error(`deployment not verified: ${JSON.stringify(ev.data.verificationErrors)}`);
  expectStatus(await cto.post(`/api/v1/agents/${agentId}/versions/1.0.0/activate`), 200, 'activate');
  return {
    agentId,
    sandboxRoleArn: sbx.data.binding.roleArn,
    sandboxRoleId: sbx.data.binding.roleId,
    prodRoleArn: prod.data.binding.roleArn,
    prodRoleId: prod.data.binding.roleId,
    releaseId: v.data.releaseId,
  };
}

/** Simulated external workload: start a run, read a fixture, make a permitted (synthetic) model call, draft and request email approval. */
export async function externalAgentRun(h: Harness, roleArn: string, roleId: string, key: string): Promise<{ runId: string; approvalActionId?: string; approvalId?: string }> {
  const agent = h.role(roleArn, roleId);
  const run = expectStatus(await agent.post('/agent/v1/runs', { idempotencyKey: `${key}:run` }), [200, 201], 'start run') as any;
  const runId = run.data.runId as string;
  expectStatus(await agent.post(`/agent/v1/runs/${runId}/tools/fixture-invoices`, { input: { resourceId: 'inv-1001' }, idempotencyKey: `${key}:fixture` }), 200, 'fixture read');
  // ACP never calls the model: the agent gets a permit, calls the (synthetic) model itself and reports usage.
  const permit = expectStatus(await agent.post(`/agent/v1/runs/${runId}/model-permits`, { model: 'demo-model', maxInputTokens: 1_000, maxOutputTokens: 256, idempotencyKey: `${key}:model` }), [200, 201], 'model permit') as any;
  expectStatus(await agent.post(`/agent/v1/runs/${runId}/model-permits/${permit.data.permitId}/usage`, { status: 'succeeded', inputTokens: 42, outputTokens: 64, latencyMs: 5 }), 200, 'model usage report');
  expectStatus(await agent.post(`/agent/v1/runs/${runId}/tools/draft-email`, { input: { recipient: 'ap@example.org', subject: 'Invoice inv-1001 exceptions', body: 'Draft summary (synthetic).' }, idempotencyKey: `${key}:draft` }), 200, 'draft');
  const denied = await agent.post(`/agent/v1/runs/${runId}/tools/record-write`, { input: { recordId: 'inv-1001', fields: { paid: true } }, idempotencyKey: `${key}:write` });
  if (denied.status !== 403) throw new Error(`record write should be denied, got ${denied.status}`);
  const email = expectStatus(await agent.post(`/agent/v1/runs/${runId}/tools/simulated-email`, { input: { recipient: 'ap@example.org', subject: 'Invoice inv-1001 exceptions', body: 'Please review the attached exceptions (synthetic).' }, idempotencyKey: `${key}:email` }), 202, 'email approval') as any;
  return { runId, approvalActionId: email.data.actionId, approvalId: email.data.approvalId };
}
