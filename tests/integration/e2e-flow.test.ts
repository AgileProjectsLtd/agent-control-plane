import { describe, expect, it } from 'vitest';
import { createHarness } from '../../scripts/local/harness';
import { externalAgentRun, governedReleaseScenario } from '../../scripts/local/scenario';

describe('governed release and controlled run (in-memory, simulated AWS)', () => {
  it('runs the full register → sandbox → approve → verify → activate → operate flow', async () => {
    const h = await createHarness();
    const s = await governedReleaseScenario(h);
    const detail = await h.as('cto').get(`/api/v1/agents/${s.agentId}`);
    expect(detail.status).toBe(200);
    expect(detail.body.data.state).toBe('production_active');
    const run = await externalAgentRun(h, s.prodRoleArn, s.prodRoleId, 'task-1');
    expect(run.approvalId).toMatch(/^apr_/);
    // Approver sees the exact action and approves it.
    const ap = await h.as('approver').get(`/api/v1/approvals/${run.approvalId}`);
    expect(ap.status).toBe(200);
    expect(ap.body.data.payload.recipient).toBe('ap@example.org');
    const dec = await h.as('approver').post(`/api/v1/approvals/${run.approvalId}/decision`, { decision: 'approve', payloadHash: ap.body.data.payloadHash });
    expect(dec.status, dec.text).toBe(200);
    const action = await h.role(s.prodRoleArn, s.prodRoleId).get(`/agent/v1/runs/${run.runId}/actions/${run.approvalActionId}`);
    expect(action.body.data.status).toBe('succeeded');
    const done = await h.role(s.prodRoleArn, s.prodRoleId).post(`/agent/v1/runs/${run.runId}/complete`, { technicalStatus: 'succeeded', functionalStatus: 'passed' });
    expect(done.status, done.text).toBe(200);
    await h.ctx.store; // noop
    const { reportingService } = await import('@acp/core');
    await reportingService.runAggregation(h.ctx);
    const dash = await h.as('cfo').get('/api/v1/dashboards/cfo');
    expect(dash.status, dash.text).toBe(200);
    const cto = await h.as('cto').get('/api/v1/dashboards/cto');
    const runCount = cto.body.data.widgets.find((w: any) => w.title === 'Run volume and failures');
    expect(runCount.series.length).toBeGreaterThan(0);
    const comp = await h.as('compliance').get('/api/v1/dashboards/compliance');
    const blocks = comp.body.data.widgets.find((w: any) => w.groupBy === 'reason');
    expect(blocks.series.map((x: any) => x.key)).toContain('policy_denied');
    // CEO cannot read the CFO dashboard.
    expect((await h.as('ceo').get('/api/v1/dashboards/cfo')).status).toBe(403);
  });
});
