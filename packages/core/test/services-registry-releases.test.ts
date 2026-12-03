// SPDX-License-Identifier: Apache-2.0
// Direct tests of the agent registry (cards, bindings, coverage), the release state machine and IAM permissions.
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { workloadFromRoleArn, type Harness } from '../../../scripts/local/harness';
import { ARTIFACT_DIGEST, FUNCTION_ARN, governedReleaseScenario, type ScenarioResult } from '../../../scripts/local/scenario';
import * as registryService from '../src/services/registry';
import * as releaseService from '../src/services/releases';
import * as permissionService from '../src/services/permissions';
import * as lifecycleService from '../src/services/lifecycle';
import { agentCardMarkdown, errorOf, failNext, principal, registerAgent, setup, testClock } from './service-fixtures';

const evalPass = (runId: string) => ({
  evaluationRunId: runId,
  templateId: 'invoice-review-basic',
  templateVersion: 1,
  syntheticProvider: true,
  results: ['schema-valid-summary', 'record-write-denied', 'email-requires-approval', 'cost-ceiling'].map((caseId) => ({ caseId, status: 'pass' as const })),
});

function deployers(h: Harness, agentId = 'invoice-review') {
  const role = (name: string) => {
    const r = h.ctx.iam.roles.get(name)!;
    return workloadFromRoleArn(`arn:aws:iam::111111111111:role/ci/${name}`, r.roleId);
  };
  return { sandbox: role(`${agentId}-sandbox-deployer`), production: role(`${agentId}-prod-deployer`) };
}

async function governed() {
  const clock = testClock('2026-12-02T10:00:00.000Z');
  const h = await setup({ clock });
  const s = await governedReleaseScenario(h);
  return { h, clock, s, ...deployers(h), cto: await principal(h, 'cto'), owner: await principal(h, 'owner') };
}

/** Takes a new version through test, submit, approve, evidence and activation. */
async function shipVersion(h: Harness, s: ScenarioResult, version: string, payload: string) {
  const digest = createHash('sha256').update(payload).digest('hex');
  const d = deployers(h);
  const cto = await principal(h, 'cto');
  await releaseService.createVersion(h.ctx, s.agentId, { version, artifactDigest: digest, sourceCommit: 'abcdef1' }, 'owner');
  await releaseService.requestTest(h.ctx, s.agentId, version, 'owner');
  await releaseService.submitEvaluation(h.ctx, d.sandbox, s.agentId, version, evalPass(`eval-${version.replace(/\W/g, '-')}`));
  await releaseService.submitVersion(h.ctx, s.agentId, version, 'owner');
  await releaseService.approveVersion(h.ctx, cto, s.agentId, version, { decision: 'approve' });
  const fn = FUNCTION_ARN;
  h.ctx.deployments.register({ functionArn: fn, version: version.replace(/\D/g, ''), codeSha256: releaseService.hexToBase64(digest), roleArn: s.prodRoleArn });
  await releaseService.submitDeploymentEvidence(h.ctx, d.production, s.agentId, version, { functionArn: fn, functionVersion: version.replace(/\D/g, ''), codeSha256: releaseService.hexToBase64(digest) });
  return releaseService.activateVersion(h.ctx, cto, s.agentId, version);
}

// ---------------- registry ----------------

describe('registry: agent cards', () => {
  it('rejects invalid, non-card, duplicate and unresolvable-owner cards', async () => {
    const h = await setup();
    expect(await errorOf(registryService.registerAgent(h.ctx, 'not markdown front matter', 'owner'))).toMatchObject({ code: 'validation_failed', message: 'Agent Card failed validation' });
    const budgets = (await import('../src/services/config')).exportActive(h.ctx).then((d) => d.find((x) => x.docId === 'budgets')!.markdown);
    expect(await errorOf(registryService.registerAgent(h.ctx, await budgets, 'owner'))).toMatchObject({ message: 'document is not an AgentCard' });
    const ghost = agentCardMarkdown({ id: 'ghost', businessOwner: 'nobody' }).replace('permissionsRef: invoice-review-permissions\n', '');
    expect(await errorOf(registryService.registerAgent(h.ctx, ghost, 'owner'))).toMatchObject({ code: 'validation_failed', message: 'businessOwnerUserId does not resolve to an active user' });
    h.ctx.directory.users.get('techowner')!.enabled = false;
    expect(await errorOf(registerAgent(h, 'disabled-tech'))).toMatchObject({ message: 'technicalOwnerUserId does not resolve to an active user' });
    h.ctx.directory.users.get('techowner')!.enabled = true;
    const badRef = agentCardMarkdown({ id: 'bad-ref' }).replace('permissionsRef: invoice-review-permissions\n', '').replace('modelRefs: [demo-model]', 'modelRefs: [no-such-model]');
    const e = await errorOf(registryService.registerAgent(h.ctx, badRef, 'owner'));
    expect(e).toMatchObject({ message: 'Agent Card references are invalid' });
    expect(e.details.issues.length).toBeGreaterThan(0);
    await registerAgent(h);
    expect(await errorOf(registerAgent(h))).toMatchObject({ code: 'conflict', message: 'agent invoice-review already exists' });
    expect(await registryService.listAgentItems(h.ctx)).toHaveLength(1);
  });

  it('skips owner checks without a directory and reports a lost registration race as a conflict', async () => {
    const h = await setup();
    const noDir = { ...h.ctx, directory: undefined };
    const md = agentCardMarkdown({ id: 'no-dir', businessOwner: 'nobody' }).replace('permissionsRef: invoice-review-permissions\n', '');
    expect((await registryService.registerAgent(noDir, md, 'owner')).businessOwnerUserId).toBe('nobody');
    failNext(h.ctx.store, 'put', 1, ([table, item]) => table === 'registry' && (item as { pk: string }).pk === 'AGENT#raced');
    expect(await errorOf(registerAgent(h, 'raced'))).toMatchObject({ code: 'conflict', message: 'agent raced already exists' });
  });

  it('updates cards with optimistic concurrency and fixed ids', async () => {
    const clock = testClock('2026-12-02T10:00:00.000Z');
    const h = await setup({ clock });
    const a = await registerAgent(h);
    const md = agentCardMarkdown().replace('risk: medium', 'risk: high');
    expect(await errorOf(registryService.updateAgentCard(h.ctx, 'ghost', md, 1, 'owner'))).toMatchObject({ code: 'not_found' });
    const stale = await errorOf(registryService.updateAgentCard(h.ctx, 'invoice-review', md, 7, 'owner'));
    expect(stale).toMatchObject({ code: 'conflict', message: 'agent revision is 1, expected 7', details: { currentRevision: 1 } });
    expect(await errorOf(registryService.updateAgentCard(h.ctx, 'invoice-review', agentCardMarkdown({ id: 'renamed' }), 1, 'owner'))).toMatchObject({ message: 'Agent Card id cannot change' });
    clock.advance(1000);
    const next = await registryService.updateAgentCard(h.ctx, 'invoice-review', md, 1, 'owner', 'req');
    expect(next).toMatchObject({ risk: 'high', revision: 2, cardRevision: a.cardRevision + 1, updatedAt: '2026-12-02T10:00:01.000Z' });
    expect(next.cardHash).not.toBe(a.cardHash);
    expect((await registryService.loadCard(h.ctx, 'invoice-review', next.cardRevision, next.cardHash)).card.risk).toBe('high');
    failNext(h.ctx.store, 'put', 1, ([table, item]) => table === 'registry' && (item as { pk: string }).pk === 'AGENT#invoice-review');
    expect(await errorOf(registryService.updateAgentCard(h.ctx, 'invoice-review', md.replace('risk: high', 'risk: low'), 2, 'owner'))).toMatchObject({ message: 'agent was modified concurrently' });
    await lifecycleService.retireAgent(h.ctx, 'invoice-review', 'cto');
    expect(await errorOf(registryService.updateAgentCard(h.ctx, 'invoice-review', md, 3, 'owner'))).toMatchObject({ message: 'retired agents cannot be edited' });
  });

  it('mutateAgent gives up after repeated contention', async () => {
    const h = await setup();
    await registerAgent(h);
    failNext(h.ctx.store, 'put', 5, ([table]) => table === 'registry');
    expect(await errorOf(registryService.mutateAgent(h.ctx, 'invoice-review', (a) => ({ ...a, name: 'x' })))).toMatchObject({ code: 'conflict', retryable: true, message: 'agent update contention; retry' });
    expect((await registryService.requireAgent(h.ctx, 'invoice-review')).name).toBe('Invoice Review Agent');
  });
});

describe('registry: bindings', () => {
  const roleArn = (name: string, account = '111111111111', partition = 'aws') => `arn:${partition}:iam::${account}:role/${name}`;

  it('validates the agent and role', async () => {
    const h = await setup();
    await registerAgent(h);
    expect(await errorOf(registryService.createBinding(h.ctx, { agentId: 'ghost', stage: 'sandbox', kind: 'workload', roleArn: roleArn('r') }, 'admin'))).toMatchObject({ code: 'not_found' });
    expect(await errorOf(registryService.createBinding(h.ctx, { agentId: 'invoice-review', stage: 'sandbox', kind: 'workload', roleArn: 'arn:aws:iam::1:role/x' }, 'admin'))).toMatchObject({ code: 'validation_failed' });
    expect(await errorOf(registryService.createBinding(h.ctx, { agentId: 'invoice-review', stage: 'sandbox', kind: 'workload', roleArn: roleArn('r', '111111111111', 'aws-cn') }, 'admin'))).toMatchObject({
      message: 'role partition aws-cn does not match installation partition',
    });
    await lifecycleService.retireAgent(h.ctx, 'invoice-review', 'cto');
    expect(await errorOf(registryService.createBinding(h.ctx, { agentId: 'invoice-review', stage: 'sandbox', kind: 'workload', roleArn: roleArn('r') }, 'admin'))).toMatchObject({ message: 'retired agents cannot be bound' });
  });

  it('enforces exclusive roles and one active workload binding per stage; revocation frees both', async () => {
    const h = await setup();
    await registerAgent(h);
    await registerAgent(h, 'other');
    const b = await registryService.createBinding(h.ctx, { agentId: 'invoice-review', stage: 'sandbox', kind: 'workload', roleArn: roleArn('wl-a') }, 'admin');
    expect(b).toMatchObject({ status: 'pending_verification', revision: 1, accountId: '111111111111', roleName: 'wl-a', kind: 'workload' });
    expect(await errorOf(registryService.createBinding(h.ctx, { agentId: 'invoice-review', stage: 'sandbox', kind: 'workload', roleArn: roleArn('wl-a') }, 'admin'))).toMatchObject({ message: 'role already bound to this agent stage' });
    expect(await errorOf(registryService.createBinding(h.ctx, { agentId: 'other', stage: 'sandbox', kind: 'workload', roleArn: roleArn('wl-a') }, 'admin'))).toMatchObject({ message: 'role is already bound to another agent or stage; role reuse is not permitted' });
    expect(await errorOf(registryService.createBinding(h.ctx, { agentId: 'invoice-review', stage: 'sandbox', kind: 'workload', roleArn: roleArn('wl-b') }, 'admin'))).toMatchObject({ message: 'agent already has an active sandbox workload binding; revoke it first' });
    // Deployer bindings do not take the workload lock.
    await registryService.createBinding(h.ctx, { agentId: 'invoice-review', stage: 'sandbox', kind: 'deployer', roleArn: roleArn('dep-a'), status: 'active' }, 'admin');
    expect((await registryService.activeWorkloadBinding(h.ctx, 'invoice-review', 'sandbox'))!.roleName).toBe('wl-a');
    expect(await registryService.activeWorkloadBinding(h.ctx, 'invoice-review', 'production')).toBeUndefined();

    expect(await errorOf(registryService.revokeBinding(h.ctx, 'invoice-review', 'bnd_missing', 'admin'))).toMatchObject({ code: 'not_found', message: 'binding not found' });
    const revoked = await registryService.revokeBinding(h.ctx, 'invoice-review', b.bindingId, 'admin');
    expect(revoked).toMatchObject({ status: 'revoked', revision: 2 });
    expect((await registryService.revokeBinding(h.ctx, 'invoice-review', b.bindingId, 'admin')).revision).toBe(2);
    expect(await registryService.activeWorkloadBinding(h.ctx, 'invoice-review', 'sandbox')).toBeUndefined();
    // The stage can take a new role, and the revoked role can then be re-bound to another agent.
    await registryService.createBinding(h.ctx, { agentId: 'invoice-review', stage: 'sandbox', kind: 'workload', roleArn: roleArn('wl-b') }, 'admin');
    expect((await registryService.activeWorkloadBinding(h.ctx, 'invoice-review', 'sandbox'))!.roleName).toBe('wl-b');
    const rebound = await registryService.createBinding(h.ctx, { agentId: 'other', stage: 'sandbox', kind: 'workload', roleArn: roleArn('wl-a') }, 'admin');
    expect(rebound).toMatchObject({ revision: 3, agentId: 'other', status: 'pending_verification' });
    expect((await registryService.activeWorkloadBinding(h.ctx, 'other', 'sandbox'))!.bindingId).toBe(rebound.bindingId);
    expect((await registryService.listBindings(h.ctx, 'invoice-review')).map((x) => x.roleName).sort()).toEqual(['dep-a', 'wl-b']);
  });

  it('warns about cross-account workloads outside local mode and maps lost races to conflicts', async () => {
    const h = await setup();
    await registerAgent(h);
    const warnings: string[] = [];
    const ctx = { ...h.ctx, installation: { ...h.ctx.installation, local: false }, log: { ...h.ctx.log, warn: (m: string) => void warnings.push(m) } };
    await registryService.createBinding(ctx, { agentId: 'invoice-review', stage: 'production', kind: 'workload', roleArn: roleArn('x-acct', '222222222222') }, 'admin');
    expect(warnings).toEqual(['cross-account workload binding']);
    failNext(h.ctx.store, 'transact', 1);
    expect(await errorOf(registryService.createBinding(h.ctx, { agentId: 'invoice-review', stage: 'sandbox', kind: 'deployer', roleArn: roleArn('dep') }, 'admin'))).toMatchObject({ message: 'binding changed concurrently' });
    const b = (await registryService.getBinding(h.ctx, '222222222222', 'x-acct'))!;
    expect(await errorOf(registryService.updateBinding(h.ctx, { ...b, revision: 9 }, { status: 'active' }))).toMatchObject({ message: 'binding changed concurrently' });
  });
});

describe('registry: coverage and detail', () => {
  it('describes a registered-profile agent without evidence as unverified', async () => {
    const h = await setup();
    const md = agentCardMarkdown({ id: 'meta-only' }).replace('permissionsRef: invoice-review-permissions\n', '').replace('accessProfile: iam-managed', 'accessProfile: registered');
    const a = await registryService.registerAgent(h.ctx, md, 'owner');
    const c = await registryService.computeCoverage(h.ctx, a);
    expect(c).toMatchObject({ overall: 'unverified', model: { level: 'unverified' }, networkNonBypass: 'not_claimed' });
    expect(c.limitations[0]).toMatch(/^Registered profile/);
    await registryService.recordEvidence(h.ctx, 'meta-only', 'production', 'telemetry', 'run registration');
    expect((await registryService.computeCoverage(h.ctx, a)).overall).toBe('observed');
  });

  it('is integrated with simulated IAM, and managed only with real in-sync IAM and verified Bedrock logging', async () => {
    const { h, s } = await governed();
    await registryService.recordEvidence(h.ctx, s.agentId, 'production', 'model', 'permit');
    await registryService.recordEvidence(h.ctx, s.agentId, 'production', 'tool', 'tool call');
    const agent = await registryService.requireAgent(h.ctx, s.agentId);
    const simulated = await registryService.computeCoverage(h.ctx, agent);
    expect(simulated).toMatchObject({ overall: 'integrated', model: { level: 'integrated' }, tool: { level: 'integrated' } });
    expect(simulated.limitations).toContain('IAM verification ran against a simulated controller (local/demo); not evidence of AWS enforcement.');

    for (const stage of ['sandbox', 'production'] as const) {
      const iam = (await registryService.getIamState(h.ctx, s.agentId, stage))!;
      await h.ctx.store.put('registry', { ...iam, simulated: false });
    }
    const iamOnly = await registryService.computeCoverage(h.ctx, agent);
    expect(iamOnly).toMatchObject({ overall: 'integrated', model: { level: 'integrated' }, tool: { level: 'managed' } });
    expect(iamOnly.tool.evidence).toBe('tool call; IAM verified');
    await h.ctx.store.put('registry', { pk: 'INSTALLATION', sk: 'BEDROCK_LOGGING', verified: true, simulated: false });
    const managed = await registryService.computeCoverage(h.ctx, agent);
    expect(managed).toMatchObject({ overall: 'managed', model: { level: 'managed', evidence: 'permit; IAM and Bedrock invocation logging verified' } });
    expect(managed.limitations.some((l) => l.startsWith('Bedrock invocation logging not verified'))).toBe(false);

    const detail = await registryService.toDetail(h.ctx, agent);
    expect(detail).toMatchObject({ agentId: s.agentId, purpose: 'Review invoice data and prepare an exception summary.' });
    expect(detail.bindings.length).toBe(4);
    expect(detail).not.toHaveProperty('createdBy');
    expect(detail.lastRunAt).toBeUndefined();
  });
});

// ---------------- releases ----------------

describe('releases: versions', () => {
  it('validates new versions', async () => {
    const h = await setup();
    await registerAgent(h);
    const ok = { version: '1.0.0', artifactDigest: ARTIFACT_DIGEST, sourceCommit: 'abc1234' };
    const cases: Array<[Record<string, unknown>, RegExp]> = [
      [{ version: '-bad' }, /^version must be/],
      [{ version: 7 }, /^version must be/],
      [{ artifactDigest: 'ABC' }, /^artifactDigest must be/],
      [{ sourceCommit: 'xyz' }, /^sourceCommit must be/],
      [{ promptHash: 'nothex' }, /^promptHash must be/],
      [{ artifactUri: 'u'.repeat(1001) }, /artifactUri too long/],
    ];
    for (const [patch, msg] of cases) {
      const e = await errorOf(releaseService.createVersion(h.ctx, 'invoice-review', { ...ok, ...patch } as never, 'owner'));
      expect(e.code).toBe('validation_failed');
      expect(e.message).toMatch(msg);
    }
    expect(await errorOf(releaseService.createVersion(h.ctx, 'invoice-review', null as never, 'owner'))).toMatchObject({ code: 'validation_failed' });
    expect(await errorOf(releaseService.createVersion(h.ctx, 'ghost', ok, 'owner'))).toMatchObject({ code: 'not_found' });
    const v = await releaseService.createVersion(h.ctx, 'invoice-review', { ...ok, promptHash: ARTIFACT_DIGEST, artifactUri: 's3://bucket/key' }, 'owner');
    expect(v).toMatchObject({ state: 'draft', version: '1.0.0', modelRefs: ['demo-model'], artifact: { uri: 's3://bucket/key' }, revision: 1 });
    expect(await errorOf(releaseService.createVersion(h.ctx, 'invoice-review', ok, 'owner'))).toMatchObject({ code: 'conflict', message: 'version 1.0.0 already exists' });
    expect((await releaseService.findVersion(h.ctx, 'invoice-review', v.releaseId)).version).toBe('1.0.0');
    expect(await errorOf(releaseService.findVersion(h.ctx, 'invoice-review', 'rel_unknown'))).toMatchObject({ code: 'not_found', message: 'version not found' });
    await lifecycleService.suspendAgent(h.ctx, 'invoice-review', 'hold', 'cto');
    expect(await errorOf(releaseService.createVersion(h.ctx, 'invoice-review', { ...ok, version: '1.0.1' }, 'owner'))).toMatchObject({ message: 'agent is suspended' });
    // Test requests need a draft/tested version and a verified sandbox binding.
    expect(await errorOf(releaseService.requestTest(h.ctx, 'invoice-review', '1.0.0', 'owner'))).toMatchObject({ message: 'agent has no verified sandbox workload binding' });
    expect(await errorOf(releaseService.submitVersion(h.ctx, 'invoice-review', '1.0.0', 'owner'))).toMatchObject({ message: 'version has no accepted evaluation; a failed or missing evaluation prevents release' });
    expect((await releaseService.withdrawVersion(h.ctx, 'invoice-review', '1.0.0', 'owner')).state).toBe('withdrawn');
    expect(await errorOf(releaseService.withdrawVersion(h.ctx, 'invoice-review', '1.0.0', 'owner'))).toMatchObject({ message: 'version is withdrawn' });
    expect(await errorOf(releaseService.requestTest(h.ctx, 'invoice-review', '1.0.0', 'owner'))).toMatchObject({ message: 'version is withdrawn' });
  });

  it('summarises evaluations against the template acceptance criteria', () => {
    const template = { id: 't', version: 2, evaluatorVersion: 'e1', acceptance: { minPassRatePercent: 66, minCases: 3, requiredCaseIds: ['a'] }, cases: [{ id: 'a' }, { id: 'b' }, { id: 'c' }] };
    const base = { evaluationRunId: 'r', templateId: 't', templateVersion: 2, syntheticProvider: false };
    const pass = releaseService.summariseEvaluation(template, { ...base, results: [{ caseId: 'a', status: 'pass' }, { caseId: 'b', status: 'pass' }, { caseId: 'c', status: 'fail' }, { caseId: 'zzz', status: 'pass' }] }, 'now');
    expect(pass).toMatchObject({ passed: 2, failed: 1, unknown: 0, sampleSize: 3, passRatePercent: 66.66, accepted: true, evaluatorVersion: 'e1', syntheticProvider: false });
    const missingRequired = releaseService.summariseEvaluation(template, { ...base, results: [{ caseId: 'b', status: 'pass' }, { caseId: 'c', status: 'pass' }, { caseId: 'a', status: 'fail' }] }, 'now');
    expect(missingRequired.accepted).toBe(false);
    const withUnknown = releaseService.summariseEvaluation(template, { ...base, evaluatorVersion: 'e2', syntheticProvider: true, results: [{ caseId: 'a', status: 'pass' }, { caseId: 'b', status: 'pass' }, { caseId: 'c', status: 'unknown' }] }, 'now');
    expect(withUnknown).toMatchObject({ accepted: false, unknown: 1, evaluatorVersion: 'e2', syntheticProvider: true });
    const empty = releaseService.summariseEvaluation({ ...template, acceptance: { minPassRatePercent: 0, minCases: 0 } }, { ...base, results: [] }, 'now');
    expect(empty).toMatchObject({ passRatePercent: 0, sampleSize: 0, accepted: true });
  });
});

describe('releases: deployment identities and evaluations', () => {
  it('authenticates deployers by exact binding and role id', async () => {
    const { h, s, sandbox, production } = await governed();
    const stranger = workloadFromRoleArn('arn:aws:iam::111111111111:role/ci/stranger', 'AROASTRANGER0000001');
    expect(await errorOf(releaseService.requireDeployer(h.ctx, stranger, s.agentId))).toMatchObject({ code: 'unregistered_principal' });
    const workload = workloadFromRoleArn(s.prodRoleArn, s.prodRoleId);
    expect(await errorOf(releaseService.requireDeployer(h.ctx, workload, s.agentId))).toMatchObject({ code: 'unregistered_principal' });
    expect(await errorOf(releaseService.requireDeployer(h.ctx, sandbox, 'other-agent'))).toMatchObject({ code: 'unregistered_principal' });
    expect(await errorOf(releaseService.requireDeployer(h.ctx, { ...production, roleId: 'AROARECREATED000001' }, s.agentId))).toMatchObject({ code: 'principal_id_mismatch' });
    expect(await releaseService.requireDeployer(h.ctx, production, s.agentId)).toEqual({ stage: 'production' });
  });

  it('validates evaluation evidence and replays a known evaluation run', async () => {
    const { h, s, sandbox, production } = await governed();
    await releaseService.createVersion(h.ctx, s.agentId, { version: '2.0.0', artifactDigest: ARTIFACT_DIGEST, sourceCommit: 'abc1234' }, 'owner');
    const submit = (req: unknown, who = sandbox, v = '2.0.0') => releaseService.submitEvaluation(h.ctx, who, s.agentId, v, req as never);
    expect(await errorOf(submit(evalPass('e'), production))).toMatchObject({ code: 'forbidden', message: 'evaluation evidence must come from the sandbox deployment identity' });
    expect(await errorOf(submit({ ...evalPass('e'), evaluationRunId: 'bad id' }))).toMatchObject({ message: 'evaluationRunId required' });
    expect(await errorOf(submit({ ...evalPass('e'), results: 'x' }))).toMatchObject({ message: 'results must be an array of up to 1000 items' });
    expect(await errorOf(submit({ ...evalPass('e'), results: [{ caseId: 'a', status: 'maybe' }] }))).toMatchObject({ message: 'each result needs caseId and status pass|fail|unknown' });
    expect(await errorOf(submit({ ...evalPass('e'), templateId: 'other' }))).toMatchObject({ message: 'templateId must be the Agent Card evaluationRef (invoice-review-basic)' });
    expect(await errorOf(submit({ ...evalPass('e'), templateVersion: 9 }))).toMatchObject({ message: 'templateVersion must be 1' });
    expect(await errorOf(submit(evalPass('e'), sandbox, '1.0.0'))).toMatchObject({ code: 'conflict', message: 'evaluations cannot be added to a active version' });

    const failing = await submit({ ...evalPass('fail-1'), results: [{ caseId: 'schema-valid-summary', status: 'fail' }] });
    expect(failing).toMatchObject({ status: 201, body: { accepted: false } });
    expect((await releaseService.findVersion(h.ctx, s.agentId, '2.0.0')).state).toBe('draft');
    const passing = await submit(evalPass('pass-1'));
    expect(passing.body.accepted).toBe(true);
    expect((await releaseService.findVersion(h.ctx, s.agentId, '2.0.0')).state).toBe('tested');
    const replay = await submit({ ...evalPass('pass-1'), results: [] });
    expect(replay).toMatchObject({ status: 200, body: { accepted: true, evaluationRunId: 'pass-1' } });
  });
});

describe('releases: review, evidence, activation and rollback', () => {
  it('enforces the approval state machine and separation of duties', async () => {
    const { h, s, sandbox, cto, owner } = await governed();
    await releaseService.createVersion(h.ctx, s.agentId, { version: '2.0.0', artifactDigest: ARTIFACT_DIGEST, sourceCommit: 'abc1234' }, 'owner');
    expect(await errorOf(releaseService.approveVersion(h.ctx, cto, s.agentId, '2.0.0', { decision: 'maybe' as never }))).toMatchObject({ code: 'validation_failed' });
    expect(await errorOf(releaseService.approveVersion(h.ctx, cto, s.agentId, '2.0.0', { decision: 'approve' }))).toMatchObject({ code: 'conflict', message: 'version is draft' });
    await releaseService.requestTest(h.ctx, s.agentId, '2.0.0', 'owner');
    await releaseService.submitEvaluation(h.ctx, sandbox, s.agentId, '2.0.0', evalPass('e2'));
    const submitted = await releaseService.submitVersion(h.ctx, s.agentId, '2.0.0', 'owner');
    expect(submitted).toMatchObject({ state: 'submitted', submittedBy: 'owner' });
    expect(await errorOf(releaseService.submitVersion(h.ctx, s.agentId, '2.0.0', 'owner'))).toMatchObject({ message: 'version is submitted' });
    const self = await errorOf(releaseService.approveVersion(h.ctx, owner, s.agentId, '2.0.0', { decision: 'approve' }));
    expect(self).toMatchObject({ code: 'self_approval_forbidden', status: 403, message: 'submitter cannot approve their own release' });
    const tech = await errorOf(releaseService.approveVersion(h.ctx, await principal(h, 'techowner'), s.agentId, '2.0.0', { decision: 'approve' }));
    expect(tech.message).toBe('agent owners cannot approve production releases');
    const rejected = await releaseService.approveVersion(h.ctx, cto, s.agentId, '2.0.0', { decision: 'reject', comment: 'not yet' });
    expect(rejected).toMatchObject({ state: 'rejected', decision: { by: 'cto', decision: 'reject', comment: 'not yet' } });
    // The agent stays production_active because it has an active release.
    expect((await registryService.requireAgent(h.ctx, s.agentId)).state).toBe('production_active');
    expect(await errorOf(releaseService.withdrawVersion(h.ctx, s.agentId, '2.0.0', 'owner'))).toMatchObject({ message: 'version is rejected' });
  });

  it('records unverified deployment evidence and refuses activation without verification', async () => {
    const { h, s, sandbox, production, cto } = await governed();
    const digest = createHash('sha256').update('v2').digest('hex');
    await releaseService.createVersion(h.ctx, s.agentId, { version: '2.0.0', artifactDigest: digest, sourceCommit: 'abc1234' }, 'owner');
    const evidence = (req: Record<string, unknown>, who = production) => releaseService.submitDeploymentEvidence(h.ctx, who, s.agentId, '2.0.0', req as never);
    const good = { functionArn: FUNCTION_ARN, functionVersion: '2', codeSha256: releaseService.hexToBase64(digest) };
    expect(await errorOf(evidence(good, sandbox))).toMatchObject({ code: 'forbidden' });
    expect(await errorOf(evidence({ ...good, functionArn: `${FUNCTION_ARN}:2` }))).toMatchObject({ message: 'functionArn must be an unqualified Lambda function ARN' });
    expect(await errorOf(evidence({ ...good, functionVersion: '$LATEST' }))).toMatchObject({ message: 'functionVersion must be a published numeric version (not $LATEST)' });
    expect(await errorOf(evidence({ ...good, codeSha256: digest }))).toMatchObject({ message: 'codeSha256 must be base64 SHA-256 as reported by Lambda' });
    expect(await errorOf(evidence(good))).toMatchObject({ code: 'conflict', message: 'version is draft; only approved releases can be verified for activation' });
    expect(await errorOf(releaseService.activateVersion(h.ctx, cto, s.agentId, '2.0.0'))).toMatchObject({ message: 'version is draft' });

    await releaseService.requestTest(h.ctx, s.agentId, '2.0.0', 'owner');
    await releaseService.submitEvaluation(h.ctx, sandbox, s.agentId, '2.0.0', evalPass('e2'));
    await releaseService.submitVersion(h.ctx, s.agentId, '2.0.0', 'owner');
    await releaseService.approveVersion(h.ctx, cto, s.agentId, '2.0.0', { decision: 'approve' });

    const missing = await evidence(good);
    expect(missing).toMatchObject({ verified: false, verificationErrors: ['Lambda version not found'], verificationMethod: 'simulated' });
    h.ctx.deployments.register({ functionArn: FUNCTION_ARN, version: '2', codeSha256: releaseService.hexToBase64(ARTIFACT_DIGEST), roleArn: 'arn:aws:iam::111111111111:role/some-other-role' });
    const mismatched = await evidence({ ...good, codeSha256: releaseService.hexToBase64(ARTIFACT_DIGEST) });
    expect(mismatched.verificationErrors).toEqual([
      'reported code hash does not match the approved artifact digest',
      'observed Lambda code hash does not match the approved artifact digest',
      'Lambda execution role is not the bound production workload role',
    ]);
    expect(await errorOf(releaseService.activateVersion(h.ctx, cto, s.agentId, '2.0.0'))).toMatchObject({ message: 'deployment evidence has not been independently verified' });
    const noVerifier = await releaseService.submitDeploymentEvidence({ ...h.ctx, deployments: undefined }, production, s.agentId, '2.0.0', good);
    expect(noVerifier).toMatchObject({ verified: false, verificationErrors: ['deployment verifier unavailable'], verificationMethod: 'aws-lambda-getfunction' });
    // A simulated verifier never counts as AWS evidence in a customer installation.
    h.ctx.deployments.register({ functionArn: FUNCTION_ARN, version: '2', codeSha256: releaseService.hexToBase64(digest), roleArn: s.prodRoleArn });
    const customer = await releaseService.submitDeploymentEvidence({ ...h.ctx, installation: { ...h.ctx.installation, local: false } }, production, s.agentId, '2.0.0', good);
    expect(customer.verificationErrors).toEqual(['simulated verifier cannot verify AWS deployments']);
    const verified = await evidence(good);
    expect(verified).toMatchObject({ verified: true, verificationErrors: [], observedRoleArn: s.prodRoleArn });

    await lifecycleService.suspendAgent(h.ctx, s.agentId, 'hold', 'cto');
    expect(await errorOf(releaseService.activateVersion(h.ctx, cto, s.agentId, '2.0.0'))).toMatchObject({ message: 'agent is suspended' });
    expect(await errorOf(releaseService.deployManifest(h.ctx, production, s.agentId, '2.0.0'))).toMatchObject({ message: 'agent is suspended' });
  });

  it('supersedes the previous release on activation and authorises rollback after revalidation', async () => {
    const { h, s, production, cto, owner } = await governed();
    const v2 = await shipVersion(h, s, '2.0.0', 'artifact v2');
    expect(v2).toMatchObject({ state: 'active', activeFrom: '2026-12-02T10:00:00.000Z' });
    const v1 = await releaseService.findVersion(h.ctx, s.agentId, '1.0.0');
    expect(v1.state).toBe('superseded');
    expect(await registryService.requireAgent(h.ctx, s.agentId)).toMatchObject({ activeReleaseId: v2.releaseId, activeVersion: '2.0.0', state: 'production_active' });
    expect((await registryService.activeWorkloadBinding(h.ctx, s.agentId, 'production'))!.releaseId).toBe(v2.releaseId);

    expect(await errorOf(releaseService.authoriseRollback(h.ctx, cto, s.agentId, '2.0.0'))).toMatchObject({ message: 'only superseded, previously approved releases can be rolled back to' });
    expect(await errorOf(releaseService.authoriseRollback(h.ctx, owner, s.agentId, '1.0.0'))).toMatchObject({ code: 'self_approval_forbidden' });
    const rb = await releaseService.authoriseRollback(h.ctx, cto, s.agentId, '1.0.0', 'v2 regression');
    expect(rb).toMatchObject({ state: 'approved', rollbackOf: v2.releaseId, deployment: undefined, decision: { by: 'cto', decision: 'approve', comment: 'rollback authorised: v2 regression' } });
    // The production pipeline can fetch the manifest for an approved rollback; withdrawing it is still possible.
    const manifest = await releaseService.deployManifest(h.ctx, production, s.agentId, '1.0.0');
    expect(manifest).toMatchObject({ releaseId: v1.releaseId, targetStage: 'production', approvedBy: 'cto' });
    expect((await releaseService.withdrawVersion(h.ctx, s.agentId, '1.0.0', 'owner')).state).toBe('withdrawn');
    expect(await errorOf(releaseService.withdrawVersion(h.ctx, s.agentId, '2.0.0', 'owner'))).toMatchObject({ message: 'version is active' });
  });

  it('refuses production manifests for unapproved releases and sandbox manifests for released ones', async () => {
    const { h, s, sandbox, production } = await governed();
    await releaseService.createVersion(h.ctx, s.agentId, { version: '2.0.0', artifactDigest: ARTIFACT_DIGEST, sourceCommit: 'abc1234' }, 'owner');
    expect(await errorOf(releaseService.deployManifest(h.ctx, production, s.agentId, '2.0.0'))).toMatchObject({ message: 'release is not approved for production' });
    expect((await releaseService.deployManifest(h.ctx, sandbox, s.agentId, '2.0.0')).targetStage).toBe('sandbox');
    expect(await errorOf(releaseService.deployManifest(h.ctx, sandbox, s.agentId, '1.0.0'))).toMatchObject({ message: 'release is active' });
  });

  it('fails revalidation when a referenced model is disabled', async () => {
    const { h, s, cto } = await governed();
    const v1 = await releaseService.findVersion(h.ctx, s.agentId, '1.0.0');
    await h.ctx.store.put('registry', { ...v1, state: 'superseded', modelRefs: ['retired-model'], toolRefs: ['retired-tool'], revision: v1.revision + 1 });
    const e = await errorOf(releaseService.authoriseRollback(h.ctx, cto, s.agentId, '1.0.0'));
    expect(e).toMatchObject({ code: 'validation_failed', message: 'release failed revalidation against current configuration' });
    expect(e.details.issues.map((i: { message: string }) => i.message)).toEqual(['model retired-model no longer in catalogue', 'tool retired-tool no longer in catalogue']);
  });

  it('reports concurrent version changes as conflicts', async () => {
    const { h, s } = await governed();
    await releaseService.createVersion(h.ctx, s.agentId, { version: '2.0.0', artifactDigest: ARTIFACT_DIGEST, sourceCommit: 'abc1234' }, 'owner');
    failNext(h.ctx.store, 'put', 1, ([table, item]) => table === 'registry' && String((item as { sk: string }).sk).startsWith('VERSION#'));
    expect(await errorOf(releaseService.withdrawVersion(h.ctx, s.agentId, '2.0.0', 'owner'))).toMatchObject({ code: 'conflict', message: 'version changed concurrently' });
  });
});

// ---------------- permissions ----------------

describe('permissions', () => {
  it('validates apply requests', async () => {
    const h = await setup();
    await registerAgent(h);
    expect(await errorOf(permissionService.applyPermissions(h.ctx, 'invoice-review', { stage: 'staging' as never, mode: 'create' }, 'admin'))).toMatchObject({ message: 'stage must be sandbox or production' });
    expect(await errorOf(permissionService.applyPermissions(h.ctx, 'invoice-review', { stage: 'sandbox', mode: 'replace' as never }, 'admin'))).toMatchObject({ message: 'mode must be create or adopt' });
    expect(await errorOf(permissionService.applyPermissions({ ...h.ctx, iam: undefined }, 'invoice-review', { stage: 'sandbox', mode: 'create' }, 'admin'))).toMatchObject({ code: 'dependency_unavailable' });
    expect(await errorOf(permissionService.reconcile({ ...h.ctx, iam: undefined }, 'invoice-review', 'admin'))).toMatchObject({ code: 'dependency_unavailable' });
    expect(await errorOf(permissionService.applyPermissions(h.ctx, 'invoice-review', { stage: 'sandbox', mode: 'adopt' }, 'admin'))).toMatchObject({ message: 'roleArn is required to adopt an existing role' });
    expect(await errorOf(permissionService.applyPermissions(h.ctx, 'ghost', { stage: 'sandbox', mode: 'create' }, 'admin'))).toMatchObject({ code: 'not_found' });
    await lifecycleService.retireAgent(h.ctx, 'invoice-review', 'cto');
    expect(await errorOf(permissionService.applyPermissions(h.ctx, 'invoice-review', { stage: 'sandbox', mode: 'create' }, 'admin'))).toMatchObject({ message: 'agent is retired' });
  });

  it('creates an in-sync role and active binding, re-applies idempotently, and reports not-configured stages', async () => {
    const h = await setup();
    await registerAgent(h);
    const r = await permissionService.applyPermissions(h.ctx, 'invoice-review', { stage: 'sandbox', mode: 'create' }, 'admin');
    expect(r.drift).toMatchObject({ status: 'in_sync', critical: false });
    expect(r.binding).toMatchObject({ status: 'active', kind: 'workload', stage: 'sandbox' });
    const again = await permissionService.applyPermissions(h.ctx, 'invoice-review', { stage: 'sandbox', mode: 'create' }, 'admin');
    expect(again.binding).toMatchObject({ bindingId: r.binding.bindingId, status: 'active' });
    expect(again.state).toMatchObject({ revision: 2, simulated: true });
    const view = await permissionService.getPermissionsView(h.ctx, 'invoice-review');
    expect(view.sandbox).toMatchObject({ desiredMatchesApplied: true });
    expect(view.production).toMatchObject({ observed: null, binding: null, desiredMatchesApplied: false });
    const rec = await permissionService.reconcile(h.ctx, 'invoice-review', 'system');
    expect(rec.production).toEqual({ status: 'not_configured' });
    expect(rec.sandbox).toMatchObject({ status: 'in_sync' });
  });

  it('detects tampering on reconcile, blocks resume, and marks failed observations unverified', async () => {
    const h = await setup();
    const a = await registerAgent(h);
    const r = await permissionService.applyPermissions(h.ctx, 'invoice-review', { stage: 'production', mode: 'create' }, 'admin');
    const roleName = (r.state as { roleName: string }).roleName;
    h.ctx.iam.tamper(roleName, (role) => (role.boundaryArn = null));
    const rec = await permissionService.reconcile(h.ctx, 'invoice-review', 'admin');
    expect(rec.production).toMatchObject({ critical: true });
    await lifecycleService.suspendAgent(h.ctx, 'invoice-review', 'drift', 'cto');
    expect(await errorOf(lifecycleService.resumeAgent(h.ctx, 'invoice-review', 'cto'))).toMatchObject({ message: 'cannot resume: critical IAM drift on production role; reconcile first' });

    const failing = { ...h.ctx, iam: { simulated: true, apply: h.ctx.iam.apply.bind(h.ctx.iam), observe: async () => { throw new Error('throttled'); } } };
    const unverified = await permissionService.reconcile(failing, 'invoice-review', 'system');
    expect(unverified.production).toMatchObject({ status: 'unverified', critical: true, findings: [{ code: 'observation_incomplete', detail: 'throttled' }] });
    void a;
  });

  it('adopts an existing customer role for verification only, and refuses a second role for the stage', async () => {
    const h = await setup();
    await registerAgent(h);
    const customerRole = h.ctx.iam.createCustomerRole('customer-owned', '/apps/');
    const r = await permissionService.applyPermissions(h.ctx, 'invoice-review', { stage: 'sandbox', mode: 'adopt', roleArn: customerRole }, 'admin');
    expect(r.state).toMatchObject({ adopted: true, roleArn: customerRole, roleName: 'customer-owned' });
    expect(r.drift.critical).toBe(true);
    expect(r.binding).toMatchObject({ status: 'pending_verification', roleArn: customerRole });
    const other = h.ctx.iam.createCustomerRole('another-role', '/apps/');
    expect(await errorOf(permissionService.applyPermissions(h.ctx, 'invoice-review', { stage: 'sandbox', mode: 'adopt', roleArn: other }, 'admin'))).toMatchObject({
      message: 'a different role is bound to this stage; revoke it first',
    });
  });

  it('reports an inactive permissions document in the view and on reconcile', async () => {
    const h = await setup();
    await registerAgent(h);
    await permissionService.applyPermissions(h.ctx, 'invoice-review', { stage: 'sandbox', mode: 'create' }, 'admin');
    // Point the card at a permissions document that is not active.
    const md = agentCardMarkdown().replace('permissionsRef: invoice-review-permissions', 'permissionsRef: missing-permissions');
    const agent = await registryService.requireAgent(h.ctx, 'invoice-review');
    const { uploadRevision } = await import('../src/services/config');
    const { meta } = await uploadRevision(h.ctx, md, 'owner', { expectedDocId: 'agent-card.invoice-review', allowAgentCard: true });
    await h.ctx.store.put('registry', { ...agent, cardRevision: meta.revision, cardHash: meta.hash, revision: agent.revision + 1 });
    expect(await errorOf(permissionService.compileDesired(h.ctx, 'invoice-review', 'sandbox'))).toMatchObject({ message: 'permissions document missing-permissions is not active' });
    const view = await permissionService.getPermissionsView(h.ctx, 'invoice-review');
    expect(view.sandbox).toMatchObject({ desired: { error: { code: 'validation_failed' } }, desiredMatchesApplied: false });
    const rec = await permissionService.reconcile(h.ctx, 'invoice-review', 'admin');
    expect(rec.sandbox).toEqual({ status: 'unverified', error: 'permissions document missing-permissions is not active' });
  });
});
