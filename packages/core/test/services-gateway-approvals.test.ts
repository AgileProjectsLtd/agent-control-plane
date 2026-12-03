// SPDX-License-Identifier: Apache-2.0
// Direct tests of workload resolution, the tool gateway decision path and human approvals.
import { describe, expect, it } from 'vitest';
import { workloadFromRoleArn, type Harness } from '../../../scripts/local/harness';
import { externalAgentRun, governedReleaseScenario } from '../../../scripts/local/scenario';
import type { ModelEntry } from '../src/services/gateway';
import * as gatewayService from '../src/services/gateway';
import * as approvalService from '../src/services/approvals';
import * as runService from '../src/services/runs';
import * as registryService from '../src/services/registry';
import * as lifecycleService from '../src/services/lifecycle';
import { loadActiveConfig } from '../src/services/config';
import { eligibleRelease, resolveWorkload, getVersion } from '../src/services/workload';
import type { HumanPrincipal } from '../src/rbac';
import { editDoc, errorOf, principal, setup, testClock } from './service-fixtures';

async function governed(opts: { queue?: boolean } = {}) {
  const clock = testClock('2026-12-02T10:00:00.000Z');
  const h = await setup({ clock });
  const published: Array<{ q: string; id: string }> = [];
  if (opts.queue) h.ctx.queue = { publish: async (q, msg) => void published.push({ q, id: msg.id }) };
  const s = await governedReleaseScenario(h);
  const prod = workloadFromRoleArn(s.prodRoleArn, s.prodRoleId);
  const sbx = workloadFromRoleArn(s.sandboxRoleArn, s.sandboxRoleId);
  return { h, clock, s, prod, sbx, published };
}

const startRun = async (h: Harness, p: ReturnType<typeof workloadFromRoleArn>, key = 'r') => (await runService.startRun(h.ctx, p, { idempotencyKey: key })).body.runId;

// ---------------- workload resolution ----------------

describe('workload resolution', () => {
  it('denies unknown partitions, non-workload and revoked/unverified bindings', async () => {
    const { h, s, prod } = await governed();
    expect(await errorOf(resolveWorkload(h.ctx, { ...prod, partition: 'aws-cn' }))).toMatchObject({ code: 'unregistered_principal', status: 403 });
    const deployer = workloadFromRoleArn('arn:aws:iam::111111111111:role/ci/invoice-review-prod-deployer');
    expect(await errorOf(resolveWorkload(h.ctx, deployer))).toMatchObject({ code: 'unregistered_principal' });
    const binding = (await registryService.activeWorkloadBinding(h.ctx, s.agentId, 'production'))!;
    const pending = await registryService.updateBinding(h.ctx, binding, { status: 'pending_verification' });
    expect(await errorOf(resolveWorkload(h.ctx, prod))).toMatchObject({ code: 'binding_unverified' });
    await registryService.updateBinding(h.ctx, pending, { status: 'revoked' });
    expect(await errorOf(resolveWorkload(h.ctx, prod))).toMatchObject({ code: 'binding_revoked' });
    const audits = h.ctx.store.dump().audit!.filter((a) => a.action === 'workload.authenticate');
    expect(audits.map((a) => a.reason)).toEqual(['unregistered_principal', 'unregistered_principal', 'binding_unverified', 'binding_revoked']);
  });

  it('requires the caller principal id outside local mode, and an existing agent', async () => {
    const { h, s, prod } = await governed();
    const customer = { ...h.ctx, installation: { ...h.ctx.installation, local: false } };
    expect(await errorOf(resolveWorkload(customer, { ...prod, roleId: undefined }))).toMatchObject({ code: 'principal_id_mismatch', message: 'caller principal id unavailable' });
    expect((await resolveWorkload(h.ctx, { ...prod, roleId: undefined })).stage).toBe('production');
    await h.ctx.store.delete('registry', `AGENT#${s.agentId}`, 'META');
    expect(await errorOf(resolveWorkload(h.ctx, prod))).toMatchObject({ code: 'unregistered_principal', message: 'agent not found' });
  });

  it('blocks managed agents with critical IAM drift', async () => {
    const { h, s, prod } = await governed();
    const iam = (await registryService.getIamState(h.ctx, s.agentId, 'production'))!;
    await h.ctx.store.put('registry', { ...iam, drift: { status: 'drifted', critical: true, findings: [] } });
    expect(await errorOf(resolveWorkload(h.ctx, prod))).toMatchObject({ code: 'critical_iam_drift' });
  });

  it('resolves only the eligible release for the stage', async () => {
    const { h, s, prod, sbx } = await governed();
    const w = await resolveWorkload(h.ctx, prod);
    expect((await eligibleRelease(h.ctx, w)).releaseId).toBe(s.releaseId);
    expect(await errorOf(eligibleRelease(h.ctx, { ...w, binding: { ...w.binding, releaseId: 'rel_other' } }))).toMatchObject({ code: 'release_not_active', message: 'production binding is not verified for the active release' });
    expect(await errorOf(eligibleRelease(h.ctx, { ...w, agent: { ...w.agent, activeReleaseId: undefined } }))).toMatchObject({ code: 'no_eligible_release', message: 'no eligible production release for this agent' });
    const missing = 'rel_missing';
    expect(await errorOf(eligibleRelease(h.ctx, { ...w, agent: { ...w.agent, activeReleaseId: missing }, binding: { ...w.binding, releaseId: missing } }))).toMatchObject({ code: 'no_eligible_release', message: 'release not found' });
    const ws = await resolveWorkload(h.ctx, sbx);
    expect((await eligibleRelease(h.ctx, ws)).releaseId).toBe(s.releaseId);
    const v = (await getVersion(h.ctx, s.agentId, s.releaseId))!;
    await h.ctx.store.put('registry', { ...v, state: 'withdrawn' });
    expect(await errorOf(eligibleRelease(h.ctx, ws))).toMatchObject({ code: 'release_not_active', message: 'release 1.0.0 is withdrawn' });
  });
});

// ---------------- gateway ----------------

describe('gateway: model approval and cost helpers', () => {
  const model = (patch: Partial<ModelEntry> = {}): ModelEntry =>
    ({ id: 'm', provider: 'aws-bedrock', modelId: 'vendor.model-v1', enabled: true, pricing: { inputMicroUsdPerMillionTokens: 1_000_000, outputMicroUsdPerMillionTokens: 2_000_000 }, ...patch }) as ModelEntry;

  it('approves models only when enabled, priced, preflighted and allowed by inference mode and budgets', async () => {
    const { h } = await governed();
    const demo = await loadActiveConfig(h.ctx);
    const live = { ...demo, deployment: { ...demo.deployment, inferenceMode: 'live' as const } };
    const confirmed = { ...live, budgets: { ...live.budgets, confirmedByAdministrator: true } };
    expect(await gatewayService.modelApproval(h.ctx, demo, model({ enabled: false }))).toMatchObject({ approved: false, reason: 'model_disabled' });
    expect(await gatewayService.modelApproval(h.ctx, demo, model({ provider: 'synthetic-demo' }))).toEqual({ approved: true });
    expect(await gatewayService.modelApproval(h.ctx, live, model({ provider: 'synthetic-demo' }))).toMatchObject({ reason: 'model_not_approved' });
    expect(await gatewayService.modelApproval(h.ctx, demo, model())).toMatchObject({ reason: 'model_not_approved', message: 'live inference is not enabled (deployment inferenceMode is demo)' });
    expect(await gatewayService.modelApproval(h.ctx, live, model())).toMatchObject({ reason: 'model_not_approved', message: 'budgets must be confirmed by an administrator before live inference' });
    expect(await gatewayService.modelApproval(h.ctx, confirmed, model({ pricing: { inputMicroUsdPerMillionTokens: null, outputMicroUsdPerMillionTokens: 1 } as never }))).toMatchObject({ reason: 'price_unknown' });
    expect(await gatewayService.modelApproval(h.ctx, confirmed, model())).toMatchObject({ reason: 'model_preflight_missing' });
    await h.ctx.store.put('registry', { pk: 'MODEL#m', sk: 'PREFLIGHT', ok: true, modelId: 'vendor.model-v0' });
    expect(await gatewayService.modelApproval(h.ctx, confirmed, model())).toMatchObject({ reason: 'model_preflight_missing' });
    await h.ctx.store.put('registry', { pk: 'MODEL#m', sk: 'PREFLIGHT', ok: true, modelId: 'vendor.model-v1', inferenceProfileArn: 'arn:x' });
    expect(await gatewayService.modelApproval(h.ctx, confirmed, model())).toMatchObject({ reason: 'model_preflight_missing' });
    await h.ctx.store.put('registry', { pk: 'MODEL#m', sk: 'PREFLIGHT', ok: true, modelId: 'vendor.model-v1' });
    expect(await gatewayService.modelApproval(h.ctx, confirmed, model())).toEqual({ approved: true });
  });

  it('estimates worst-case and actual costs, flagging unknown rates as incomplete', () => {
    const priced = model({ pricing: { inputMicroUsdPerMillionTokens: 1_000_000, outputMicroUsdPerMillionTokens: 2_000_000, cacheReadMicroUsdPerMillionTokens: 500_000 } as never });
    expect(gatewayService.estimateCost(priced, 1000, 500)).toBe(2000);
    expect(gatewayService.estimateCost(model({ pricing: { inputMicroUsdPerMillionTokens: 1, outputMicroUsdPerMillionTokens: null } as never }), 1, 1)).toBeNull();
    expect(gatewayService.actualCost(priced, { inputTokens: 1000, outputTokens: 500, cacheReadTokens: 2000, cacheWriteTokens: 0 } as never)).toEqual({ cost: 3000, incomplete: false });
    expect(gatewayService.actualCost(priced, { inputTokens: 1000, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 10 } as never)).toEqual({ cost: 1000, incomplete: true });
  });
});

describe('gateway: tool invocation', () => {
  it('validates the tool id, input and run state', async () => {
    const { h, prod } = await governed();
    const runId = await startRun(h, prod);
    expect(await errorOf(gatewayService.invokeTool(h.ctx, prod, runId, 'Bad_Tool', { input: {}, idempotencyKey: 'k' }))).toMatchObject({ code: 'unsupported_tool', status: 404 });
    expect(await errorOf(gatewayService.invokeTool(h.ctx, prod, runId, 'draft-email', { input: [] as never, idempotencyKey: 'k' }))).toMatchObject({ message: 'input must be an object' });
    expect(await errorOf(gatewayService.invokeTool(h.ctx, prod, runId, 'draft-email', { input: {}, idempotencyKey: '' }))).toMatchObject({ code: 'validation_failed' });
    await runService.completeRun(h.ctx, prod, runId, { technicalStatus: 'succeeded' });
    expect(await errorOf(gatewayService.invokeTool(h.ctx, prod, runId, 'draft-email', { input: {}, idempotencyKey: 'k' }))).toMatchObject({ code: 'run_not_running', status: 409, message: 'run is succeeded' });
  });

  it('denies unknown, ungranted and stage-restricted tools and disallowed resources, counting blocked actions', async () => {
    const { h, prod, sbx } = await governed();
    await editDoc(h, 'tools', (md) =>
      md
        .replace('tools:\n', 'tools:\n  - id: extra-draft\n    name: Extra draft\n    adapter: draft-outbox\n    adapterVersion: 1\n    capability: draft_write\n    inputSchemaRef: draft-input\n    timeoutMs: 2000\n    risk: low\n    stages: [sandbox, production]\n    enabled: true\n    idempotent: true\n')
        .replace(/(id: draft-email[\s\S]*?stages: )\[sandbox, production\]/, '$1[production]'),
    );
    const runId = await startRun(h, prod);
    const call = (toolId: string, input: Record<string, unknown>, key: string, p = prod, run = runId) => gatewayService.invokeTool(h.ctx, p, run, toolId, { input, idempotencyKey: key });
    expect(await errorOf(call('no-such-tool', {}, 'k1'))).toMatchObject({ code: 'unsupported_tool', status: 404 });
    expect(await errorOf(call('extra-draft', { recipient: 'a@example.org', subject: 's', body: 'b' }, 'k2'))).toMatchObject({ code: 'tool_not_granted', status: 403 });
    expect(await errorOf(call('fixture-invoices', { resourceId: 'inv-9999' }, 'k3'))).toMatchObject({ code: 'resource_not_allowed' });
    expect(await errorOf(call('fixture-invoices', { wrong: 1 }, 'k4'))).toMatchObject({ code: 'invalid_tool_input', status: 422 });
    const sbxRun = await startRun(h, sbx, 's');
    expect(await errorOf(call('draft-email', { recipient: 'a@example.org', subject: 's', body: 'b' }, 'k5', sbx, sbxRun))).toMatchObject({ code: 'tool_unavailable_in_stage' });
    const run = (await runService.getRun(h.ctx, runId))!;
    expect(run.blockedActions).toBe(3);
    // A denial is replayed for the same key without a second blocked action.
    expect((await gatewayService.invokeTool(h.ctx, prod, runId, 'extra-draft', { input: { recipient: 'a@example.org', subject: 's', body: 'b' }, idempotencyKey: 'k2' })).status).toBe(403);
    expect((await runService.getRun(h.ctx, runId))!.blockedActions).toBe(3);
  });

  it('enforces the per-run tool call limit', async () => {
    const { h, prod } = await governed();
    await editDoc(h, 'budgets', (md) => md.replace('maxToolCalls: 20', 'maxToolCalls: 1'));
    const runId = await startRun(h, prod);
    const ok = await gatewayService.invokeTool(h.ctx, prod, runId, 'fixture-invoices', { input: { resourceId: 'inv-1001' }, idempotencyKey: 'a' });
    expect(ok).toMatchObject({ status: 200, body: { status: 'succeeded' } });
    expect(await errorOf(gatewayService.invokeTool(h.ctx, prod, runId, 'fixture-invoices', { input: { resourceId: 'inv-1002' }, idempotencyKey: 'b' }))).toMatchObject({ code: 'run_limit_exceeded', status: 403 });
  });

  it('reports a failed tool execution and refuses a run registered under a superseded release', async () => {
    const { h, s, prod } = await governed();
    await editDoc(h, 'tools', (md) => md.replace('allowedResourceIds: [inv-1001, inv-1002, inv-1003]', 'allowedResourceIds: [inv-1001, inv-1002, inv-1003, inv-9999]'));
    const runId = await startRun(h, prod);
    const e = await errorOf(gatewayService.invokeTool(h.ctx, prod, runId, 'fixture-invoices', { input: { resourceId: 'inv-9999' }, idempotencyKey: 'x' }));
    expect(e).toMatchObject({ code: 'not_found', status: 502, message: 'tool execution failed' });
    const action = await gatewayService.getActionForWorkload(h.ctx, prod, runId, e.details.actionId);
    expect(action).toMatchObject({ status: 'failed', reason: 'not_found', target: 'fixture-invoices' });
    expect(action).not.toHaveProperty('idempotencyKey');

    const run = (await runService.getRun(h.ctx, runId))!;
    await h.ctx.store.put('runs', { ...run, releaseId: 'rel_previous', revision: run.revision + 1 });
    expect(await errorOf(gatewayService.prepare(h.ctx, prod, runId))).toMatchObject({ code: 'release_not_active', message: 'run was registered under a release that is no longer eligible' });
    void s;
  });

  it('dispatchTool records success, definitive failure and ambiguous outcomes', async () => {
    const { h, prod } = await governed();
    const runId = await startRun(h, prod);
    const ok = await gatewayService.invokeTool(h.ctx, prod, runId, 'fixture-invoices', { input: { resourceId: 'inv-1001' }, idempotencyKey: 'a' });
    const actionId = (ok.body as { actionId: string }).actionId;
    const config = await loadActiveConfig(h.ctx);
    const fixture = config.tools.tools.find((t) => t.id === 'fixture-invoices')!;
    const meta = { runId, actionId, stage: 'production', sesEnabled: true, idempotencyKey: 'x' };
    expect(await gatewayService.dispatchTool(h.ctx, fixture, { resourceId: 'inv-0' }, meta)).toEqual({ status: 'failed', reason: 'not_found' });
    const ses = { ...fixture, id: 'real-email', adapter: 'ses-email' as const, sender: 'noreply@example.org' };
    h.ctx.email.failNext = true;
    expect(await gatewayService.dispatchTool(h.ctx, ses, { recipient: 'a@example.org', subject: 's', body: 'b' }, meta)).toEqual({ status: 'outcome_unknown', reason: 'outcome_unknown' });
    expect(await h.ctx.store.get('runs', `RUN#${runId}`, `ACTION#${actionId}`)).toMatchObject({ status: 'outcome_unknown', reason: 'outcome_unknown' });
    expect(h.ctx.store.dump().audit!.some((a) => a.action === 'tool.outcome_unknown')).toBe(true);
    expect(await errorOf(gatewayService.updateAction(h.ctx, runId, 'act_missing', (a) => a))).toMatchObject({ code: 'not_found', message: 'action not found' });
  });

  it('getActionForWorkload scopes to the caller and still serves suspended agents', async () => {
    const { h, s, prod, sbx } = await governed();
    const run = await externalAgentRun(h, s.prodRoleArn, s.prodRoleId, 'k');
    expect(await errorOf(gatewayService.getActionForWorkload(h.ctx, prod, 'run_00000000000000000000000000', 'act_x'))).toMatchObject({ code: 'not_found' });
    expect(await errorOf(gatewayService.getActionForWorkload(h.ctx, sbx, run.runId, run.approvalActionId!))).toMatchObject({ code: 'not_found' });
    expect(await errorOf(gatewayService.getActionForWorkload(h.ctx, prod, run.runId, 'act_missing'))).toMatchObject({ code: 'not_found', message: 'action not found' });
    await lifecycleService.suspendAgent(h.ctx, s.agentId, 'hold', 'cto');
    const a = await gatewayService.getActionForWorkload(h.ctx, prod, run.runId, run.approvalActionId!);
    expect(a).toMatchObject({ status: 'cancelled', reason: 'agent_suspended' });
    await lifecycleService.retireAgent(h.ctx, s.agentId, 'cto');
    expect(await errorOf(gatewayService.getActionForWorkload(h.ctx, prod, run.runId, run.approvalActionId!))).toMatchObject({ code: 'agent_retired' });
  });
});

// ---------------- approvals ----------------

async function pendingApproval(opts: { queue?: boolean } = {}) {
  const g = await governed(opts);
  const run = await externalAgentRun(g.h, g.s.prodRoleArn, g.s.prodRoleId, 'k');
  const approver = await principal(g.h, 'approver');
  const a = (await approvalService.getApprovalItem(g.h.ctx, run.approvalId!))!;
  return { ...g, run, approver, a };
}

describe('approvals: decisions', () => {
  it('validates the decision body and visibility', async () => {
    const { h, approver, a } = await pendingApproval();
    const decide = (body: unknown, p: HumanPrincipal = approver, id = a.approvalId) => approvalService.decide(h.ctx, p, id, body as never);
    expect(await errorOf(decide({ decision: 'maybe', payloadHash: a.payloadHash }))).toMatchObject({ message: 'decision must be approve or reject' });
    expect(await errorOf(decide({ decision: 'approve' }))).toMatchObject({ message: 'payloadHash of the reviewed action is required' });
    expect(await errorOf(decide({ decision: 'approve', payloadHash: a.payloadHash, comment: 'c'.repeat(2001) }))).toMatchObject({ message: 'comment must be a string up to 2000 characters' });
    expect(await errorOf(decide({ decision: 'approve', payloadHash: a.payloadHash, comment: 5 }))).toMatchObject({ code: 'validation_failed' });
    expect(await errorOf(decide({ decision: 'approve', payloadHash: a.payloadHash }, approver, 'apr_bad'))).toMatchObject({ code: 'not_found' });
    expect(await errorOf(decide({ decision: 'approve', payloadHash: a.payloadHash }, await principal(h, 'ceo')))).toMatchObject({ code: 'not_found' });
    // Can view (compliance reader) but not decide.
    const reader: HumanPrincipal = { kind: 'human', userId: 'reader', groups: [], roles: ['compliance'], permissions: new Set(['approvals.read']), grants: [{ role: 'compliance', permissions: new Set(['approvals.read']), businessUnits: '*', ownedAgentsOnly: false }] };
    expect(approvalService.canView(reader, a)).toBe(true);
    expect(await errorOf(decide({ decision: 'approve', payloadHash: a.payloadHash }, reader))).toMatchObject({ code: 'forbidden', status: 403 });
    const listed = await approvalService.listApprovals(h.ctx, reader, { limit: 10 });
    expect(listed).toHaveLength(1);
    expect(listed[0]).toHaveProperty('payload'); // compliance sees payloads
  });

  it('cancels instead of approving when authority has changed', async () => {
    const { h, approver, a, run } = await pendingApproval();
    await editDoc(h, 'tools', (md) => md.replace(/(id: simulated-email[\s\S]*?enabled: )true/, '$1false'));
    const e = await errorOf(approvalService.decide(h.ctx, approver, a.approvalId, { decision: 'approve', payloadHash: a.payloadHash }));
    expect(e).toMatchObject({ code: 'tool_not_approved', status: 409 });
    expect(await approvalService.getApprovalItem(h.ctx, a.approvalId)).toMatchObject({ state: 'cancelled', decision: { decision: 'reject', comment: 'auto-cancelled: tool_not_approved' } });
    expect(await h.ctx.store.get('runs', `RUN#${run.runId}`, `ACTION#${run.approvalActionId}`)).toMatchObject({ status: 'cancelled', reason: 'tool_not_approved' });
  });

  it('rejects and records the action as rejected', async () => {
    const { h, approver, a, run } = await pendingApproval();
    const r = await approvalService.decide(h.ctx, approver, a.approvalId, { decision: 'reject', payloadHash: a.payloadHash, comment: 'no' });
    expect(r).toMatchObject({ state: 'rejected', decision: { by: 'approver', decision: 'reject', comment: 'no' } });
    expect(await h.ctx.store.get('runs', `RUN#${run.runId}`, `ACTION#${run.approvalActionId}`)).toMatchObject({ status: 'rejected', reason: 'policy_denied' });
    const closed = await approvalService.listApprovals(h.ctx, approver, { state: 'rejected', limit: 10 });
    expect(closed.map((x) => x.approvalId)).toEqual([a.approvalId]);
    expect(await approvalService.listApprovals(h.ctx, approver, { state: 'pending', limit: 10 })).toEqual([]);
  });
});

describe('approvals: recheck authority', () => {
  it('reports each reason current authority no longer holds', async () => {
    const { h, s, a } = await pendingApproval();
    expect(await approvalService.recheckAuthority(h.ctx, a)).toEqual({ ok: true });
    expect(await approvalService.recheckAuthority(h.ctx, { ...a, payload: { ...a.payload, body: 'changed' } })).toEqual({ ok: false, reason: 'approval_payload_mismatch' });
    expect(await approvalService.recheckAuthority(h.ctx, { ...a, adapterVersion: 2 })).toEqual({ ok: false, reason: 'tool_not_approved' });
    expect(await approvalService.recheckAuthority(h.ctx, { ...a, releaseId: 'rel_other' })).toEqual({ ok: false, reason: 'release_not_active' });
    expect(await approvalService.recheckAuthority(h.ctx, { ...a, stage: 'sandbox' })).toEqual({ ok: true });
    expect(await approvalService.recheckAuthority(h.ctx, { ...a, agentId: 'ghost' })).toEqual({ ok: false, reason: 'agent_retired' });
    void s;
  });
});

describe('approvals: dispatch and maintenance', () => {
  it('dispatches once through the queue and skips duplicates', async () => {
    const { h, approver, a, run, published } = await pendingApproval({ queue: true });
    expect(await approvalService.dispatchApproval(h.ctx, a.approvalId)).toBe('skipped'); // still pending
    await approvalService.decide(h.ctx, approver, a.approvalId, { decision: 'approve', payloadHash: a.payloadHash });
    expect(published.filter((p) => p.q === 'approvals').map((p) => p.id)).toEqual([`dispatch-${a.approvalId}`]);
    expect(await approvalService.dispatchApproval(h.ctx, a.approvalId)).toBe('dispatched');
    expect(await approvalService.dispatchApproval(h.ctx, a.approvalId)).toBe('skipped');
    expect(await approvalService.getApprovalItem(h.ctx, a.approvalId)).toMatchObject({ state: 'dispatched', dispatch: { status: 'succeeded' } });
    expect(await h.ctx.store.get('outbox', `OUTBOX#dispatch-${a.approvalId}`, 'META')).toMatchObject({ status: 'done' });
    expect(await h.ctx.store.get('runs', `RUN#${run.runId}`, `ACTION#${run.approvalActionId}`)).toMatchObject({ status: 'succeeded' });
    expect(await approvalService.dispatchApproval(h.ctx, 'apr_bad')).toBe('skipped');
  });

  it('cancels at dispatch when authority changed after approval', async () => {
    const { h, approver, a, run } = await pendingApproval({ queue: true });
    await approvalService.decide(h.ctx, approver, a.approvalId, { decision: 'approve', payloadHash: a.payloadHash });
    const v = (await getVersion(h.ctx, a.agentId, a.releaseId))!;
    await h.ctx.store.put('registry', { ...v, state: 'superseded' });
    expect(await approvalService.dispatchApproval(h.ctx, a.approvalId)).toBe('cancelled');
    expect(await approvalService.getApprovalItem(h.ctx, a.approvalId)).toMatchObject({ state: 'cancelled', dispatch: { status: 'cancelled', reason: 'release_not_active' } });
    expect(await h.ctx.store.get('runs', `RUN#${run.runId}`, `ACTION#${run.approvalActionId}`)).toMatchObject({ status: 'cancelled' });
    expect(await h.ctx.store.get('outbox', `OUTBOX#dispatch-${a.approvalId}`, 'META')).toMatchObject({ status: 'done' });
  });

  it('expires overdue approvals, republishes stuck dispatches and marks crashed dispatches unknown', async () => {
    const { h, clock, approver, a, s, published } = await pendingApproval({ queue: true });
    const second = await externalAgentRun(h, s.prodRoleArn, s.prodRoleId, 'k2');
    const third = await externalAgentRun(h, s.prodRoleArn, s.prodRoleId, 'k3');
    const b = (await approvalService.getApprovalItem(h.ctx, second.approvalId!))!;
    const c = (await approvalService.getApprovalItem(h.ctx, third.approvalId!))!;
    await approvalService.decide(h.ctx, approver, a.approvalId, { decision: 'approve', payloadHash: a.payloadHash });
    await approvalService.decide(h.ctx, approver, b.approvalId, { decision: 'approve', payloadHash: b.payloadHash });
    // b crashes mid-dispatch: simulate the claimed state without completion.
    const bItem = (await approvalService.getApprovalItem(h.ctx, b.approvalId))!;
    await h.ctx.store.put('approvals', { ...bItem, state: 'dispatching', dispatch: { at: clock.now().toISOString(), status: 'dispatching' }, revision: bItem.revision + 1 });

    expect(await approvalService.approvalMaintenance(h.ctx)).toEqual({ expired: 0, republished: 0, markedUnknown: 0 });
    clock.advance(25 * 3600_000);
    const before = published.length;
    const r = await approvalService.approvalMaintenance(h.ctx);
    expect(r).toEqual({ expired: 1, republished: 1, markedUnknown: 1 });
    expect(published.length).toBe(before + 1);
    expect((await approvalService.getApprovalItem(h.ctx, c.approvalId))!.state).toBe('expired');
    expect((await approvalService.getApprovalItem(h.ctx, b.approvalId))!).toMatchObject({ state: 'outcome_unknown', dispatch: { status: 'outcome_unknown' } });
    expect(await h.ctx.store.get('runs', `RUN#${second.runId}`, `ACTION#${second.approvalActionId}`)).toMatchObject({ status: 'outcome_unknown' });
    // Listing past expiry presents remaining pending items as expired; nothing pending remains here.
    expect(await approvalService.listApprovals(h.ctx, approver, { agentId: a.agentId, limit: 10 })).toHaveLength(3);
  });

  it('presents an overdue pending approval as expired before maintenance runs, and dispatches inline without a queue', async () => {
    const { h, clock, approver, s } = await pendingApproval();
    clock.advance(25 * 3600_000);
    const listed = await approvalService.listApprovals(h.ctx, approver, { limit: 10 });
    expect(listed.map((x) => x.state)).toEqual(['expired']);
    expect((await approvalService.getApprovalItem(h.ctx, listed[0]!.approvalId))!.state).toBe('pending');
    // A fresh request is dispatched inline on approval when no queue is configured.
    const g = await externalAgentRun(h, s.prodRoleArn, s.prodRoleId, 'k9');
    const fresh = (await approvalService.getApprovalItem(h.ctx, g.approvalId!))!;
    const r = await approvalService.decide(h.ctx, approver, fresh.approvalId, { decision: 'approve', payloadHash: fresh.payloadHash });
    expect(r.state).toBe('approved');
    expect((await approvalService.getApprovalItem(h.ctx, fresh.approvalId))!.state).toBe('dispatched');
  });
});
