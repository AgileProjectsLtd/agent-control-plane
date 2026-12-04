// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { InMemoryBlobStore, InMemoryTableStore, silentLogger } from '@acp/core';
import { DEMO_ACCOUNT, DemoDirectory, demoInstallation, scopePrefix, workspaceContext } from '../src/index';

describe('DemoDirectory', () => {
  const dir = new DemoDirectory([
    { userId: 'demo-cfo', displayName: 'Fictional CFO', groups: ['acp-cfo'] },
    { userId: 'owner-1', displayName: 'Owner', title: 'Lead', groups: [] },
  ]);

  it('resolves fictional people with example.org addresses', async () => {
    expect(dir.simulated).toBe(true);
    expect(await dir.getUser('demo-cfo')).toEqual({ userId: 'demo-cfo', email: 'demo-cfo@example.org', enabled: true, status: 'FICTIONAL', groups: ['acp-cfo'] });
    expect(await dir.getUser('nobody')).toBeUndefined();
    expect((await dir.listUsers()).map((u) => u.userId)).toEqual(['demo-cfo', 'owner-1']);
  });

  it('refuses user administration', async () => {
    await expect(dir.invite()).rejects.toMatchObject({ code: 'forbidden', status: 403, message: 'user administration is not available in the demo' });
    await expect(dir.setGroups()).rejects.toMatchObject({ code: 'forbidden' });
  });
});

describe('workspaceContext', () => {
  it('labels the installation as a demo, keeps a per-workspace virtual clock and carries no AWS adapters', () => {
    expect(demoInstallation({ version: '1.2.3', sourceCommit: null })).toMatchObject({ accountId: DEMO_ACCOUNT, demo: true, local: false, version: '1.2.3', sourceCommit: undefined });
    expect(demoInstallation({ version: '1', sourceCommit: 'abc' }).sourceCommit).toBe('abc');
    const start = new Date('2026-11-01T00:00:00Z');
    const ctx = workspaceContext({ store: new InMemoryTableStore(), blobs: new InMemoryBlobStore(), log: silentLogger, prefix: scopePrefix('w'.repeat(24), 1), virtualNow: start, people: [], release: { version: 't', sourceCommit: null } });
    expect(Object.keys(ctx).sort()).toEqual(['blobs', 'clock', 'directory', 'installation', 'log', 'setVirtualNow', 'store']);
    const t1 = ctx.clock.now();
    t1.setUTCFullYear(1999);
    expect(ctx.clock.now().toISOString()).toBe(start.toISOString());
    const next = new Date('2026-11-02T00:00:00Z');
    ctx.setVirtualNow(next);
    next.setUTCFullYear(1999);
    expect(ctx.clock.now().toISOString()).toBe('2026-11-02T00:00:00.000Z');
  });
});
