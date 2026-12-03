// SPDX-License-Identifier: Apache-2.0
// Regression tests for defects found while raising coverage. Each test fails on the code before its fix.
import { describe, expect, it } from 'vitest';
import { InMemoryTableStore, matchRoute } from '../src';
import { can, type HumanPrincipal } from '../src/rbac';
import * as registryService from '../src/services/registry';
import { registerAgent, setup } from './service-fixtures';

const roleArn = (name: string) => `arn:aws:iam::111111111111:role/${name}`;

describe('workload binding locks', () => {
  it('a role revoked from one agent and re-bound to another never resolves as the first agent’s binding', async () => {
    const h = await setup();
    await registerAgent(h, 'invoice-review');
    await registerAgent(h, 'other');
    const a = await registryService.createBinding(h.ctx, { agentId: 'invoice-review', stage: 'sandbox', kind: 'workload', roleArn: roleArn('shared') }, 'admin');
    await registryService.revokeBinding(h.ctx, 'invoice-review', a.bindingId, 'admin');
    const b = await registryService.createBinding(h.ctx, { agentId: 'other', stage: 'sandbox', kind: 'workload', roleArn: roleArn('shared') }, 'admin');

    expect(await registryService.activeWorkloadBinding(h.ctx, 'invoice-review', 'sandbox')).toBeUndefined();
    expect((await registryService.activeWorkloadBinding(h.ctx, 'other', 'sandbox'))?.bindingId).toBe(b.bindingId);
    // The first agent can bind a new sandbox role: the stale lock no longer blocks it.
    const fresh = await registryService.createBinding(h.ctx, { agentId: 'invoice-review', stage: 'sandbox', kind: 'workload', roleArn: roleArn('fresh') }, 'admin');
    expect((await registryService.activeWorkloadBinding(h.ctx, 'invoice-review', 'sandbox'))?.bindingId).toBe(fresh.bindingId);
    expect((await registryService.activeWorkloadBinding(h.ctx, 'other', 'sandbox'))?.bindingId).toBe(b.bindingId);
  });
});

describe('malformed client input is a 4xx, not a 500', () => {
  it('rejects a malformed audit cursor with 422', async () => {
    const h = await setup();
    for (const cursor of ['abc', Buffer.from('{"day":1}').toString('base64url'), Buffer.from('{"day":"x","sk":"y"}').toString('base64url')]) {
      const r = await h.as('admin').get(`/api/v1/audit?cursor=${cursor}`);
      expect(r.status, r.text).toBe(422);
      expect(r.body.error.code).toBe('validation_failed');
    }
    expect((await h.as('admin').get('/api/v1/audit-export?cursor=abc')).status).toBe(422);
  });

  it('rejects a malformed store cursor with a validation error', async () => {
    const s = new InMemoryTableStore();
    await expect(s.query('runs', { pk: 'Q', cursor: 'not-json' })).rejects.toMatchObject({ code: 'validation_failed', status: 422 });
    const h = await setup();
    await registerAgent(h);
    const r = await h.as('cto').get('/api/v1/agents/invoice-review/runs?cursor=abc');
    expect(r.status, r.text).toBe(422);
  });

  it('treats malformed percent-encoding in a path as an unknown route', async () => {
    expect(matchRoute('GET', '/api/v1/agents/%E0%A4%A')).toBeUndefined();
    const h = await setup();
    const r = await h.as('admin').get('/api/v1/agents/%E0%A4%A');
    expect(r.status).toBe(404);
  });

  it('accepts only plain decimal revision numbers', async () => {
    const h = await setup();
    for (const rev of ['1e0', '0x1', '01', '1.0', '0']) {
      const r = await h.as('admin').get(`/api/v1/config/organisation/revisions/${rev}`);
      expect(r.status, rev).toBe(422);
    }
    expect((await h.as('admin').get('/api/v1/config/organisation/revisions/1')).status).toBe(200);
  });
});

describe('route-level permission checks', () => {
  it('without a resource, answers whether the permission is held in any scope (owner-scoped grants included)', () => {
    const grant = (ownedAgentsOnly: boolean) => ({ role: 'agent_owner', permissions: new Set(['agents.write']), businessUnits: new Set(['finance']), ownedAgentsOnly });
    const p = (ownedAgentsOnly: boolean) => ({ userId: 'u', grants: [grant(ownedAgentsOnly)] }) as unknown as HumanPrincipal;
    expect(can(p(true), 'agents.write')).toBe(true);
    expect(can(p(false), 'agents.write')).toBe(true);
    expect(can(p(true), 'agents.read')).toBe(false);
    // Object-level checks still apply the owner restriction.
    expect(can(p(true), 'agents.write', { businessUnitId: 'finance', ownerUserIds: ['someone-else'] })).toBe(false);
    expect(can(p(true), 'agents.write', { businessUnitId: 'finance', ownerUserIds: ['u'] })).toBe(true);
  });
});

