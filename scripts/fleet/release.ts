// SPDX-License-Identifier: Apache-2.0
// The fleet's configuration and governed release flow, written against small interfaces so the same code runs
// against a real installation (Cognito tokens, SigV4 deployer clients, the ops Lambda) and the local simulated
// harness. Mirrors scripts/local/scenario.ts governedReleaseScenario, one step at a time and safe to re-run.
import { CliError } from '../lib/io';
import { agentCard, fleetDocuments, FLEET_CASE_ID, FLEET_EVALUATION_REF, FLEET_MODEL_REF, type ConfigDoc, type FleetLimits, type FleetModelEntry } from './documents';

export interface ApiResult<T = unknown> {
  status: number;
  body: T;
  text: string;
}
/** Same shape as the local harness `Api` (scripts/local/harness.ts). Bodies are `{data, meta}` or `{error}`. */
export interface Api {
  get(path: string): Promise<ApiResult>;
  post(path: string, body?: unknown): Promise<ApiResult>;
}

/** Deployer calls; `AgentControlPlaneDeployClient` from @acp/sdk-js satisfies this. */
export interface DeployApi {
  submitEvaluations(agentId: string, version: string, evidence: { evaluationRunId: string; templateId: string; templateVersion: number; syntheticProvider: boolean; results: Array<{ caseId: string; status: 'pass' | 'fail' | 'unknown'; note?: string }> }): Promise<unknown>;
  getReleaseManifest(agentId: string, version: string): Promise<{ artifactDigest: string; targetStage: string }>;
  submitDeploymentEvidence(agentId: string, version: string, evidence: { functionArn: string; functionVersion: string; codeSha256: string }): Promise<{ verified: boolean; verificationErrors: string[] }>;
}

export interface ConfigOps {
  exportConfig(): Promise<ConfigDoc[]>;
  importConfig(documents: Array<{ markdown: string }>, activate: boolean): Promise<{ activated: boolean; results?: unknown; issues?: unknown; manifestRevision?: number }>;
}

export interface Humans {
  owner: Api;
  reviewer: Api;
  admin: Api;
}

export const FLEET_VERSION = '1.0.0';

type Envelope = { data?: Record<string, unknown> & unknown; error?: { code?: string; message?: string } };

export function expectOk(r: ApiResult, status: number | number[], label: string): Record<string, unknown> {
  const ok = Array.isArray(status) ? status.includes(r.status) : r.status === status;
  if (!ok) throw new CliError(`${label}: expected ${String(status)}, got ${r.status}: ${r.text.slice(0, 600)}`);
  return ((r.body as Envelope)?.data ?? {}) as Record<string, unknown>;
}
const errorCode = (r: ApiResult) => (r.body as Envelope)?.error?.code ?? '';
const errorMessage = (r: ApiResult) => (r.body as Envelope)?.error?.message ?? r.text;

/** Step e: edits the active documents for the fleet, validates and activates them through the ops action. */
export async function applyConfiguration(ops: ConfigOps, model: FleetModelEntry, limits?: FleetLimits): Promise<ConfigDoc[]> {
  const docs = fleetDocuments(await ops.exportConfig(), model, limits);
  const r = await ops.importConfig(docs.map((d) => ({ markdown: d.markdown })), true);
  const results = (r.results as Array<{ status?: string }> | undefined) ?? [];
  const allUnchanged = results.length > 0 && results.every((x) => x.status === 'unchanged');
  if (!r.activated && !allUnchanged) throw new CliError(`configuration was not activated: ${JSON.stringify(r.issues ?? r.results).slice(0, 1500)}`);
  return docs;
}

/** Business units from the active organisation document (fleet agents alternate between the first two). */
export function businessUnits(active: ConfigDoc[]): string[] {
  const org = active.find((d) => d.docId === 'organisation')?.markdown ?? '';
  const ids = [...org.matchAll(/^\s+- id: ([a-z][a-z0-9-]*)$/gm)].map((m) => m[1]!);
  const preferred = ['finance', 'operations'].filter((u) => ids.includes(u));
  return preferred.length ? preferred : ids.slice(0, 2);
}

/** Step h: model preflight as the reviewer (CTO). */
export async function preflightModel(reviewer: Api): Promise<Record<string, unknown>> {
  const data = expectOk(await reviewer.post(`/api/v1/models/${FLEET_MODEL_REF}/preflight`), 200, 'model preflight');
  if (data.ok !== true) throw new CliError(`model preflight failed: ${JSON.stringify(data.checks ?? data).slice(0, 1500)}`);
  return data;
}

export interface AgentReleaseInput {
  agentId: string;
  businessUnitId: string;
  ownerUserId: string;
  artifactDigest: string;
  sourceCommit: string;
  sbxDeployerArn: string;
  prodDeployerArn: string;
}

async function versionState(owner: Api, agentId: string): Promise<string | undefined> {
  const r = await owner.get(`/api/v1/agents/${agentId}/versions/${FLEET_VERSION}`);
  return r.status === 200 ? (expectOk(r, 200, 'get version').state as string) : undefined;
}

/** Step j for one agent: register → IAM → deployers → version → test → evaluation → submit → approve → manifest. */
export async function releaseAgent(h: Humans, deployers: { sbx: DeployApi; prod: DeployApi }, a: AgentReleaseInput): Promise<{ prodRoleArn: string; sandboxRoleArn: string }> {
  const reg = await h.owner.post('/api/v1/agents', { markdown: agentCard(a) });
  if (reg.status !== 201 && !(reg.status === 409 && /exist/i.test(errorMessage(reg)))) expectOk(reg, 201, `${a.agentId}: register`);
  const sbx = expectOk(await h.admin.post(`/api/v1/agents/${a.agentId}/permissions/apply`, { stage: 'sandbox', mode: 'create' }), 202, `${a.agentId}: apply sandbox IAM`);
  const prod = expectOk(await h.admin.post(`/api/v1/agents/${a.agentId}/permissions/apply`, { stage: 'production', mode: 'create' }), 202, `${a.agentId}: apply production IAM`);
  for (const [stage, roleArn] of [['sandbox', a.sbxDeployerArn], ['production', a.prodDeployerArn]] as const) {
    const b = await h.admin.post(`/api/v1/agents/${a.agentId}/bindings`, { kind: 'deployer', stage, roleArn });
    if (b.status !== 201 && !(b.status === 409 && /already bound to this agent stage/.test(errorMessage(b)))) expectOk(b, 201, `${a.agentId}: bind ${stage} deployer`);
  }
  let state = await versionState(h.owner, a.agentId);
  if (!state) {
    expectOk(await h.owner.post(`/api/v1/agents/${a.agentId}/versions`, { version: FLEET_VERSION, artifactDigest: a.artifactDigest, sourceCommit: a.sourceCommit }), 201, `${a.agentId}: create version`);
    state = 'draft';
  }
  if (state === 'draft' || state === 'tested') {
    expectOk(await h.owner.post(`/api/v1/agents/${a.agentId}/versions/${FLEET_VERSION}/test`), 200, `${a.agentId}: request test`);
    await deployers.sbx.submitEvaluations(a.agentId, FLEET_VERSION, {
      evaluationRunId: `fleet-${a.agentId}`,
      templateId: FLEET_EVALUATION_REF,
      templateVersion: 1,
      syntheticProvider: true,
      results: [{ caseId: FLEET_CASE_ID, status: 'pass', note: 'fleet test: no sandbox deployment; recorded by the fleet driver' }],
    });
    expectOk(await h.owner.post(`/api/v1/agents/${a.agentId}/versions/${FLEET_VERSION}/submit`), 200, `${a.agentId}: submit`);
    state = 'submitted';
  }
  if (state === 'submitted') {
    expectOk(await h.reviewer.post(`/api/v1/agents/${a.agentId}/versions/${FLEET_VERSION}/approve`, { decision: 'approve', comment: 'fleet test release' }), 200, `${a.agentId}: approve`);
    state = 'approved';
  }
  if (state !== 'approved' && state !== 'active') throw new CliError(`${a.agentId}: version ${FLEET_VERSION} is ${state}; expected approved`);
  const manifest = await deployers.prod.getReleaseManifest(a.agentId, FLEET_VERSION);
  if (manifest.artifactDigest !== a.artifactDigest) throw new CliError(`${a.agentId}: approved manifest digest ${manifest.artifactDigest} does not match the built artifact`);
  const role = (x: Record<string, unknown>) => (x.binding as { roleArn: string }).roleArn;
  return { prodRoleArn: role(prod), sandboxRoleArn: role(sbx) };
}

/** Step l for one agent: deployment evidence (production deployer), must be verified; then activation (reviewer). */
export async function activateAgent(h: Humans, prodDeployer: DeployApi, agentId: string, evidence: { functionArn: string; functionVersion: string; codeSha256: string }): Promise<void> {
  if ((await versionState(h.owner, agentId)) === 'active') return;
  const ev = await prodDeployer.submitDeploymentEvidence(agentId, FLEET_VERSION, evidence);
  if (!ev.verified) throw new CliError(`${agentId}: deployment evidence not verified: ${ev.verificationErrors.join('; ')}`);
  expectOk(await h.reviewer.post(`/api/v1/agents/${agentId}/versions/${FLEET_VERSION}/activate`), 200, `${agentId}: activate`);
}

/** Adapts an `Api` with workload/deployer identity (the local harness `h.role(...)`) to `DeployApi`. */
export function deployApiFrom(api: Api): DeployApi {
  const base = (agentId: string, v: string) => `/deploy/v1/agents/${agentId}/releases/${v}`;
  return {
    submitEvaluations: async (agentId, v, evidence) => expectOk(await api.post(`${base(agentId, v)}/evaluations`, evidence), [200, 201], `${agentId}: submit evaluation`),
    getReleaseManifest: async (agentId, v) => expectOk(await api.get(`${base(agentId, v)}/manifest`), 200, `${agentId}: manifest`) as never,
    submitDeploymentEvidence: async (agentId, v, evidence) => expectOk(await api.post(`${base(agentId, v)}/evidence`, evidence), 200, `${agentId}: deployment evidence`) as never,
  };
}

export { errorCode };
