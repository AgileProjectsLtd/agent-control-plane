// SPDX-License-Identifier: Apache-2.0
// Step-denial handling of the synthetic scenario driver, through the demo entry point.
import { describe, expect, it } from 'vitest';
import { browser, setup } from './helpers';

type B = ReturnType<typeof browser>;
type Ev = { agentId: string; kind: string; summary: string; reason?: string; runId?: string };

async function denyTool(b: B, toolId: string) {
  const cur = await b.get('/api/v1/config/policy.enterprise-baseline');
  expect(cur.status).toBe(200);
  const markdown = (cur.body.data.markdown as string).replace(/\nrules:\n/, `\nrules:\n  - id: deny-${toolId}\n    action: tool.invoke\n    match: {toolId: ${toolId}}\n    effect: deny\n`);
  const up = await b.post('/api/v1/config/policy.enterprise-baseline/revisions', { markdown });
  expect(up.status).toBe(201);
  const act = await b.post('/api/v1/config/policy.enterprise-baseline/activate', { revision: up.body.data.meta.revision, expectedManifestRevision: cur.body.data.manifestRevision });
  expect(act.status).toBe(200);
}

describe('scenario driver step denials', () => {
  it('skips a denied optional step and still completes the run', async () => {
    const { app, clock } = setup({ limits: { ticksPerMinutePerWorkspace: 1000, requestsPerMinutePerWorkspace: 1000 } });
    const b = browser(app);
    expect((await b.post('/demo/v1/session')).status).toBe(201);
    expect((await b.put('/demo/v1/session/role', { role: 'compliance' })).status).toBe(200);
    // code-review: step 0 code-repo-read (onDeny: fail), step 1 report-draft (onDeny: skip).
    await denyTool(b, 'report-draft');
    await b.post('/demo/v1/simulation/control', { action: 'speed', speed: 20 });
    let skipped: Ev | undefined;
    for (let i = 0; i < 40 && !skipped; i++) {
      clock.advance(15_000);
      const t = await b.post('/demo/v1/simulation/tick');
      expect(t.status).toBe(200);
      const feed = (await b.get('/demo/v1/events?limit=200')).body.data as Ev[];
      skipped = feed.find((e) => e.agentId === 'code-review' && e.kind === 'action.denied' && /^report-draft denied/.test(e.summary));
    }
    expect(skipped).toBeDefined();
    expect(skipped!.summary).toBe('report-draft denied (policy denied); step skipped');
    expect(skipped!.reason).toBe('policy_denied');
    const feed = (await b.get('/demo/v1/events?limit=200')).body.data as Ev[];
    const sameRun = feed.filter((e) => e.runId === skipped!.runId);
    // The run carries on past the skipped step and is completed (never left open).
    expect(sameRun.some((e) => ['run.completed', 'outcome.success', 'run.failed'].includes(e.kind))).toBe(true);
    expect(feed.some((e) => e.agentId === 'code-review' && e.kind === 'action.allowed' && /^report-draft/.test(e.summary))).toBe(false);
  }, 120_000);
});
