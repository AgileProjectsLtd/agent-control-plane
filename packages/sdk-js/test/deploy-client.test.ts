// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { AgentControlPlaneDeployClient, hexDigestToCodeSha256, sha256Hex, type ReleaseManifest } from '../src/deploy-client';
import { apiError, creds, fakeFetch, type Reply } from './fake-fetch';

const artifact = new TextEncoder().encode('lambda-bundle-bytes');
const digest = sha256Hex(artifact);

const manifest = (over: Partial<ReleaseManifest> = {}): ReleaseManifest => ({
  agentId: 'agent-1',
  releaseId: 'rel_1',
  version: '1.0.0',
  artifactDigest: digest,
  sourceCommit: 'c'.repeat(40),
  cardRevision: 1,
  cardHash: 'h',
  configRevision: 1,
  modelRefs: [],
  toolRefs: [],
  targetStage: 'sandbox',
  manifestHash: 'mh',
  ...over,
});

const mk = (replies: Reply[]) => {
  const f = fakeFetch(replies);
  const client = new AgentControlPlaneDeployClient({ endpoint: 'https://deploy.example.org', region: 'us-east-1', credentials: creds, fetch: f.fetch, sleep: async () => undefined, random: () => 0 });
  return { client, calls: f.calls };
};

describe('digest helpers', () => {
  it('hashes bytes to lowercase hex and converts to Lambda CodeSha256 base64', () => {
    expect(sha256Hex(new Uint8Array())).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
    expect(hexDigestToCodeSha256('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855')).toBe('47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=');
  });
});

describe('AgentControlPlaneDeployClient', () => {
  it('fetches the manifest from the deploy route', async () => {
    const { client, calls } = mk([{ status: 200, body: { data: manifest() } }]);
    expect(await client.getReleaseManifest('agent-1', '1.0.0-rc.1')).toEqual(manifest());
    expect(calls[0]!.url).toBe('https://deploy.example.org/deploy/v1/agents/agent-1/releases/1.0.0-rc.1/manifest');
    expect(calls[0]!.method).toBe('GET');
  });

  it('rejects unsafe agent ids and versions before sending anything', async () => {
    const { client, calls } = mk([]);
    await expect(client.getReleaseManifest('../x', '1.0.0')).rejects.toThrow('invalid agentId');
    await expect(client.getReleaseManifest('agent-1', '1.0.0+build/2')).rejects.toThrow('invalid version');
    await expect(client.submitEvaluations('agent 1', '1.0.0', {} as never)).rejects.toThrow('invalid agentId');
    await expect(client.submitDeploymentEvidence('agent-1', '', {} as never)).rejects.toThrow('invalid version');
    expect(calls).toHaveLength(0);
  });

  it('accepts a matching sandbox artifact', async () => {
    const { client } = mk([{ status: 200, body: { data: manifest() } }]);
    expect((await client.verifyArtifact('agent-1', '1.0.0', artifact, 'sandbox')).releaseId).toBe('rel_1');
  });

  it('refuses a manifest for another stage', async () => {
    const { client } = mk([{ status: 200, body: { data: manifest({ targetStage: 'production', approvedBy: 'u' }) } }]);
    await expect(client.verifyArtifact('agent-1', '1.0.0', artifact, 'sandbox')).rejects.toThrow('manifest is for production, expected sandbox');
  });

  it('refuses a modified artifact', async () => {
    const { client } = mk([{ status: 200, body: { data: manifest() } }]);
    const tampered = new TextEncoder().encode('lambda-bundle-bytes!');
    await expect(client.verifyArtifact('agent-1', '1.0.0', tampered, 'sandbox')).rejects.toThrow(`artifact digest ${sha256Hex(tampered)} does not match approved digest ${digest}; refusing to deploy`);
  });

  it('refuses an unapproved production release and accepts an approved one', async () => {
    const unapproved = mk([{ status: 200, body: { data: manifest({ targetStage: 'production' }) } }]);
    await expect(unapproved.client.verifyArtifact('agent-1', '1.0.0', artifact, 'production')).rejects.toThrow('release is not approved for production');
    const approved = mk([{ status: 200, body: { data: manifest({ targetStage: 'production', approvedBy: 'usr_1', approvedAt: '2026-01-01T00:00:00Z' }) } }]);
    expect((await approved.client.verifyArtifact('agent-1', '1.0.0', artifact, 'production')).approvedBy).toBe('usr_1');
  });

  it('submits evaluations and deployment evidence as retryable POSTs', async () => {
    const { client, calls } = mk([
      { status: 503, body: apiError('dependency_unavailable', true) },
      { status: 201, body: { data: { accepted: true } } },
      { status: 200, body: { data: { verified: false, verificationErrors: ['code_sha256_mismatch'] } } },
    ]);
    const evidence = { evaluationRunId: 'ev1', templateId: 't', templateVersion: 1, syntheticProvider: true, results: [{ caseId: 'c1', status: 'pass' as const }] };
    expect(await client.submitEvaluations('agent-1', '1.0.0', evidence)).toEqual({ accepted: true });
    const res = await client.submitDeploymentEvidence('agent-1', '1.0.0', { functionArn: 'arn:aws:lambda:us-east-1:123456789012:function:f', functionVersion: '3', codeSha256: 'x' });
    expect(res).toEqual({ verified: false, verificationErrors: ['code_sha256_mismatch'] });
    expect(calls.map((c) => [c.method, c.url.replace('https://deploy.example.org', '')])).toEqual([
      ['POST', '/deploy/v1/agents/agent-1/releases/1.0.0/evaluations'],
      ['POST', '/deploy/v1/agents/agent-1/releases/1.0.0/evaluations'],
      ['POST', '/deploy/v1/agents/agent-1/releases/1.0.0/evidence'],
    ]);
    expect(JSON.parse(calls[0]!.body!)).toEqual(evidence);
  });
});
