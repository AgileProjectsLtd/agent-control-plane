// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { DEMO_BANNER } from '@acp/contracts';
import { browser, content, setup } from './helpers';

describe('demo smoke', () => {
  it('starts a session on the fictional baseline and serves the register and every role dashboard', async () => {
    const { app } = setup();
    const b = browser(app);
    const s = await b.post('/demo/v1/session');
    expect(s.status, JSON.stringify(s.body)).toBe(201);
    expect(s.cookies[0]).toMatch(/HttpOnly; SameSite=Strict; Max-Age=\d+; Secure/);
    expect(s.body.data).toMatchObject({ role: 'ceo', banner: DEMO_BANNER, asOf: new Date(content().seed.virtualEpoch).toISOString() });

    const agents = await b.get('/api/v1/agents?limit=50');
    expect(agents.status, JSON.stringify(agents.body).slice(0, 400)).toBe(200);
    expect(agents.body.meta.total).toBe(16);
    for (const a of agents.body.data) expect(a, a.agentId).toMatchObject({ state: 'active', coverage: 'declared' });

    for (const role of ['ceo', 'cfo', 'cto', 'compliance']) {
      expect((await b.put('/demo/v1/session/role', { role })).status).toBe(200);
      const dash = await b.get(`/api/v1/dashboards/${role}`);
      expect(dash.status, JSON.stringify(dash.body).slice(0, 400)).toBe(200);
      expect(dash.body.data.widgets.length).toBeGreaterThan(0);
    }
    // Dashboards belong to their role.
    expect((await b.get('/api/v1/dashboards/cfo')).status).toBe(403);
  }, 120_000);

  it('records a suspension with an honest notice, limits it to the roles allowed to decide, and reset restores the baseline', async () => {
    const { app } = setup();
    const b = browser(app);
    await b.post('/demo/v1/session');
    const id = content().cards[0]!.card.id;
    expect((await b.post(`/api/v1/agents/${id}/suspend`, { reason: 'CEO has no suspend permission' })).status).toBe(403);
    await b.put('/demo/v1/session/role', { role: 'cto' });
    const suspended = await b.post(`/api/v1/agents/${id}/suspend`, { reason: 'supplier review' });
    expect(suspended.status, JSON.stringify(suspended.body)).toBe(200);
    expect(JSON.stringify(suspended.body)).toMatch(/not connected to this tool/);
    expect((await b.get(`/api/v1/agents/${id}`)).body.data.state).toBe('suspended');

    const reset = await b.post('/demo/v1/session/reset', { confirm: true });
    expect(reset.status).toBe(200);
    expect(reset.body.data.workspace.generation).toBe(2);
    expect((await b.get(`/api/v1/agents/${id}`)).body.data.state).toBe('active');
  }, 120_000);

  it('gives two visitors separate workspaces', async () => {
    const { app } = setup();
    const a = browser(app);
    const b = browser(app);
    await a.post('/demo/v1/session');
    await b.post('/demo/v1/session');
    const id = content().cards[0]!.card.id;
    await a.put('/demo/v1/session/role', { role: 'cto' });
    expect((await a.post(`/api/v1/agents/${id}/suspend`, { reason: 'visitor A only' })).status).toBe(200);
    expect((await b.get(`/api/v1/agents/${id}`)).body.data.state).toBe('active');
  }, 120_000);
});
