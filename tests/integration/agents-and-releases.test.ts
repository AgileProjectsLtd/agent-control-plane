// SPDX-License-Identifier: Apache-2.0
// What the console's agent and release screens read: how an agent is controlled, the parsed card behind the
// edit form, and the release workspace in one request. Executed locally against simulated adapters.
import { describe, expect, it } from 'vitest';
import { createHarness } from '../../scripts/local/harness';
import { agentCardMarkdown, governedReleaseScenario } from '../../scripts/local/scenario';

async function setup() {
  const h = await createHarness();
  const s = await governedReleaseScenario(h);
  const registered = agentCardMarkdown({ id: 'observed-agent' }).replace('accessProfile: iam-managed', 'accessProfile: registered').replace('permissionsRef: invoice-review-permissions\n', '');
  expect((await h.as('owner').post('/api/v1/agents', { markdown: registered })).status).toBe(201);
  return { h, s };
}

describe('how an agent is controlled, as the API reports it', () => {
  it('never words a simulated check as verified, and says when IAM is not managed', async () => {
    const { h, s } = await setup();
    const managed = (await h.as('cto').get(`/api/v1/agents/${s.agentId}`)).body.data;
    expect(managed.accessProfile).toBe('iam-managed');
    // The local IAM controller is simulated: in sync, but not AWS evidence.
    expect(managed.coverage.iam).toBe('simulated');
    const observed = (await h.as('cto').get('/api/v1/agents/observed-agent')).body.data;
    expect(observed.coverage.iam).toBe('not_managed');
  });

  it('reports a managed agent with no role yet as unverified', async () => {
    const h = await createHarness();
    expect((await h.as('owner').post('/api/v1/agents', { markdown: agentCardMarkdown({ id: 'fresh-agent' }).replace('permissionsRef: invoice-review-permissions\n', '') })).status).toBe(201);
    expect((await h.as('cto').get('/api/v1/agents/fresh-agent')).body.data.coverage.iam).toBe('unverified');
  });

  it('returns the parsed card with the agent, so a form can edit it without parsing YAML', async () => {
    const { h, s } = await setup();
    const detail = (await h.as('cto').get(`/api/v1/agents/${s.agentId}`)).body.data;
    expect(detail.card).toMatchObject({ kind: 'AgentCard', id: s.agentId, accessProfile: 'iam-managed', runtime: { provider: 'aws', managedByACP: false } });
    expect(detail.card.modelRefs).toEqual(detail.modelRefs);
    expect(detail.cardMarkdown).toContain(`id: ${s.agentId}`);
  });

  it('filters the list by control and refuses an unknown value', async () => {
    const { h, s } = await setup();
    const ids = async (control: string) => ((await h.as('cto').get(`/api/v1/agents?control=${control}`)).body.data as Array<{ agentId: string }>).map((a) => a.agentId);
    expect(await ids('registered')).toEqual(['observed-agent']);
    expect(await ids('managed')).toContain(s.agentId);
    expect(await ids('managed')).not.toContain('observed-agent');
    expect((await h.as('cto').get('/api/v1/agents?control=other')).status).toBe(422);
  });
});

describe('the release workspace in one request', () => {
  it('lists every visible agent’s versions with its name and active version', async () => {
    const { h, s } = await setup();
    const res = await h.as('cto').get('/api/v1/releases');
    expect(res.status).toBe(200);
    const mine = (res.body.data.versions as Array<{ agentId: string; agentName: string; activeVersion?: string; version: { version: string; state: string } }>).filter((v) => v.agentId === s.agentId);
    expect(mine.length).toBeGreaterThan(0);
    expect(mine[0]).toMatchObject({ agentName: expect.any(String), activeVersion: '1.0.0' });
    expect(mine.map((v) => v.version.version)).toContain('1.0.0');
    // The same versions the per-agent endpoint returns.
    const direct = (await h.as('cto').get(`/api/v1/agents/${s.agentId}/versions`)).body.data as Array<{ releaseId: string }>;
    expect(mine.map((v) => (v.version as unknown as { releaseId: string }).releaseId).sort()).toEqual(direct.map((v) => v.releaseId).sort());
  });

  it('includes runs in progress only for people who may read runs, and leaves retired agents out', async () => {
    const { h, s } = await setup();
    const agent = h.role(s.prodRoleArn, s.prodRoleId);
    const runId = (await agent.post('/agent/v1/runs', { idempotencyKey: 'in-progress' })).body.data.runId as string;
    const cto = (await h.as('cto').get('/api/v1/releases')).body.data;
    expect((cto.runningRuns as Array<{ runId: string; status: string }>).map((r) => r.runId)).toContain(runId);
    expect((cto.runningRuns as Array<{ status: string }>).every((r) => r.status === 'running')).toBe(true);
    // The CEO reads agents but not runs.
    const ceo = (await h.as('ceo').get('/api/v1/releases')).body.data;
    expect(ceo).not.toHaveProperty('runningRuns');
    expect(ceo.versions.length).toBeGreaterThan(0);

    expect((await h.as('cto').post(`/api/v1/agents/${s.agentId}/retire`)).status).toBe(200);
    const after = (await h.as('cto').get('/api/v1/releases')).body.data;
    expect((after.versions as Array<{ agentId: string }>).some((v) => v.agentId === s.agentId)).toBe(false);
  });
});
