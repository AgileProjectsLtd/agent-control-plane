import { describe, expect, it } from 'vitest';
import { browser, setup } from './helpers';

describe('demo smoke', () => {
  it('starts a session, shows CEO dashboard, and advances simulation', async () => {
    const { app, clock } = setup();
    const t0 = Date.now();
    const b = browser(app);
    const s = await b.post('/demo/v1/session');
    expect(s.status, JSON.stringify(s.body)).toBe(201);
    console.log('baseline+session ms', Date.now() - t0);
    expect(s.cookies[0]).toMatch(/HttpOnly; SameSite=Strict; Max-Age=\d+; Secure/);
    expect(s.body.data.role).toBe('ceo');
    const agents = await b.get('/api/v1/agents?limit=50');
    expect(agents.status, JSON.stringify(agents.body).slice(0, 400)).toBe(200);
    expect(agents.body.meta.total).toBe(16);
    const dash = await b.get('/api/v1/dashboards/ceo');
    expect(dash.status, JSON.stringify(dash.body).slice(0, 400)).toBe(200);
    console.log(dash.body.data.widgets.map((w: any) => w.alternativeText).join('\n').slice(0, 1500));
    let total = 0;
    for (let i = 0; i < 12; i++) {
      clock.advance(10_000);
      const t = await b.post('/demo/v1/simulation/tick');
      expect(t.status, JSON.stringify(t.body).slice(0, 600)).toBe(200);
      total += t.body.data.newEvents;
    }
    const ev = await b.get('/demo/v1/events?limit=30');
    console.log('events', total, ev.body.data.slice(0, 8).map((e: any) => `${e.virtualAt} ${e.agentName}: ${e.kind} ${e.summary}`).join('\n'));
    expect(total).toBeGreaterThan(0);
  }, 120_000);
});
