// SPDX-License-Identifier: Apache-2.0
// Release governance for externally built and deployed agent artifacts. ACP records,
// verifies and authorises; it never builds, deploys or rolls back application code.
import type {
  DeploymentEvidence,
  DeploymentEvidenceRequest,
  EvaluationEvidenceRequest,
  EvaluationSummary,
  ReleaseManifest,
  ReleaseVersion,
  Stage,
  VersionState,
} from '@acp/contracts';
import { hashCanonical } from '@acp/config';
import type { AppContext } from '../ports';
import type { HumanPrincipal, WorkloadPrincipal } from '../rbac';
import { AcpError, ConditionFailedError, conflict, invalid, notFound } from '../errors';
import { prefixedId } from '../ids';
import { notExists, queryAll, revisionIs } from '../store';
import { audit, stripKeys } from './audit';
import { loadActiveConfig } from './config';
import { activeWorkloadBinding, getBinding, loadCard, mutateAgent, requireAgent, updateBinding, type AgentItem } from './registry';
import { getVersion, type VersionItem } from './workload';

const VERSION_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const DIGEST_RE = /^[a-f0-9]{64}$/;
const COMMIT_RE = /^[a-f0-9]{7,64}$/;

export function hexToBase64(hex: string): string {
  return Buffer.from(hex, 'hex').toString('base64');
}

export async function listVersions(ctx: AppContext, agentId: string): Promise<VersionItem[]> {
  return (await queryAll(ctx.store, 'registry', { pk: `AGENT#${agentId}`, skPrefix: 'VERSION#', descending: true }, 500)) as VersionItem[];
}

/** Resolves `{v}` as a releaseId or a version label. */
export async function findVersion(ctx: AppContext, agentId: string, v: string): Promise<VersionItem> {
  if (v.startsWith('rel_')) {
    const x = await getVersion(ctx, agentId, v);
    if (x) return x;
  }
  const match = (await listVersions(ctx, agentId)).find((x) => x.version === v);
  if (!match) throw notFound('version');
  return match;
}

async function saveVersion(ctx: AppContext, v: VersionItem, patch: Partial<VersionItem>): Promise<VersionItem> {
  const next = { ...v, ...patch, revision: v.revision + 1 } as VersionItem;
  try {
    await ctx.store.put('registry', next, revisionIs(v.revision));
  } catch (e) {
    if (e instanceof ConditionFailedError) throw conflict('version changed concurrently');
    throw e;
  }
  return next;
}

const IMMUTABLE_AFTER: VersionState[] = ['submitted', 'approved', 'active', 'superseded', 'rejected', 'withdrawn'];

export function toVersion(v: VersionItem): ReleaseVersion {
  return stripKeys(v) as unknown as ReleaseVersion;
}

export async function createVersion(
  ctx: AppContext,
  agentId: string,
  body: { version: string; artifactDigest: string; sourceCommit: string; artifactUri?: string; promptHash?: string },
  actor: string,
): Promise<VersionItem> {
  if (typeof body?.version !== 'string' || !VERSION_RE.test(body.version)) throw invalid('version must be 1-64 characters [A-Za-z0-9._-]');
  if (typeof body.artifactDigest !== 'string' || !DIGEST_RE.test(body.artifactDigest)) throw invalid('artifactDigest must be a lowercase hex SHA-256 of the deployment package');
  if (typeof body.sourceCommit !== 'string' || !COMMIT_RE.test(body.sourceCommit)) throw invalid('sourceCommit must be a hex commit id');
  if (body.promptHash !== undefined && !DIGEST_RE.test(body.promptHash)) throw invalid('promptHash must be a hex SHA-256');
  if (body.artifactUri !== undefined && (typeof body.artifactUri !== 'string' || body.artifactUri.length > 1000)) throw invalid('artifactUri too long');
  const agent = await requireAgent(ctx, agentId);
  if (agent.state === 'retired' || agent.state === 'suspended') throw conflict(`agent is ${agent.state}`);
  const existing = await listVersions(ctx, agentId);
  if (existing.some((x) => x.version === body.version)) throw conflict(`version ${body.version} already exists`);
  const { card } = await loadCard(ctx, agentId, agent.cardRevision, agent.cardHash);
  const now = ctx.clock.now();
  const releaseId = prefixedId('rel', now.getTime());
  const item: VersionItem = {
    pk: `AGENT#${agentId}`,
    sk: `VERSION#${releaseId}`,
    agentId,
    releaseId,
    version: body.version,
    state: 'draft',
    cardRevision: agent.cardRevision,
    cardHash: agent.cardHash,
    artifact: { digest: body.artifactDigest, sourceCommit: body.sourceCommit, uri: body.artifactUri },
    promptHash: body.promptHash,
    modelRefs: card.modelRefs,
    toolRefs: card.toolRefs,
    evaluations: [],
    testRequests: [],
    createdBy: actor,
    createdAt: now.toISOString(),
    revision: 1,
  };
  await ctx.store.put('registry', item, notExists);
  await audit(ctx, { actor: { type: 'human', id: actor }, action: 'release.create', target: { type: 'release', id: releaseId }, outcome: 'success', agentId, afterHash: hashCanonical(item.artifact), details: { version: body.version } });
  return item;
}

export async function manifestFor(ctx: AppContext, v: VersionItem, stage: Stage): Promise<ReleaseManifest> {
  const config = await loadActiveConfig(ctx);
  const binding = await activeWorkloadBinding(ctx, v.agentId, stage);
  const m: Omit<ReleaseManifest, 'manifestHash'> = {
    agentId: v.agentId,
    releaseId: v.releaseId,
    version: v.version,
    artifactDigest: v.artifact.digest,
    sourceCommit: v.artifact.sourceCommit,
    cardRevision: v.cardRevision,
    cardHash: v.cardHash,
    configRevision: v.configRevisionAtSubmit ?? config.revision,
    modelRefs: v.modelRefs,
    toolRefs: v.toolRefs,
    targetStage: stage,
    targetRoleArn: binding?.roleArn,
    approvedBy: v.decision?.decision === 'approve' ? v.decision.by : undefined,
    approvedAt: v.decision?.decision === 'approve' ? v.decision.at : undefined,
  };
  return { ...m, manifestHash: hashCanonical({ ...m, approvedBy: undefined, approvedAt: undefined }) };
}

/** Records an external test request and returns the manifest for the external sandbox pipeline. No execution. */
export async function requestTest(ctx: AppContext, agentId: string, v: string, actor: string): Promise<{ version: ReleaseVersion; manifest: ReleaseManifest }> {
  const ver = await findVersion(ctx, agentId, v);
  if (!['draft', 'tested'].includes(ver.state)) throw conflict(`version is ${ver.state}`);
  const binding = await activeWorkloadBinding(ctx, agentId, 'sandbox');
  if (!binding || binding.status !== 'active') throw conflict('agent has no verified sandbox workload binding');
  await updateBinding(ctx, binding, { releaseId: ver.releaseId });
  const manifest = await manifestFor(ctx, ver, 'sandbox');
  const next = await saveVersion(ctx, ver, { testRequests: [...ver.testRequests, { requestedBy: actor, requestedAt: ctx.clock.now().toISOString(), manifestHash: manifest.manifestHash }].slice(-50) });
  await mutateAgent(ctx, agentId, (a) => (a.state === 'draft' ? { ...a, state: 'sandbox_ready' } : null));
  await audit(ctx, { actor: { type: 'human', id: actor }, action: 'release.test_request', target: { type: 'release', id: ver.releaseId }, outcome: 'success', agentId, stage: 'sandbox', details: { manifestHash: manifest.manifestHash } });
  return { version: toVersion(next), manifest };
}

// ---- deployment identities ----

export async function requireDeployer(ctx: AppContext, p: WorkloadPrincipal, agentId: string): Promise<{ stage: Stage }> {
  const b = await getBinding(ctx, p.accountId, p.roleName);
  if (!b || b.kind !== 'deployer' || b.status === 'revoked' || b.agentId !== agentId) {
    await audit(ctx, { actor: { type: 'deployer', id: p.sourceArn }, action: 'deploy.authenticate', target: { type: 'agent', id: agentId }, outcome: 'denied', reason: 'unregistered_principal', agentId });
    throw new AcpError('unregistered_principal', 'caller is not a registered deployment identity for this agent', { status: 403 });
  }
  if (b.roleId && p.roleId && b.roleId !== p.roleId) throw new AcpError('principal_id_mismatch', 'deployment role was recreated', { status: 403 });
  return { stage: b.stage };
}

export async function deployManifest(ctx: AppContext, p: WorkloadPrincipal, agentId: string, v: string): Promise<ReleaseManifest> {
  const { stage } = await requireDeployer(ctx, p, agentId);
  const ver = await findVersion(ctx, agentId, v);
  const agent = await requireAgent(ctx, agentId);
  if (agent.state === 'suspended' || agent.state === 'retired') throw conflict(`agent is ${agent.state}`);
  if (stage === 'production' && ver.state !== 'approved' && ver.state !== 'active') throw conflict('release is not approved for production');
  if (stage === 'sandbox' && !['draft', 'tested', 'submitted'].includes(ver.state)) throw conflict(`release is ${ver.state}`);
  const manifest = await manifestFor(ctx, ver, stage);
  if (stage === 'production' && ver.decision?.manifestHash && ver.decision.manifestHash !== manifest.manifestHash) {
    throw conflict('approved manifest no longer matches current release binding; re-approval required');
  }
  await audit(ctx, { actor: { type: 'deployer', id: p.sourceArn }, action: 'deploy.manifest', target: { type: 'release', id: ver.releaseId }, outcome: 'success', agentId, stage, details: { manifestHash: manifest.manifestHash } });
  return manifest;
}

export function summariseEvaluation(template: { id: string; version: number; evaluatorVersion?: string; acceptance: { minPassRatePercent: number; minCases: number; requiredCaseIds?: string[] }; cases: Array<{ id: string }> }, req: EvaluationEvidenceRequest, at: string): EvaluationSummary {
  const known = new Set(template.cases.map((c) => c.id));
  const results = req.results.filter((r) => known.has(r.caseId));
  const passed = results.filter((r) => r.status === 'pass').length;
  const failed = results.filter((r) => r.status === 'fail').length;
  const unknown = results.filter((r) => r.status === 'unknown').length;
  const sampleSize = results.length;
  const passRatePercent = sampleSize ? Math.floor((passed / sampleSize) * 10000) / 100 : 0;
  const requiredOk = (template.acceptance.requiredCaseIds ?? []).every((id) => results.some((r) => r.caseId === id && r.status === 'pass'));
  const accepted = requiredOk && sampleSize >= template.acceptance.minCases && passRatePercent >= template.acceptance.minPassRatePercent && unknown === 0;
  return {
    evaluationRunId: req.evaluationRunId,
    templateId: template.id,
    templateVersion: template.version,
    evaluatorVersion: req.evaluatorVersion ?? template.evaluatorVersion,
    passed,
    failed,
    unknown,
    sampleSize,
    passRatePercent,
    accepted,
    syntheticProvider: req.syntheticProvider === true,
    submittedAt: at,
  };
}

/** Sandbox pipeline submits evaluation evidence (self-reported by the external pipeline). */
export async function submitEvaluation(ctx: AppContext, p: WorkloadPrincipal, agentId: string, v: string, req: EvaluationEvidenceRequest): Promise<{ status: number; body: EvaluationSummary }> {
  const { stage } = await requireDeployer(ctx, p, agentId);
  if (stage !== 'sandbox') throw new AcpError('forbidden', 'evaluation evidence must come from the sandbox deployment identity', { status: 403 });
  if (typeof req?.evaluationRunId !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(req.evaluationRunId)) throw invalid('evaluationRunId required');
  if (!Array.isArray(req.results) || req.results.length > 1000) throw invalid('results must be an array of up to 1000 items');
  for (const r of req.results) if (typeof r?.caseId !== 'string' || !['pass', 'fail', 'unknown'].includes(r.status)) throw invalid('each result needs caseId and status pass|fail|unknown');
  const ver = await findVersion(ctx, agentId, v);
  if (!['draft', 'tested'].includes(ver.state)) throw conflict(`evaluations cannot be added to a ${ver.state} version`);
  const { card } = await loadCard(ctx, agentId, ver.cardRevision, ver.cardHash);
  const config = await loadActiveConfig(ctx);
  if (!card.evaluationRef || req.templateId !== card.evaluationRef) throw invalid(`templateId must be the Agent Card evaluationRef (${card.evaluationRef ?? 'none configured'})`);
  const template = config.evaluation(card.evaluationRef);
  if (!template) throw invalid(`evaluation template ${card.evaluationRef} is not active`);
  if (req.templateVersion !== template.version) throw invalid(`templateVersion must be ${template.version}`);
  const existing = ver.evaluations.find((e) => e.evaluationRunId === req.evaluationRunId);
  if (existing) return { status: 200, body: existing };
  const summary = summariseEvaluation(template, req, ctx.clock.now().toISOString());
  await ctx.store.put('registry', { pk: `AGENT#${agentId}`, sk: `EVAL#${ver.releaseId}#${req.evaluationRunId}`, agentId, releaseId: ver.releaseId, summary, results: req.results.map((r) => ({ caseId: r.caseId, status: r.status, latencyMs: r.latencyMs, costMicroUsd: r.costMicroUsd, note: typeof r.note === 'string' ? r.note.slice(0, 500) : undefined })), selfReported: true }, notExists);
  const evaluations = [...ver.evaluations, summary].slice(-20);
  const accepted = evaluations.some((e) => e.accepted && e.templateVersion === template.version);
  await saveVersion(ctx, ver, { evaluations, state: accepted ? 'tested' : 'draft' });
  await audit(ctx, { actor: { type: 'deployer', id: p.sourceArn }, action: 'release.evaluation', target: { type: 'release', id: ver.releaseId }, outcome: summary.accepted ? 'success' : 'failed', agentId, stage: 'sandbox', details: { passRatePercent: summary.passRatePercent, accepted: summary.accepted } });
  return { status: 201, body: summary };
}

export async function submitVersion(ctx: AppContext, agentId: string, v: string, actor: string): Promise<ReleaseVersion> {
  const ver = await findVersion(ctx, agentId, v);
  if (ver.state !== 'tested') throw conflict(ver.state === 'draft' ? 'version has no accepted evaluation; a failed or missing evaluation prevents release' : `version is ${ver.state}`);
  const agent = await requireAgent(ctx, agentId);
  const { card } = await loadCard(ctx, agentId, ver.cardRevision, ver.cardHash);
  if (!card.businessOwnerUserId || !card.technicalOwnerUserId) throw invalid('both business and technical owners are required before release');
  if (ctx.directory) {
    for (const uid of [card.businessOwnerUserId, card.technicalOwnerUserId]) {
      const u = await ctx.directory.getUser(uid);
      if (!u?.enabled) throw invalid(`owner ${uid} is not an active user`);
    }
  }
  const config = await loadActiveConfig(ctx);
  await revalidate(ctx, ver, config);
  const next = await saveVersion(ctx, ver, { state: 'submitted', submittedBy: actor, submittedAt: ctx.clock.now().toISOString(), configRevisionAtSubmit: config.revision });
  await mutateAgent(ctx, agentId, (a) => (a.state === 'draft' || a.state === 'sandbox_ready' ? { ...a, state: 'in_review' } : null));
  await audit(ctx, { actor: { type: 'human', id: actor }, action: 'release.submit', target: { type: 'release', id: ver.releaseId }, outcome: 'success', agentId, policyRevision: config.revision });
  void agent;
  return toVersion(next);
}

/** Checks a version's bindings against current catalogue and policy (used at submit and rollback). */
async function revalidate(ctx: AppContext, ver: VersionItem, config: Awaited<ReturnType<typeof loadActiveConfig>>): Promise<void> {
  const problems: string[] = [];
  for (const m of ver.modelRefs) {
    const entry = config.models.models.find((x) => x.id === m);
    if (!entry) problems.push(`model ${m} no longer in catalogue`);
    else if (!entry.enabled) problems.push(`model ${m} is disabled`);
  }
  for (const t of ver.toolRefs) {
    const entry = config.tools.tools.find((x) => x.id === t);
    if (!entry) problems.push(`tool ${t} no longer in catalogue`);
  }
  if (!ver.evaluations.some((e) => e.accepted)) problems.push('no accepted evaluation');
  if (problems.length) throw invalid('release failed revalidation against current configuration', { issues: problems.map((m) => ({ path: '/', message: m, severity: 'error' })) });
}

function independentReviewer(p: HumanPrincipal, ver: VersionItem, agent: AgentItem, required: boolean): string | null {
  if (ver.submittedBy === p.userId) return 'submitter cannot approve their own release';
  if (ver.createdBy === p.userId && required) return 'release creator cannot approve';
  if (required && (agent.businessOwnerUserId === p.userId || agent.technicalOwnerUserId === p.userId)) return 'agent owners cannot approve production releases';
  return null;
}

export async function approveVersion(ctx: AppContext, p: HumanPrincipal, agentId: string, v: string, body: { decision: 'approve' | 'reject'; comment?: string }): Promise<ReleaseVersion> {
  if (body?.decision !== 'approve' && body?.decision !== 'reject') throw invalid('decision must be approve or reject');
  const ver = await findVersion(ctx, agentId, v);
  if (ver.state !== 'submitted') throw conflict(`version is ${ver.state}`);
  const agent = await requireAgent(ctx, agentId);
  const config = await loadActiveConfig(ctx);
  const sod = independentReviewer(p, ver, agent, config.organisation.requireIndependentReleaseApprover);
  if (sod) {
    await audit(ctx, { actor: { type: 'human', id: p.userId }, action: 'release.approve', target: { type: 'release', id: ver.releaseId }, outcome: 'denied', reason: 'self_approval_forbidden', agentId });
    throw new AcpError('self_approval_forbidden', sod, { status: 403 });
  }
  const manifest = await manifestFor(ctx, ver, 'production');
  const decision = { by: p.userId, at: ctx.clock.now().toISOString(), decision: body.decision, comment: body.comment?.slice(0, 2000), manifestHash: manifest.manifestHash };
  const next = await saveVersion(ctx, ver, { state: body.decision === 'approve' ? 'approved' : 'rejected', decision });
  if (body.decision === 'reject') await mutateAgent(ctx, agentId, (a) => (a.state === 'in_review' && !a.activeReleaseId ? { ...a, state: 'sandbox_ready' } : null));
  await audit(ctx, { actor: { type: 'human', id: p.userId }, action: 'release.approve', target: { type: 'release', id: ver.releaseId }, outcome: 'success', reason: body.decision, agentId, details: { manifestHash: manifest.manifestHash } });
  return toVersion(next);
}

/**
 * External production pipeline reports deployment evidence. ACP independently observes
 * the Lambda version (code hash, role) and records verification; it never deploys.
 */
export async function submitDeploymentEvidence(ctx: AppContext, p: WorkloadPrincipal, agentId: string, v: string, req: DeploymentEvidenceRequest): Promise<DeploymentEvidence> {
  const { stage } = await requireDeployer(ctx, p, agentId);
  if (stage !== 'production') throw new AcpError('forbidden', 'production evidence must come from the production deployment identity', { status: 403 });
  if (typeof req?.functionArn !== 'string' || !/^arn:(aws|aws-cn|aws-us-gov):lambda:[a-z0-9-]+:\d{12}:function:[A-Za-z0-9_-]{1,64}$/.test(req.functionArn)) throw invalid('functionArn must be an unqualified Lambda function ARN');
  if (typeof req.functionVersion !== 'string' || !/^\d{1,10}$/.test(req.functionVersion)) throw invalid('functionVersion must be a published numeric version (not $LATEST)');
  if (typeof req.codeSha256 !== 'string' || !/^[A-Za-z0-9+/]{43}=$/.test(req.codeSha256)) throw invalid('codeSha256 must be base64 SHA-256 as reported by Lambda');
  const ver = await findVersion(ctx, agentId, v);
  if (ver.state !== 'approved') throw conflict(`version is ${ver.state}; only approved releases can be verified for activation`);
  const binding = await activeWorkloadBinding(ctx, agentId, 'production');
  const errors: string[] = [];
  const expected = hexToBase64(ver.artifact.digest);
  if (req.codeSha256 !== expected) errors.push('reported code hash does not match the approved artifact digest');
  let observed;
  if (!ctx.deployments) errors.push('deployment verifier unavailable');
  else {
    observed = await ctx.deployments.observeLambda(req.functionArn, req.functionVersion);
    if (!observed) errors.push('Lambda version not found');
    else {
      if (observed.codeSha256 !== expected) errors.push('observed Lambda code hash does not match the approved artifact digest');
      if (!binding) errors.push('no production workload binding');
      else if (sameRole(observed.roleArn, binding.roleArn) === false) errors.push('Lambda execution role is not the bound production workload role');
      if (observed.version !== req.functionVersion) errors.push('observed version differs from reported version');
    }
    if (ctx.deployments.simulated) errors.push(ctx.installation.local || ctx.installation.demo ? '' : 'simulated verifier cannot verify AWS deployments');
  }
  const realErrors = errors.filter(Boolean);
  const evidence: DeploymentEvidence = {
    functionArn: req.functionArn,
    functionVersion: req.functionVersion,
    reportedCodeSha256: req.codeSha256,
    observedCodeSha256: observed?.codeSha256,
    observedRoleArn: observed?.roleArn,
    verified: realErrors.length === 0,
    verificationMethod: ctx.deployments?.simulated ? 'simulated' : 'aws-lambda-getfunction',
    verificationErrors: realErrors,
    submittedAt: ctx.clock.now().toISOString(),
    verifiedAt: realErrors.length === 0 ? ctx.clock.now().toISOString() : undefined,
  };
  await saveVersion(ctx, ver, { deployment: evidence });
  await ctx.store.put('registry', { pk: `AGENT#${agentId}`, sk: `EVIDENCE#deploy#${ver.releaseId}#${evidence.submittedAt}`, ...evidence, releaseId: ver.releaseId });
  await audit(ctx, { actor: { type: 'deployer', id: p.sourceArn }, action: 'release.deployment_evidence', target: { type: 'release', id: ver.releaseId }, outcome: evidence.verified ? 'success' : 'failed', reason: realErrors[0], agentId, stage: 'production' });
  return evidence;
}

function sameRole(a: string, b: string): boolean {
  const parse = (x: string) => /^arn:[^:]+:iam::(\d{12}):role\/(?:.*\/)?([^/]+)$/.exec(x);
  const pa = parse(a);
  const pb = parse(b);
  return Boolean(pa && pb && pa[1] === pb[1] && pa[2] === pb[2]);
}

/** Activates a verified, approved, externally deployed release. Supersedes the previous one. */
export async function activateVersion(ctx: AppContext, p: HumanPrincipal, agentId: string, v: string): Promise<ReleaseVersion> {
  const ver = await findVersion(ctx, agentId, v);
  if (ver.state !== 'approved') throw conflict(`version is ${ver.state}`);
  if (!ver.deployment?.verified) throw conflict('deployment evidence has not been independently verified');
  const agent = await requireAgent(ctx, agentId);
  if (agent.state === 'suspended' || agent.state === 'retired') throw conflict(`agent is ${agent.state}`);
  const binding = await activeWorkloadBinding(ctx, agentId, 'production');
  if (!binding || binding.status !== 'active') throw conflict('no verified production workload binding');
  const config = await loadActiveConfig(ctx);
  await revalidate(ctx, ver, config);
  const previous = agent.activeReleaseId ? await getVersion(ctx, agentId, agent.activeReleaseId) : undefined;
  const now = ctx.clock.now().toISOString();
  // Block mediated calls under the old binding first, then move the pointer.
  await updateBinding(ctx, binding, { releaseId: ver.releaseId });
  if (previous && previous.releaseId !== ver.releaseId && previous.state === 'active') await saveVersion(ctx, previous, { state: 'superseded' });
  const next = await saveVersion(ctx, ver, { state: 'active', activeFrom: now });
  await mutateAgent(ctx, agentId, (a) => ({ ...a, state: 'production_active', activeReleaseId: ver.releaseId, activeVersion: ver.version }));
  await audit(ctx, { actor: { type: 'human', id: p.userId }, action: 'release.activate', target: { type: 'release', id: ver.releaseId }, outcome: 'success', agentId, stage: 'production', policyRevision: config.revision, details: { previous: previous?.releaseId ?? null, digest: ver.artifact.digest } });
  return toVersion(next);
}

/**
 * Authorises rollback to a previously approved digest after revalidation against current
 * policy and catalogue. Requires independent review; the external pipeline must redeploy
 * and submit fresh evidence before activation.
 */
export async function authoriseRollback(ctx: AppContext, p: HumanPrincipal, agentId: string, v: string, comment?: string): Promise<ReleaseVersion> {
  const ver = await findVersion(ctx, agentId, v);
  if (ver.state !== 'superseded') throw conflict('only superseded, previously approved releases can be rolled back to');
  const agent = await requireAgent(ctx, agentId);
  const config = await loadActiveConfig(ctx);
  const sod = independentReviewer(p, ver, agent, config.organisation.requireIndependentReleaseApprover);
  if (sod) throw new AcpError('self_approval_forbidden', sod, { status: 403 });
  await revalidate(ctx, ver, config);
  const manifest = await manifestFor(ctx, { ...ver, configRevisionAtSubmit: config.revision }, 'production');
  const next = await saveVersion(ctx, ver, {
    state: 'approved',
    configRevisionAtSubmit: config.revision,
    rollbackOf: agent.activeReleaseId,
    deployment: undefined,
    decision: { by: p.userId, at: ctx.clock.now().toISOString(), decision: 'approve', comment: `rollback authorised${comment ? `: ${comment.slice(0, 1000)}` : ''}`, manifestHash: manifest.manifestHash },
  });
  await audit(ctx, { actor: { type: 'human', id: p.userId }, action: 'release.rollback_authorise', target: { type: 'release', id: ver.releaseId }, outcome: 'success', agentId, policyRevision: config.revision });
  return toVersion(next);
}

export async function withdrawVersion(ctx: AppContext, agentId: string, v: string, actor: string): Promise<ReleaseVersion> {
  const ver = await findVersion(ctx, agentId, v);
  if (!['draft', 'tested', 'submitted', 'approved'].includes(ver.state)) throw conflict(`version is ${ver.state}`);
  const next = await saveVersion(ctx, ver, { state: 'withdrawn' });
  await audit(ctx, { actor: { type: 'human', id: actor }, action: 'release.withdraw', target: { type: 'release', id: ver.releaseId }, outcome: 'success', agentId });
  return toVersion(next);
}

export { IMMUTABLE_AFTER };
