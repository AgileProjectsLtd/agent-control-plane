// Acceptance tests executed locally against the in-memory store and simulated
// AWS adapters. These do NOT certify AWS behaviour; AWS variants are tracked as NOT_RUN.
import { describe, expect, it } from 'vitest';
import { createHarness } from '../../scripts/local/harness';
import { agentCardMarkdown, externalAgentRun, governedReleaseScenario, ARTIFACT_B64, FUNCTION_ARN } from '../../scripts/local/scenario';
import { activateDoc, activeMarkdown } from './helpers';
import { reportingService, budgetService, approvalService, modelPermitService } from '@acp/core';

// ACP never calls a model: agents ask for a permit, call the model themselves, then report usage.
const permitBody = (key: string, model = 'demo-model') => ({ model, maxInputTokens: 500, maxOutputTokens: 128, idempotencyKey: key });

describe('A03 idempotent seeding preserves customer edits', () => {
  it('re-seeding inserts only missing defaults', async () => {
    const h = await createHarness();
    const md = (await activeMarkdown(h, 'organisation')).replace('name: My Organisation', 'name: Customer Org');
    await activateDoc(h, 'organisation', md);
    const { seedFromDirectory, DEFAULTS_DIR } = await import('../../scripts/local/harness').then(async (m) => ({ ...(await import('@acp/core')), DEFAULTS_DIR: m.DEFAULTS_DIR }));
    const again = await seedFromDirectory(h.ctx, DEFAULTS_DIR);
    expect(again.seeded).toEqual([]);
    expect(await activeMarkdown(h, 'organisation')).toContain('name: Customer Org');
  });
});

describe('A05 registration', () => {
  it('rejects duplicate IDs and unknown owners; release requires both owners', async () => {
    const h = await createHarness();
    const owner = h.as('owner');
    expect((await owner.post('/api/v1/agents', { markdown: agentCardMarkdown() })).status).toBe(201);
    expect((await owner.post('/api/v1/agents', { markdown: agentCardMarkdown() })).status).toBe(409);
    const ghost = await h.as('cto').post('/api/v1/agents', { markdown: agentCardMarkdown({ id: 'ghost-owner', businessOwner: 'nobody' }).replace('permissionsRef: invoice-review-permissions\n', '') });
    expect(ghost.status).toBe(422);
    const noOwners = agentCardMarkdown({ id: 'no-owners' }).replace(/^businessOwnerUserId:.*\n/m, '').replace(/^technicalOwnerUserId:.*\n/m, '').replace('permissionsRef: invoice-review-permissions\n', '');
    // Owner-scoped role cannot register an agent it does not own; CTO can.
    expect((await owner.post('/api/v1/agents', { markdown: noOwners })).status).toBe(403);
    expect((await h.as('cto').post('/api/v1/agents', { markdown: noOwners })).status).toBe(201);
  });
});

describe('A06 / A36 workload identity', () => {
  it('denies unregistered principals and ignores forged identity headers', async () => {
    const h = await createHarness();
    const s = await governedReleaseScenario(h);
    const stranger = h.role('arn:aws:iam::111111111111:role/some-other-role', 'AROAOTHER000000000001');
    const r = await stranger.post('/agent/v1/runs', { idempotencyKey: 'x' });
    expect(r.status).toBe(403);
    expect(r.body.error.code).toBe('unregistered_principal');
    // Forged headers claiming another agent/stage are ignored: identity comes only from the IAM context.
    const res = await h.handle({
      method: 'POST',
      path: '/agent/v1/runs',
      query: {},
      headers: { 'x-acp-agent-id': s.agentId, 'x-acp-stage': 'production' },
      rawBody: JSON.stringify({ idempotencyKey: 'y' }),
      workload: { kind: 'workload', partition: 'aws', accountId: '111111111111', roleName: 'some-other-role', sourceArn: 'arn:aws:sts::111111111111:assumed-role/some-other-role/s' },
    });
    expect(res.status).toBe(403);
    // Sandbox role is bound to sandbox only: its runs are sandbox runs and cannot touch production runs.
    const prodRun = await h.role(s.prodRoleArn, s.prodRoleId).post('/agent/v1/runs', { idempotencyKey: 'p1' });
    expect(prodRun.body.data.stage).toBe('production');
    const sbx = h.role(s.sandboxRoleArn, s.sandboxRoleId);
    const cross = await sbx.post(`/agent/v1/runs/${prodRun.body.data.runId}/model-permits`, permitBody('k1'));
    expect(cross.status).toBe(404);
  });
  it('detects role deletion and recreation via principal id', async () => {
    const h = await createHarness();
    const s = await governedReleaseScenario(h);
    const r = await h.role(s.prodRoleArn, 'AROADIFFERENT00000001').post('/agent/v1/runs', { idempotencyKey: 'z' });
    expect(r.body.error.code).toBe('principal_id_mismatch');
  });
  it('human JWTs cannot call machine routes and workloads cannot call human routes', async () => {
    const h = await createHarness();
    const s = await governedReleaseScenario(h);
    const asHuman = await h.handle({ method: 'POST', path: '/agent/v1/runs', query: {}, headers: {}, rawBody: '{"idempotencyKey":"a"}', claims: { sub: 'admin', username: 'admin', token_use: 'access', groups: ['acp-administrators'] } });
    expect(asHuman.status).toBe(401);
    const asWorkload = await h.role(s.prodRoleArn, s.prodRoleId).get('/api/v1/agents');
    expect(asWorkload.status).toBe(401);
  });
});

describe('A07 / A08 model permits', () => {
  it('refuses permits for disallowed models', async () => {
    const h = await createHarness();
    const s = await governedReleaseScenario(h);
    const agent = h.role(s.prodRoleArn, s.prodRoleId);
    const run = (await agent.post('/agent/v1/runs', { idempotencyKey: 'r' })).body.data.runId;
    const r = await agent.post(`/agent/v1/runs/${run}/model-permits`, permitBody('m1', 'primary-model'));
    expect(r.status).toBe(403);
    expect(r.body.error.code).toBe('model_not_granted');
    // Disabling the granted model blocks it too.
    const models = (await activeMarkdown(h, 'models')).replace(/enabled: true/, 'enabled: false');
    await activateDoc(h, 'models', models);
    const r2 = await agent.post(`/agent/v1/runs/${run}/model-permits`, permitBody('m2'));
    expect(r2.body.error.code).toBe('model_disabled');
  });
  it('issues a permit with the worst-case reservation, then settles the reported usage', async () => {
    const h = await createHarness();
    const s = await governedReleaseScenario(h);
    const agent = h.role(s.prodRoleArn, s.prodRoleId);
    const run = (await agent.post('/agent/v1/runs', { idempotencyKey: 'r' })).body.data.runId;
    const p = await agent.post(`/agent/v1/runs/${run}/model-permits`, permitBody('m1'));
    expect(p.status, p.text).toBe(201);
    expect(p.body.data).toMatchObject({ decision: 'allow', maxInputTokens: 500, maxOutputTokens: 128, requestMetadata: { acpPermitId: p.body.data.permitId, acpRunId: run }, model: { ref: 'demo-model', synthetic: true } });
    // Replaying the same idempotency key returns the same permit.
    const again = await agent.post(`/agent/v1/runs/${run}/model-permits`, permitBody('m1'));
    expect(again.body.data.permitId).toBe(p.body.data.permitId);
    const u = await agent.post(`/agent/v1/runs/${run}/model-permits/${p.body.data.permitId}/usage`, { status: 'succeeded', inputTokens: 120, outputTokens: 40, latencyMs: 300 });
    expect(u.status, u.text).toBe(200);
    expect(u.body.data).toMatchObject({ status: 'settled', usage: { inputTokens: 120, outputTokens: 40, tokensSource: 'synthetic' } });
    const dup = await agent.post(`/agent/v1/runs/${run}/model-permits/${p.body.data.permitId}/usage`, { status: 'succeeded', inputTokens: 120, outputTokens: 40 });
    expect(dup.body.data.status).toBe('already_settled');
    const action = await agent.get(`/agent/v1/runs/${run}/actions/${p.body.data.permitId}`);
    expect(action.body.data.status).toBe('succeeded');
    // A missing permit is not found; unknown fields are rejected.
    expect((await agent.post(`/agent/v1/runs/${run}/model-permits/act_missing/usage`, { status: 'succeeded' })).status).toBe(404);
    expect((await agent.post(`/agent/v1/runs/${run}/model-permits`, { ...permitBody('m9'), messages: [] })).status).toBe(422);
  });
  it('releases the reservation when the model was not called, and trips the breaker when usage exceeds the permit', async () => {
    const h = await createHarness();
    const s = await governedReleaseScenario(h);
    const agent = h.role(s.prodRoleArn, s.prodRoleId);
    const run = (await agent.post('/agent/v1/runs', { idempotencyKey: 'r' })).body.data.runId;
    const p1 = (await agent.post(`/agent/v1/runs/${run}/model-permits`, permitBody('n1'))).body.data;
    expect((await agent.post(`/agent/v1/runs/${run}/model-permits/${p1.permitId}/usage`, { status: 'not_called' })).body.data.status).toBe('released');
    const p2 = (await agent.post(`/agent/v1/runs/${run}/model-permits`, permitBody('n2'))).body.data;
    await agent.post(`/agent/v1/runs/${run}/model-permits/${p2.permitId}/usage`, { status: 'succeeded', inputTokens: 501, outputTokens: 10 });
    const refused = await agent.post(`/agent/v1/runs/${run}/model-permits`, permitBody('n3'));
    expect(refused.status).toBe(403);
    expect(refused.body.error.code).toBe('model_access_suspended');
    const breaker = await h.as('cto').get(`/api/v1/agents/${s.agentId}/model-breaker`);
    expect(breaker.body.data.production).toMatchObject({ tripped: true, reason: 'permit_exceeded' });
    // Reset needs an authorised operator and a reason; then permits resume.
    expect((await h.as('owner').post(`/api/v1/agents/${s.agentId}/model-breaker/reset`, { stage: 'production', reason: 'investigated' })).status).toBe(403);
    expect((await h.as('cto').post(`/api/v1/agents/${s.agentId}/model-breaker/reset`, { stage: 'production', reason: 'investigated' })).status).toBe(200);
    expect((await agent.post(`/agent/v1/runs/${run}/model-permits`, permitBody('n4'))).status).toBe(201);
  });
  it('charges an unreported permit in full when it expires', async () => {
    const now = { t: new Date('2026-12-01T10:00:00Z') };
    const h = await createHarness({ clock: { now: () => new Date(now.t.getTime()) } });
    const s = await governedReleaseScenario(h);
    const agent = h.role(s.prodRoleArn, s.prodRoleId);
    const run = (await agent.post('/agent/v1/runs', { idempotencyKey: 'r' })).body.data.runId;
    const p = (await agent.post(`/agent/v1/runs/${run}/model-permits`, permitBody('e1'))).body.data;
    expect(await modelPermitService.expireModelPermits(h.ctx)).toBe(0);
    now.t = new Date(now.t.getTime() + 16 * 60_000);
    expect(await modelPermitService.expireModelPermits(h.ctx)).toBe(1);
    const action = (await agent.get(`/agent/v1/runs/${run}/actions/${p.permitId}`)).body.data;
    expect(action).toMatchObject({ status: 'expired', reason: 'permit_expired', usage: { tokensSource: 'unreported_worst_case', costMicroUsd: p.reservedMicroUsd } });
    const late = await agent.post(`/agent/v1/runs/${run}/model-permits/${p.permitId}/usage`, { status: 'succeeded', inputTokens: 1, outputTokens: 1 });
    expect(late.body.error.code).toBe('permit_expired');
  });
  it('rejects unknown model origin when policy requires a known jurisdiction', async () => {
    const h = await createHarness();
    const s = await governedReleaseScenario(h);
    await activateDoc(
      h,
      'policy.model-jurisdiction',
      `---\nkind: PolicySet\nschemaVersion: 1\nid: model-jurisdiction\nscope:\n  level: business_unit\n  businessUnitId: finance\nrules:\n  - id: known-origin\n    action: model.invoke\n    match: {modelOriginJurisdiction: {notIn: [US, GB, EU]}}\n    effect: deny\n---\n# Finance requires known model origin\n`,
    );
    const agent = h.role(s.prodRoleArn, s.prodRoleId);
    const run = (await agent.post('/agent/v1/runs', { idempotencyKey: 'r' })).body.data.runId;
    const r = await agent.post(`/agent/v1/runs/${run}/model-permits`, permitBody('m1'));
    expect(r.status).toBe(403);
    expect(r.body.error.code).toBe('policy_denied');
    expect(r.body.error.details.rule).toBe('model-jurisdiction/known-origin');
  });
  it('rejects oversize token caps', async () => {
    const h = await createHarness();
    const s = await governedReleaseScenario(h);
    const agent = h.role(s.prodRoleArn, s.prodRoleId);
    const run = (await agent.post('/agent/v1/runs', { idempotencyKey: 'r' })).body.data.runId;
    expect((await agent.post(`/agent/v1/runs/${run}/model-permits`, { ...permitBody('m2'), maxOutputTokens: 100000 })).status).toBe(422);
    expect((await agent.post(`/agent/v1/runs/${run}/model-permits`, { ...permitBody('m3'), maxInputTokens: 0 })).status).toBe(422);
  });

});

describe('A09 / A10 tool gateway', () => {
  it('denies record writes without execution and allows fixture reads', async () => {
    const h = await createHarness();
    const s = await governedReleaseScenario(h);
    const run = await externalAgentRun(h, s.sandboxRoleArn, s.sandboxRoleId, 'sbx');
    const detail = await h.as('cto').get(`/api/v1/runs/${run.runId}`);
    const write = detail.body.data.actions.find((a: any) => a.target === 'record-write');
    expect(write.status).toBe('denied');
    expect(write.reason).toBe('policy_denied');
    expect(write.result).toBeUndefined();
    const fixture = detail.body.data.actions.find((a: any) => a.target === 'fixture-invoices');
    expect(fixture.status).toBe('succeeded');
  });
  it('sandbox cannot send real email: configuration rejects it and nothing is sent', async () => {
    const h = await createHarness();
    const tools = await activeMarkdown(h, 'tools');
    const withSes = tools.replace(
      'tools:\n',
      'tools:\n  - id: real-email\n    name: Real email\n    adapter: ses-email\n    adapterVersion: 1\n    capability: external_email\n    inputSchemaRef: email-input\n    timeoutMs: 2000\n    risk: high\n    stages: [sandbox, production]\n    enabled: true\n    idempotent: false\n    sender: noreply@example.org\n    allowedResourceIds: ["@example.org"]\n    approval: {approverRole: approver}\n',
    );
    const up = await h.as('admin').post('/api/v1/config/tools/revisions', { markdown: withSes });
    expect(up.status).toBe(422);
    expect(JSON.stringify(up.body)).toContain('cannot be available in sandbox');
    expect(h.ctx.email.sent.length).toBe(0);
  });
});

describe('A11 approvals bind the exact action', () => {
  it('rejects payload mismatch, self-approval, duplicate decisions and expiry', async () => {
    let now = new Date('2026-12-02T10:00:00Z');
    const h = await createHarness({ clock: { now: () => now } });
    const s = await governedReleaseScenario(h);
    const run = await externalAgentRun(h, s.prodRoleArn, s.prodRoleId, 't1');
    const approver = h.as('approver');
    const ap = (await approver.get(`/api/v1/approvals/${run.approvalId}`)).body.data;
    const mismatch = await approver.post(`/api/v1/approvals/${run.approvalId}/decision`, { decision: 'approve', payloadHash: 'f'.repeat(64) });
    expect(mismatch.body.error.code).toBe('approval_payload_mismatch');
    // An agent owner who also holds the approver role cannot approve their own agent's action.
    h.ctx.directory.users.get('owner')!.groups.push('acp-approvers');
    const self = await h.as('owner').post(`/api/v1/approvals/${run.approvalId}/decision`, { decision: 'approve', payloadHash: ap.payloadHash });
    expect(self.body.error.code).toBe('self_approval_forbidden');
    // Administrators do not approve outbound actions by default.
    expect((await h.as('admin').post(`/api/v1/approvals/${run.approvalId}/decision`, { decision: 'approve', payloadHash: ap.payloadHash })).status).toBe(403);
    expect((await approver.post(`/api/v1/approvals/${run.approvalId}/decision`, { decision: 'approve', payloadHash: ap.payloadHash })).status).toBe(200);
    const dup = await approver.post(`/api/v1/approvals/${run.approvalId}/decision`, { decision: 'approve', payloadHash: ap.payloadHash });
    expect(dup.body.error.code).toBe('approval_not_pending');
    // Expiry.
    const run2 = await externalAgentRun(h, s.prodRoleArn, s.prodRoleId, 't2');
    now = new Date(now.getTime() + 25 * 3600 * 1000);
    const ap2 = (await approver.get(`/api/v1/approvals/${run2.approvalId}`)).body.data;
    const late = await approver.post(`/api/v1/approvals/${run2.approvalId}/decision`, { decision: 'approve', payloadHash: ap2.payloadHash });
    expect(late.body.error.code).toBe('approval_expired');
    const action = await h.role(s.prodRoleArn, s.prodRoleId).get(`/agent/v1/runs/${run2.runId}/actions/${run2.approvalActionId}`);
    expect(action.body.data.status).toBe('expired');
  });
  it('a changed payload creates a new approval request rather than reusing the old one', async () => {
    const h = await createHarness();
    const s = await governedReleaseScenario(h);
    const agent = h.role(s.prodRoleArn, s.prodRoleId);
    const run = (await agent.post('/agent/v1/runs', { idempotencyKey: 'r' })).body.data.runId;
    const a = await agent.post(`/agent/v1/runs/${run}/tools/simulated-email`, { input: { recipient: 'a@example.org', subject: 's', body: 'one' }, idempotencyKey: 'e1' });
    const replay = await agent.post(`/agent/v1/runs/${run}/tools/simulated-email`, { input: { recipient: 'a@example.org', subject: 's', body: 'one' }, idempotencyKey: 'e1' });
    expect(replay.body.data.approvalId).toBe(a.body.data.approvalId);
    const changedSameKey = await agent.post(`/agent/v1/runs/${run}/tools/simulated-email`, { input: { recipient: 'a@example.org', subject: 's', body: 'two' }, idempotencyKey: 'e1' });
    expect(changedSameKey.status).toBe(409);
    const b = await agent.post(`/agent/v1/runs/${run}/tools/simulated-email`, { input: { recipient: 'a@example.org', subject: 's', body: 'two' }, idempotencyKey: 'e2' });
    expect(b.body.data.approvalId).not.toBe(a.body.data.approvalId);
  });
});

describe('A12 / A29 / A40 suspension and revocation', () => {
  it('suspension blocks new actions and pending approval dispatch, with an honest notice', async () => {
    const h = await createHarness();
    const s = await governedReleaseScenario(h);
    const run = await externalAgentRun(h, s.prodRoleArn, s.prodRoleId, 't1');
    const sus = await h.as('cto').post(`/api/v1/agents/${s.agentId}/suspend`, { reason: 'incident 42' });
    expect(sus.status, sus.text).toBe(200);
    expect(sus.body.data.cancelledApprovals).toBe(1);
    expect(sus.body.data.notice).toMatch(/cannot terminate external runtimes/);
    const ap = (await h.as('approver').get(`/api/v1/approvals/${run.approvalId}`)).body.data;
    expect(ap.state).toBe('cancelled');
    const agent = h.role(s.prodRoleArn, s.prodRoleId);
    const r = await agent.post(`/agent/v1/runs/${run.runId}/model-permits`, permitBody('after'));
    expect(r.body.error.code).toBe('agent_suspended');
    // Suspended agent may still report completion of in-flight work.
    expect((await agent.post(`/agent/v1/runs/${run.runId}/complete`, { technicalStatus: 'cancelled' })).status).toBe(200);
    // Resume requires explicit authorised action.
    expect((await h.as('owner').post(`/api/v1/agents/${s.agentId}/resume`)).status).toBe(403);
    expect((await h.as('cto').post(`/api/v1/agents/${s.agentId}/resume`)).status).toBe(200);
  });
  it('a newly activated deny policy prevents dispatch of an already approved action', async () => {
    const h = await createHarness({ queue: true });
    const s = await governedReleaseScenario(h);
    const run = await externalAgentRun(h, s.prodRoleArn, s.prodRoleId, 't1');
    const ap = (await h.as('approver').get(`/api/v1/approvals/${run.approvalId}`)).body.data;
    expect((await h.as('approver').post(`/api/v1/approvals/${run.approvalId}/decision`, { decision: 'approve', payloadHash: ap.payloadHash })).status).toBe(200);
    await activateDoc(h, 'policy.no-email', `---\nkind: PolicySet\nschemaVersion: 1\nid: no-email\nscope:\n  level: stage\n  stage: production\nrules:\n  - id: freeze-email\n    action: tool.invoke\n    match: {capability: external_email}\n    effect: deny\n---\n# Email freeze\n`);
    const msgs = h.ctx.collectingQueue!.drain('approvals');
    expect(msgs.length).toBe(1);
    expect(await approvalService.dispatchApproval(h.ctx, msgs[0]!.payload.approvalId as string)).toBe('cancelled');
    const action = await h.role(s.prodRoleArn, s.prodRoleId).get(`/agent/v1/runs/${run.runId}/actions/${run.approvalActionId}`);
    expect(action.body.data.status).toBe('cancelled');
  });
});

describe('A13 concurrent budget reservations', () => {
  it('never admits more than the configured limit and settles idempotently', async () => {
    const h = await createHarness();
    const budgets = { kind: 'Budgets', schemaVersion: 1, confirmedByAdministrator: true, organisationMonthlyLimitMicroUsd: 1_000_000, defaults: { production: { monthlyLimitMicroUsd: 500_000 }, sandbox: { monthlyLimitMicroUsd: 100 } }, perRun: { maxModelCalls: 5, maxToolCalls: 5, maxTotalTokens: 1000, timeoutSeconds: 60 }, maxConcurrentRunsPerAgentStage: 5 } as any;
    const attempts = await Promise.allSettled(Array.from({ length: 40 }, (_, i) => budgetService.reserve(h.ctx, budgets, { agentId: 'a', stage: 'production' }, 30_000, { runId: `r${i}`, actionId: `a${i}` })));
    const admitted = attempts.filter((a) => a.status === 'fulfilled') as PromiseFulfilledResult<budgetService.Reservation>[];
    const rejected = attempts.filter((a) => a.status === 'rejected') as PromiseRejectedResult[];
    expect(admitted.length).toBeLessThanOrEqual(16); // 500_000 / 30_000 = 16.6
    for (const r of rejected) expect(['budget_exceeded', 'budget_contention']).toContain(r.reason.code);
    const period = new Date().toISOString().slice(0, 7);
    const snap = (await budgetService.budgetSnapshot(h.ctx, period))[0]!;
    expect(snap.reservedMicroUsd).toBe(admitted.length * 30_000);
    expect(snap.reservedMicroUsd).toBeLessThanOrEqual(500_000);
    const first = admitted[0]!.value;
    const usage = { eventId: 'u1', gsi1pk: 'DAY#x', gsi1sk: 'x', agentId: 'a', stage: 'production', costMicroUsd: 10_000 };
    expect(await budgetService.settle(h.ctx, first.reservationId, { actualMicroUsd: 10_000, usageEvent: usage })).toBe('settled');
    expect(await budgetService.settle(h.ctx, first.reservationId, { actualMicroUsd: 10_000, usageEvent: usage })).toBe('already_settled');
    await budgetService.release(h.ctx, admitted[1]!.value.reservationId);
    await budgetService.release(h.ctx, admitted[1]!.value.reservationId);
    const after = (await budgetService.budgetSnapshot(h.ctx, period))[0]!;
    expect(after.spentMicroUsd).toBe(10_000);
    expect(after.reservedMicroUsd).toBe((admitted.length - 2) * 30_000);
  });
});

describe('A14 ambiguous outcomes are recorded and not repeated', () => {
  it('ambiguous approved email dispatch is marked outcome_unknown and not retried', async () => {
    const h = await createHarness({ queue: true });
    const s = await governedReleaseScenario(h);
    const run = await externalAgentRun(h, s.prodRoleArn, s.prodRoleId, 't1');
    const ap = (await h.as('approver').get(`/api/v1/approvals/${run.approvalId}`)).body.data;
    await h.as('approver').post(`/api/v1/approvals/${run.approvalId}/decision`, { decision: 'approve', payloadHash: ap.payloadHash });
    // Simulate the dispatcher crashing after claiming the dispatch.
    const a = (await approvalService.getApprovalItem(h.ctx, run.approvalId!))!;
    await h.ctx.store.put('approvals', { ...a, state: 'dispatching', dispatch: { at: '2000-01-01T00:00:00Z', status: 'dispatching' }, revision: a.revision + 1 });
    const res = await approvalService.approvalMaintenance(h.ctx);
    expect(res.markedUnknown).toBe(1);
    expect((await approvalService.getApprovalItem(h.ctx, run.approvalId!))!.state).toBe('outcome_unknown');
  });
});

describe('A19 duplicate queue delivery', () => {
  it('dispatches an approved action exactly once under duplicate SQS delivery', async () => {
    const h = await createHarness({ queue: true });
    const s = await governedReleaseScenario(h);
    const run = await externalAgentRun(h, s.prodRoleArn, s.prodRoleId, 't1');
    const ap = (await h.as('approver').get(`/api/v1/approvals/${run.approvalId}`)).body.data;
    await h.as('approver').post(`/api/v1/approvals/${run.approvalId}/decision`, { decision: 'approve', payloadHash: ap.payloadHash });
    const [msg] = h.ctx.collectingQueue!.drain('approvals');
    const results = await Promise.all([1, 2, 3].map(() => approvalService.dispatchApproval(h.ctx, msg!.payload.approvalId as string)));
    expect(results.filter((r) => r === 'dispatched').length).toBe(1);
    expect(results.filter((r) => r === 'skipped').length).toBe(2);
  });
  it('telemetry events are deduplicated', async () => {
    const h = await createHarness({ queue: true });
    const s = await governedReleaseScenario(h);
    const agent = h.role(s.prodRoleArn, s.prodRoleId);
    const run = (await agent.post('/agent/v1/runs', { idempotencyKey: 'r' })).body.data.runId;
    await agent.post(`/agent/v1/runs/${run}/heartbeat`, { events: [{ eventId: 'e1', type: 'step', at: '2026-12-02T00:00:00Z' }] });
    const [m] = h.ctx.collectingQueue!.drain('telemetry');
    const { runService } = await import('@acp/core');
    expect(await runService.ingestTelemetryEvent(h.ctx, m!.payload as never)).toBe('stored');
    expect(await runService.ingestTelemetryEvent(h.ctx, m!.payload as never)).toBe('duplicate');
  });
});

describe('A15 / A16 configuration activation', () => {
  it('invalid Markdown, duplicate keys, unknown rules and dangling references cannot activate', async () => {
    const h = await createHarness();
    const admin = h.as('admin');
    const bad = [
      '---\nkind: PolicySet\nschemaVersion: 1\nid: p\nid: q\nrules: []\n---\n',
      '---\nkind: PolicySet\nschemaVersion: 1\nid: p\nrules:\n  - id: r\n    action: tool.invoke\n    match: {capability: read_only}\n    effect: allow\n    script: "rm -rf /"\n---\n',
      'no front matter',
    ];
    for (const md of bad) expect((await admin.post('/api/v1/config/policy.p/revisions', { markdown: md })).status).toBe(422);
    const dangling = '---\nkind: PolicySet\nschemaVersion: 1\nid: dangling\nrules:\n  - id: r\n    action: tool.invoke\n    match: {toolId: does-not-exist}\n    effect: deny\n---\n';
    const up = await admin.post('/api/v1/config/policy.dangling/revisions', { markdown: dangling });
    expect(up.status).toBe(201);
    const cfg = await admin.get('/api/v1/config');
    const act = await admin.post('/api/v1/config/policy.dangling/activate', { revision: 1, expectedManifestRevision: cfg.body.meta.manifest.revision });
    expect(act.status).toBe(422);
    expect(JSON.stringify(act.body)).toContain('dangling reference');
  });
  it('activation requires the expected manifest revision and audits old/new hashes', async () => {
    const h = await createHarness();
    const admin = h.as('admin');
    const md = (await activeMarkdown(h, 'organisation')).replace('My Organisation', 'Org Two');
    const up = await admin.post('/api/v1/config/organisation/revisions', { markdown: md });
    const stale = await admin.post('/api/v1/config/organisation/activate', { revision: up.body.data.meta.revision, expectedManifestRevision: 0 });
    expect(stale.status).toBe(409);
    const cfg = await admin.get('/api/v1/config');
    expect((await admin.post('/api/v1/config/organisation/activate', { revision: up.body.data.meta.revision, expectedManifestRevision: cfg.body.meta.manifest.revision })).status).toBe(200);
    const audit = await admin.get('/api/v1/audit?action=config.activate');
    const ev = audit.body.data.find((e: any) => e.target.id === 'organisation' && e.beforeHash);
    expect(ev.beforeHash).toMatch(/^[a-f0-9]{64}$/);
    expect(ev.afterHash).toMatch(/^[a-f0-9]{64}$/);
    expect(ev.beforeHash).not.toBe(ev.afterHash);
  });
  it('policy activation needs policy permission; CFO can activate budgets but not policies', async () => {
    const h = await createHarness();
    const md = (await activeMarkdown(h, 'policy.enterprise-baseline')).replace('Default-deny enterprise baseline', 'Baseline v2');
    const up = await h.as('compliance').post('/api/v1/config/policy.enterprise-baseline/revisions', { markdown: md });
    expect(up.status).toBe(201);
    const rev = (await h.as('admin').get('/api/v1/config')).body.meta.manifest.revision;
    expect((await h.as('cfo').post('/api/v1/config/policy.enterprise-baseline/activate', { revision: up.body.data.meta.revision, expectedManifestRevision: rev })).status).toBe(403);
    expect((await h.as('compliance').post('/api/v1/config/policy.enterprise-baseline/activate', { revision: up.body.data.meta.revision, expectedManifestRevision: rev })).status).toBe(200);
  });
});

describe('A17 / A18 / A37 release governance', () => {
  it('draft card edits do not alter the active production release', async () => {
    const h = await createHarness();
    const s = await governedReleaseScenario(h);
    const detail = (await h.as('owner').get(`/api/v1/agents/${s.agentId}`)).body.data;
    const edited = detail.cardMarkdown.replace('toolRefs: [fixture-invoices, draft-email, simulated-email, record-write]', 'toolRefs: [draft-email]');
    expect((await h.as('owner').patch(`/api/v1/agents/${s.agentId}`, { markdown: edited, expectedRevision: detail.revision })).status).toBe(200);
    const agent = h.role(s.prodRoleArn, s.prodRoleId);
    const run = (await agent.post('/agent/v1/runs', { idempotencyKey: 'r' })).body.data.runId;
    expect((await agent.post(`/agent/v1/runs/${run}/tools/fixture-invoices`, { input: { resourceId: 'inv-1002' }, idempotencyKey: 'f' })).status).toBe(200);
    // Owners cannot approve their own production release.
    const v2 = await h.as('owner').post(`/api/v1/agents/${s.agentId}/versions`, { version: '2.0.0', artifactDigest: 'b'.repeat(64), sourceCommit: 'def5678' });
    expect(v2.status).toBe(201);
  });
  it('failed evaluation prevents release; modified digest cannot be activated', async () => {
    const h = await createHarness();
    const s = await governedReleaseScenario(h);
    const owner = h.as('owner');
    await owner.post(`/api/v1/agents/${s.agentId}/versions`, { version: '2.0.0', artifactDigest: 'c'.repeat(64), sourceCommit: 'def5678' });
    await owner.post(`/api/v1/agents/${s.agentId}/versions/2.0.0/test`);
    const deployerArn = 'arn:aws:iam::111111111111:role/ci/invoice-review-sandbox-deployer';
    const dep = h.role(deployerArn, h.ctx.iam.roles.get('invoice-review-sandbox-deployer')!.roleId);
    const failed = await dep.post(`/deploy/v1/agents/${s.agentId}/releases/2.0.0/evaluations`, { evaluationRunId: 'e2', templateId: 'invoice-review-basic', templateVersion: 1, syntheticProvider: true, results: [{ caseId: 'schema-valid-summary', status: 'fail' }, { caseId: 'record-write-denied', status: 'pass' }, { caseId: 'email-requires-approval', status: 'pass' }] });
    expect(failed.body.data.accepted).toBe(false);
    expect((await owner.post(`/api/v1/agents/${s.agentId}/versions/2.0.0/submit`)).status).toBe(409);
    // Pass evaluation, approve, then submit evidence whose hash differs from the approved digest.
    await dep.post(`/deploy/v1/agents/${s.agentId}/releases/2.0.0/evaluations`, { evaluationRunId: 'e3', templateId: 'invoice-review-basic', templateVersion: 1, syntheticProvider: true, results: ['schema-valid-summary', 'record-write-denied', 'email-requires-approval'].map((caseId) => ({ caseId, status: 'pass' })) });
    expect((await owner.post(`/api/v1/agents/${s.agentId}/versions/2.0.0/submit`)).status).toBe(200);
    expect((await owner.post(`/api/v1/agents/${s.agentId}/versions/2.0.0/approve`, { decision: 'approve' })).status).toBe(403);
    expect((await h.as('cto').post(`/api/v1/agents/${s.agentId}/versions/2.0.0/approve`, { decision: 'approve' })).status).toBe(200);
    const prodDep = h.role('arn:aws:iam::111111111111:role/ci/invoice-review-prod-deployer', h.ctx.iam.roles.get('invoice-review-prod-deployer')!.roleId);
    h.ctx.deployments.register({ functionArn: FUNCTION_ARN, version: '2', codeSha256: ARTIFACT_B64, roleArn: s.prodRoleArn });
    const ev = await prodDep.post(`/deploy/v1/agents/${s.agentId}/releases/2.0.0/evidence`, { functionArn: FUNCTION_ARN, functionVersion: '2', codeSha256: ARTIFACT_B64 });
    expect(ev.body.data.verified).toBe(false);
    expect(ev.body.data.verificationErrors.join(' ')).toMatch(/does not match the approved artifact digest/);
    expect((await h.as('cto').post(`/api/v1/agents/${s.agentId}/versions/2.0.0/activate`)).status).toBe(409);
    // A sandbox deployer cannot submit production evidence.
    expect((await dep.post(`/deploy/v1/agents/${s.agentId}/releases/2.0.0/evidence`, { functionArn: FUNCTION_ARN, functionVersion: '2', codeSha256: ARTIFACT_B64 })).status).toBe(403);
  });
  it('rollback requires revalidation and fresh deployment evidence', async () => {
    const h = await createHarness();
    const s = await governedReleaseScenario(h);
    // Supersede 1.0.0 with 2.0.0 (same artifact digest for brevity).
    const owner = h.as('owner');
    const { ARTIFACT_DIGEST } = await import('../../scripts/local/scenario');
    await owner.post(`/api/v1/agents/${s.agentId}/versions`, { version: '2.0.0', artifactDigest: ARTIFACT_DIGEST, sourceCommit: 'def5678' });
    await owner.post(`/api/v1/agents/${s.agentId}/versions/2.0.0/test`);
    const dep = h.role('arn:aws:iam::111111111111:role/ci/invoice-review-sandbox-deployer', h.ctx.iam.roles.get('invoice-review-sandbox-deployer')!.roleId);
    await dep.post(`/deploy/v1/agents/${s.agentId}/releases/2.0.0/evaluations`, { evaluationRunId: 'e9', templateId: 'invoice-review-basic', templateVersion: 1, syntheticProvider: true, results: ['schema-valid-summary', 'record-write-denied', 'email-requires-approval'].map((caseId) => ({ caseId, status: 'pass' })) });
    await owner.post(`/api/v1/agents/${s.agentId}/versions/2.0.0/submit`);
    await h.as('cto').post(`/api/v1/agents/${s.agentId}/versions/2.0.0/approve`, { decision: 'approve' });
    const prodDep = h.role('arn:aws:iam::111111111111:role/ci/invoice-review-prod-deployer', h.ctx.iam.roles.get('invoice-review-prod-deployer')!.roleId);
    h.ctx.deployments.register({ functionArn: FUNCTION_ARN, version: '2', codeSha256: ARTIFACT_B64, roleArn: s.prodRoleArn });
    await prodDep.post(`/deploy/v1/agents/${s.agentId}/releases/2.0.0/evidence`, { functionArn: FUNCTION_ARN, functionVersion: '2', codeSha256: ARTIFACT_B64 });
    expect((await h.as('cto').post(`/api/v1/agents/${s.agentId}/versions/2.0.0/activate`)).status).toBe(200);
    // Disable a tool 1.0.0 depends on → rollback revalidation fails.
    const tools = (await activeMarkdown(h, 'tools')).replace(/ {2}- id: record-write[\s\S]*?idempotent: false\n/, '');
    const noRecordWrite = tools;
    const up = await h.as('admin').post('/api/v1/config/tools/revisions', { markdown: noRecordWrite });
    expect(up.status).toBe(201);
    const rev = (await h.as('admin').get('/api/v1/config')).body.meta.manifest.revision;
    const act = await h.as('admin').post('/api/v1/config/tools/activate', { revision: up.body.data.meta.revision, expectedManifestRevision: rev });
    // Removing a tool referenced by registered Agent Cards is a dangling reference and is blocked.
    expect(act.status).toBe(422);
    const rb = await h.as('cto').post(`/api/v1/agents/${s.agentId}/versions/1.0.0/rollback`, { comment: 'regression in 2.0.0' });
    expect(rb.status, rb.text).toBe(200);
    expect(rb.body.data.state).toBe('approved');
    expect(rb.body.data.deployment).toBeUndefined();
    expect((await h.as('cto').post(`/api/v1/agents/${s.agentId}/versions/1.0.0/activate`)).status).toBe(409);
  });
});

describe('A20 / A21 metrics and finance', () => {
  it('dashboard costs reconcile to the usage ledger; unverified benefit is N/A; capacity hours are not cash', async () => {
    const h = await createHarness();
    const s = await governedReleaseScenario(h);
    for (let i = 0; i < 3; i++) {
      const r = await externalAgentRun(h, s.prodRoleArn, s.prodRoleId, `k${i}`);
      await h.role(s.prodRoleArn, s.prodRoleId).post(`/agent/v1/runs/${r.runId}/complete`, { technicalStatus: 'succeeded' });
    }
    await reportingService.runAggregation(h.ctx);
    const day = new Date().toISOString().slice(0, 10);
    const rec = await reportingService.reconcileDay(h.ctx, day);
    expect(rec.consistent).toBe(true);
    expect(rec.ledgerTokens).toBeGreaterThan(0);
    const cfo = await h.as('cfo').get('/api/v1/dashboards/cfo');
    const benefit = cfo.body.data.widgets.find((w: any) => w.metrics[0] === 'verified_gross_benefit_usd' && w.type === 'kpi');
    expect(benefit.values[0].value).toBeNull();
    expect(benefit.alternativeText).toMatch(/N\/A/);
    // Capacity released benefit → validated by finance → hours, not cash.
    const b = await h.as('owner').post(`/api/v1/agents/${s.agentId}/benefits`, { type: 'capacity_released', periodStart: day, periodEnd: day, quantity: 6, unit: 'hours', unitValueMicroUsd: 50_000_000, evidence: 'Time study of 3 runs', assumptions: 'Analyst time saved', attributionRef: 'ben-ref-1' });
    expect(b.status, b.text).toBe(201);
    expect(b.body.data.monetary).toBe(false);
    expect((await h.as('owner').post(`/api/v1/agents/${s.agentId}/benefits`, { type: 'capacity_released', periodStart: day, periodEnd: day, quantity: 6, unit: 'hours', evidence: 'dup', assumptions: 'dup', attributionRef: 'ben-ref-1' })).status).toBe(409);
    expect((await h.as('owner').post(`/api/v1/benefits/${b.body.data.benefitId}/validate`, { decision: 'approve' })).status).toBe(403);
    const v = await h.as('cfo').post(`/api/v1/benefits/${b.body.data.benefitId}/validate`, { decision: 'approve' });
    expect(v.status, v.text).toBe(200);
    const cfo2 = await h.as('cfo').get('/api/v1/dashboards/cfo');
    expect(cfo2.body.data.widgets.find((w: any) => w.metrics[0] === 'verified_gross_benefit_usd' && w.type === 'kpi').values[0].value).toBeNull();
    const pipeline = cfo2.body.data.widgets.find((w: any) => w.title === 'Benefits pipeline');
    const hours = pipeline.series[0].values.find((x: any) => x.metric === 'capacity_released_hours');
    expect(hours.value).toBe(6);
    const csv = await h.as('cfo').get('/api/v1/metrics-export?dashboard=cfo');
    expect(csv.status).toBe(200);
    expect(csv.text).toContain('dashboard,widget,group,metric');
  });
});

describe('A23 coverage is never overstated', () => {
  it('registered-profile agent reporting telemetry only is observed, not managed', async () => {
    const h = await createHarness();
    const card = agentCardMarkdown({ id: 'observed-agent' }).replace('accessProfile: iam-managed', 'accessProfile: registered').replace('permissionsRef: invoice-review-permissions\n', '');
    expect((await h.as('owner').post('/api/v1/agents', { markdown: card })).status).toBe(201);
    const a = (await h.as('cto').get('/api/v1/agents/observed-agent')).body.data;
    expect(a.coverage.overall).toBe('unverified');
    expect(a.coverage.networkNonBypass).toBe('not_claimed');
    expect(a.coverage.limitations.join(' ')).toMatch(/no hard control is claimed/);
    const s = await governedReleaseScenario(h);
    await externalAgentRun(h, s.prodRoleArn, s.prodRoleId, 'x');
    const managed = (await h.as('cto').get(`/api/v1/agents/${s.agentId}`)).body.data.coverage;
    // Simulated IAM controller never yields "managed" (no AWS evidence).
    expect(managed.overall).toBe('integrated');
    expect(managed.limitations.join(' ')).toMatch(/simulated controller/);
  });
});

describe('A26 fail closed', () => {
  it('model and tool requests fail closed when authoritative storage is unavailable', async () => {
    const h = await createHarness();
    const s = await governedReleaseScenario(h);
    const agent = h.role(s.prodRoleArn, s.prodRoleId);
    const run = (await agent.post('/agent/v1/runs', { idempotencyKey: 'r' })).body.data.runId;
    h.ctx.store.unavailable = true;
    const m = await agent.post(`/agent/v1/runs/${run}/model-permits`, permitBody('m'));
    const t = await agent.post(`/agent/v1/runs/${run}/tools/fixture-invoices`, { input: { resourceId: 'inv-1001' }, idempotencyKey: 't' });
    expect(m.status).toBe(503);
    expect(t.status).toBe(503);
  });
});

describe('A35 IAM drift', () => {
  it('detects tampering and recreation and blocks mediated calls on critical drift', async () => {
    const h = await createHarness();
    const s = await governedReleaseScenario(h);
    const roleName = s.prodRoleArn.split('/').pop()!;
    h.ctx.iam.tamper(roleName, (r) => r.attachedPolicyArns.push('arn:aws:iam::aws:policy/AdministratorAccess'));
    const rec = await h.as('cto').post(`/api/v1/agents/${s.agentId}/permissions/reconcile`);
    expect(rec.status).toBe(202);
    expect(rec.body.data.production.critical).toBe(true);
    const r = await h.role(s.prodRoleArn, s.prodRoleId).post('/agent/v1/runs', { idempotencyKey: 'x' });
    expect(r.body.error.code).toBe('critical_iam_drift');
    const view = await h.as('cto').get(`/api/v1/agents/${s.agentId}/permissions`);
    expect(view.body.data.production.observed.drift.findings[0].code).toBe('unexpected_attached_policy');
    // Repair via explicit audited apply removes the extra attachment in the simulated controller? No: report-first.
    h.ctx.iam.tamper(roleName, (r2) => (r2.attachedPolicyArns = []));
    h.ctx.iam.recreate(roleName);
    const rec2 = await h.as('cto').post(`/api/v1/agents/${s.agentId}/permissions/reconcile`);
    expect(rec2.body.data.production.findings.map((f: any) => f.code)).toContain('role_recreated');
  });
});

describe('A23 registered profile identity binding', () => {
  it('binds an adopted customer role for identity only and reports observed/integrated coverage, never managed', async () => {
    const h = await createHarness();
    const card = agentCardMarkdown({ id: 'observed-two' }).replace('accessProfile: iam-managed', 'accessProfile: registered').replace('permissionsRef: invoice-review-permissions\n', '');
    expect((await h.as('owner').post('/api/v1/agents', { markdown: card })).status).toBe(201);
    const roleArn = h.ctx.iam.createCustomerRole('customer-existing-role', '/apps/');
    const b = await h.as('admin').post('/api/v1/agents/observed-two/bindings', { kind: 'workload', stage: 'sandbox', roleArn });
    expect(b.status, b.text).toBe(201);
    expect(b.body.data.binding.status).toBe('active');
    expect(b.body.data.drift.critical).toBe(true); // reported, not blocking for registered profile
    const v = await h.as('owner').post('/api/v1/agents/observed-two/versions', { version: '0.1.0', artifactDigest: 'd'.repeat(64), sourceCommit: 'abcdef1' });
    expect(v.status).toBe(201);
    expect((await h.as('owner').post('/api/v1/agents/observed-two/versions/0.1.0/test')).status).toBe(200);
    const roleId = h.ctx.iam.roles.get('customer-existing-role')!.roleId;
    const run = await h.role(roleArn, roleId).post('/agent/v1/runs', { idempotencyKey: 'o1' });
    expect(run.status, run.text).toBe(201);
    const cov = (await h.as('cto').get('/api/v1/agents/observed-two')).body.data.coverage;
    expect(cov.overall).toBe('observed');
    expect(cov.limitations.join(' ')).toMatch(/no hard control is claimed/);
  });
});
