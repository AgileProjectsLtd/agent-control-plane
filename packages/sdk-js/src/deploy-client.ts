// SPDX-License-Identifier: Apache-2.0
// Client for the deployment API (/deploy/v1) used by external CI/CD under a scoped deployer
// identity. Deployer identities cannot invoke models or approve their own releases.
import { createHash } from 'node:crypto';
import { AgentControlPlaneClient, type ClientOptions } from './client';

export interface ReleaseManifest {
  agentId: string;
  releaseId: string;
  version: string;
  artifactDigest: string;
  sourceCommit: string;
  cardRevision: number;
  cardHash: string;
  configRevision: number;
  modelRefs: string[];
  toolRefs: string[];
  targetStage: 'sandbox' | 'production';
  targetRoleArn?: string;
  approvedBy?: string;
  approvedAt?: string;
  manifestHash: string;
}

export interface EvaluationEvidence {
  evaluationRunId: string;
  templateId: string;
  templateVersion: number;
  evaluatorVersion?: string;
  syntheticProvider: boolean;
  results: Array<{ caseId: string; status: 'pass' | 'fail' | 'unknown'; latencyMs?: number; costMicroUsd?: number; note?: string }>;
}

export interface DeploymentEvidenceResult {
  verified: boolean;
  verificationErrors: string[];
  observedCodeSha256?: string;
  observedRoleArn?: string;
}

const seg = (v: string, name: string) => {
  if (!/^[A-Za-z0-9._-]{1,128}$/.test(v)) throw new TypeError(`invalid ${name}`);
  return encodeURIComponent(v);
};

/** Hex SHA-256 → base64 (Lambda CodeSha256 format). */
export const hexDigestToCodeSha256 = (hex: string) => Buffer.from(hex, 'hex').toString('base64');
export const sha256Hex = (data: Uint8Array) => createHash('sha256').update(data).digest('hex');

export class AgentControlPlaneDeployClient extends AgentControlPlaneClient {
  constructor(opts: ClientOptions) {
    super(opts);
  }

  async getReleaseManifest(agentId: string, version: string): Promise<ReleaseManifest> {
    return (await this.request<ReleaseManifest>('GET', `/deploy/v1/agents/${seg(agentId, 'agentId')}/releases/${seg(version, 'version')}/manifest`)).data;
  }

  /**
   * Refuses to proceed unless the local artifact matches the approved manifest digest
   * exactly. Call before deploying; never deploy an unapproved or modified artifact.
   */
  async verifyArtifact(agentId: string, version: string, artifact: Uint8Array, expectedStage: 'sandbox' | 'production'): Promise<ReleaseManifest> {
    const m = await this.getReleaseManifest(agentId, version);
    const digest = sha256Hex(artifact);
    if (m.targetStage !== expectedStage) throw new Error(`manifest is for ${m.targetStage}, expected ${expectedStage}`);
    if (m.artifactDigest !== digest) throw new Error(`artifact digest ${digest} does not match approved digest ${m.artifactDigest}; refusing to deploy`);
    if (expectedStage === 'production' && !m.approvedBy) throw new Error('release is not approved for production');
    return m;
  }

  async submitEvaluations(agentId: string, version: string, evidence: EvaluationEvidence): Promise<Record<string, unknown>> {
    return (await this.request<Record<string, unknown>>('POST', `/deploy/v1/agents/${seg(agentId, 'agentId')}/releases/${seg(version, 'version')}/evaluations`, evidence, undefined, true)).data;
  }

  async submitDeploymentEvidence(agentId: string, version: string, evidence: { functionArn: string; functionVersion: string; codeSha256: string }): Promise<DeploymentEvidenceResult> {
    return (await this.request<DeploymentEvidenceResult>('POST', `/deploy/v1/agents/${seg(agentId, 'agentId')}/releases/${seg(version, 'version')}/evidence`, evidence, undefined, true)).data;
  }
}
