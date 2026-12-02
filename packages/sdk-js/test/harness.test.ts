// SDK ↔ API compatibility against the in-process harness (simulated AWS, no network).
import { describe, expect, it } from 'vitest';
import { createHarness, workloadFromRoleArn, type Harness } from '../../../scripts/local/harness';
import { governedReleaseScenario } from '../../../scripts/local/scenario';
import { AgentControlPlaneClient, PolicyDeniedError, type FetchLike } from '../src/index';

function harnessFetch(h: Harness, roleArn: string, roleId: string): FetchLike {
  return async (url, init) => {
    const u = new URL(url);
    const res = await h.handle({
      method: init.method,
      path: u.pathname,
      query: Object.fromEntries(u.searchParams),
      headers: init.headers,
      rawBody: init.body,
      workload: workloadFromRoleArn(roleArn, roleId),
    });
    return { status: res.status, text: async () => res.body };
  };
}

describe('SDK against the ACP HTTP API (in-process harness)', () => {
  it('runs a controlled production run end to end', async () => {
    const h = await createHarness();
    const s = await governedReleaseScenario(h);
    const ac = new AgentControlPlaneClient({ endpoint: 'http://localhost', region: 'us-east-1', unsigned: true, fetch: harnessFetch(h, s.prodRoleArn, s.prodRoleId), sleep: async () => undefined });
    const cfg = await ac.getConfig();
    expect(cfg.agentId).toBe('invoice-review');
    expect(cfg.stage).toBe('production');
    const run = await ac.startRun({ idempotencyKey: 'sdk-task-1' });
    expect(run.stage).toBe('production');
    const again = await ac.startRun({ idempotencyKey: 'sdk-task-1' });
    expect(again.id).toBe(run.id);
    expect(again.replayed).toBe(true);
    const fixture = await ac.invokeTool(run.id, 'fixture-invoices', { input: { resourceId: 'inv-1001' }, idempotencyKey: 'sdk-task-1:fx' });
    expect(fixture.status).toBe('succeeded');
    const out = await ac.invokeModel(run.id, { model: 'demo-model', messages: [{ role: 'user', content: [{ text: 'Review inv-1001' }] }], maxOutputTokens: 128, idempotencyKey: 'sdk-task-1:m' });
    expect(out.model.synthetic).toBe(true);
    expect(JSON.parse(out.output!.content[0]!.text).invoiceId).toBe('inv-1001');
    const denied = await ac.invokeTool(run.id, 'record-write', { input: { recordId: 'inv-1001', fields: { paid: true } }, idempotencyKey: 'sdk-task-1:w' }).catch((e) => e);
    expect(denied).toBeInstanceOf(PolicyDeniedError);
    expect(denied.code).toBe('policy_denied');
    const pending = await ac.invokeTool(run.id, 'simulated-email', { input: { recipient: 'ap@example.org', subject: 's', body: 'b' }, idempotencyKey: 'sdk-task-1:e' });
    expect(pending.status).toBe('waiting_approval');
    const polled = await ac.waitForAction(run.id, pending.actionId, { maxWaitMs: 300, intervalMs: 250 });
    expect(polled.status).toBe('waiting_approval');
    await ac.heartbeat(run.id, [{ eventId: 'e1', type: 'step', at: new Date().toISOString(), attributes: { step: 'drafted' } }]);
    await ac.reportOutcome(run.id, { outcomeId: 'o1', type: 'reviewed_invoice_accepted', success: true });
    const done = await ac.completeRun(run.id, { technicalStatus: 'succeeded', functionalStatus: 'passed' });
    expect(done.status).toBe('succeeded');
  });

  it('is denied for an unregistered role', async () => {
    const h = await createHarness();
    const ac = new AgentControlPlaneClient({ endpoint: 'http://localhost', region: 'us-east-1', unsigned: true, fetch: harnessFetch(h, 'arn:aws:iam::111111111111:role/stranger', 'AROASTRANGER0000000'), sleep: async () => undefined });
    const e = await ac.startRun({ idempotencyKey: 'x' }).catch((x) => x);
    expect(e).toBeInstanceOf(PolicyDeniedError);
    expect(e.code).toBe('unregistered_principal');
  });
});

describe('deploy client against the harness', () => {
  it('refuses a modified artifact and accepts the approved one', async () => {
    const { AgentControlPlaneDeployClient } = await import('../src/index');
    const { ARTIFACT } = await import('../../../scripts/local/scenario');
    const h = await createHarness();
    const s = await governedReleaseScenario(h);
    const role = h.ctx.iam.roles.get('invoice-review-prod-deployer')!;
    const dc = new AgentControlPlaneDeployClient({ endpoint: 'http://localhost', region: 'us-east-1', unsigned: true, fetch: harnessFetch(h, `arn:aws:iam::111111111111:role/ci/${role.roleName}`, role.roleId), sleep: async () => undefined });
    const m = await dc.verifyArtifact(s.agentId, '1.0.0', ARTIFACT, 'production');
    expect(m.releaseId).toBe(s.releaseId);
    await expect(dc.verifyArtifact(s.agentId, '1.0.0', Buffer.from('tampered'), 'production')).rejects.toThrow(/does not match/);
  });
});
