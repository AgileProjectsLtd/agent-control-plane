// SPDX-License-Identifier: Apache-2.0
// Operator actions (runOps / createAdmin) against the local in-memory harness.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ADMIN_GROUP } from '@acp/contracts';
import { configService } from '@acp/core';
import { createHarness, REPO_ROOT } from '../../../scripts/local/harness';
import { agentCardMarkdown } from '../../../scripts/local/scenario';
import { createAdmin, runOps } from '../src/ops';

const noDefaults = () => {
  throw new Error('defaults must not be loaded');
};

async function exported(h: Awaited<ReturnType<typeof createHarness>>) {
  return ((await runOps(h.ctx, { action: 'export-config' }, noDefaults)) as { documents: Array<{ docId: string; markdown: string }> }).documents;
}

describe('runOps', () => {
  it('rejects a missing action, unknown actions and oversized imports', async () => {
    const h = await createHarness();
    await expect(runOps(h.ctx, undefined as never, noDefaults)).rejects.toThrow(/unknown ops action/);
    await expect(runOps(h.ctx, { action: 'drop-tables' } as never, noDefaults)).rejects.toThrow(/unknown ops action/);
    await expect(runOps(h.ctx, { action: 'import-config', documents: 'x', activate: false, actor: 'a' } as never, noDefaults)).rejects.toThrow(/at most 200/);
    const many = Array.from({ length: 201 }, () => ({ markdown: '' }));
    await expect(runOps(h.ctx, { action: 'import-config', documents: many, activate: false, actor: 'a' }, noDefaults)).rejects.toThrow(/at most 200/);
  });

  it('seed loads defaults lazily and is idempotent', async () => {
    const h = await createHarness();
    const docs = await exported(h);
    let loads = 0;
    const r = await runOps(h.ctx, { action: 'seed' }, () => {
      loads++;
      return docs;
    });
    expect(loads).toBe(1);
    expect(r.seeded).toEqual([]);
    expect((r.skipped as unknown[]).length).toBe(docs.length);
  });

  it('import-config skips Agent Cards and Releases and reports invalid documents without activating', async () => {
    const h = await createHarness();
    const card = agentCardMarkdown();
    const release = readFileSync(join(REPO_ROOT, 'config/templates/release.md'), 'utf8');
    const r = (await runOps(h.ctx, { action: 'import-config', documents: [{ markdown: card }, { markdown: release }], activate: true, actor: 'ops' }, noDefaults)) as {
      activated: boolean;
      results: Array<{ status: string; issues?: unknown }>;
      candidates?: unknown[];
    };
    expect(r.activated).toBe(false);
    expect(r.results.map((x) => x.status)).toEqual(['skipped', 'skipped']);
    expect(String(r.results[0]!.issues)).toMatch(/registry API/);
    expect(r.candidates).toEqual([]);

    const bad = await runOps(h.ctx, { action: 'import-config', documents: [null as never, { markdown: card }], activate: true, actor: 'ops' }, noDefaults);
    expect(bad.activated).toBe(false);
    expect((bad.results as Array<{ status: string }>)[0]!.status).toBe('invalid');
    expect(bad).not.toHaveProperty('candidates'); // invalid input never activates or lists candidates
  });

  it('import-config uploads without activating when activate is false and sanitises the actor', async () => {
    const h = await createHarness();
    const org = (await exported(h)).find((d) => d.docId === 'organisation')!.markdown.replace('name: My Organisation', 'name: Uploaded Only');
    const r = (await runOps(h.ctx, { action: 'import-config', documents: [{ markdown: org }], activate: false, actor: 'bad actor; drop' }, noDefaults)) as {
      activated: boolean;
      candidates: Array<{ docId: string; revision: number }>;
    };
    expect(r.activated).toBe(false);
    expect(r.candidates).toEqual([{ docId: 'organisation', revision: expect.any(Number) }]);
    expect((await configService.loadActiveConfig(h.ctx)).organisation.name).toBe('My Organisation');
    const rev = await configService.loadRevision(h.ctx, 'organisation', r.candidates[0]!.revision);
    expect(JSON.stringify(rev)).toContain('operator');
    expect(JSON.stringify(rev)).not.toContain('bad actor');
  });

  it('import-config can activate a complete configuration on an empty installation', async () => {
    const source = await exported(await createHarness());
    const h = await createHarness({ seed: false });
    expect(await configService.getManifest(h.ctx)).toBeUndefined();
    const r = await runOps(h.ctx, { action: 'import-config', documents: source.map((d) => ({ markdown: d.markdown })), activate: true, actor: 'restore' }, noDefaults);
    expect(r).toMatchObject({ activated: true, manifestRevision: 1 });
    expect((r.results as Array<{ status: string }>).every((x) => x.status === 'uploaded')).toBe(true);
    expect((await configService.loadActiveConfig(h.ctx)).organisation.name).toBe('My Organisation');
  });

  it('import-config refuses activation when the snapshot fails cross-document validation', async () => {
    const h = await createHarness();
    const roles = (await exported(h)).find((d) => d.docId === 'roles')!.markdown;
    const dangling = roles.replace("businessUnits: ['*']", "businessUnits: ['nowhere']");
    expect(dangling).not.toBe(roles);
    const r = await runOps(h.ctx, { action: 'import-config', documents: [{ markdown: dangling }], activate: true, actor: 'ops' }, noDefaults);
    expect(r.activated).toBe(false);
    expect(JSON.stringify(r.issues)).toMatch(/unknown business unit \\"nowhere\\"/);
    expect(r.results).toEqual([{ docId: 'roles', status: 'uploaded' }]);
    const active = await configService.loadActiveConfig(h.ctx);
    expect(JSON.stringify(active.roles)).not.toContain('nowhere');
  });

  it('reconcile-all skips retired agents and captures per-agent failures', async () => {
    const h = await createHarness();
    expect((await h.as('owner').post('/api/v1/agents', { markdown: agentCardMarkdown() })).status).toBe(201);
    expect((await h.as('owner').post('/api/v1/agents', { markdown: agentCardMarkdown({ id: 'old-agent' }).replace('permissionsRef: invoice-review-permissions\n', '') })).status).toBe(201);
    const item = (await h.ctx.store.get('registry', 'AGENT#old-agent', 'META')) ?? h.ctx.store.dump().registry!.find((i) => i.agentId === 'old-agent' && i.gsi1pk === 'AGENTS');
    expect(item).toBeDefined();
    await h.ctx.store.put('registry', { ...item!, state: 'retired' });

    const ok = await runOps(h.ctx, { action: 'reconcile-all' }, noDefaults);
    expect(ok.reconciled).toBe(1);
    expect(ok.results).toEqual({ 'invoice-review': { sandbox: { status: 'not_configured' }, production: { status: 'not_configured' } } });

    const failing = await runOps({ ...h.ctx, iam: undefined }, { action: 'reconcile-all' }, noDefaults);
    expect(failing).toEqual({ reconciled: 1, results: { 'invoice-review': { error: 'IAM controller unavailable' } } });

    // Non-Error throws are captured without leaking their value.
    const throwing = Object.defineProperty({ ...h.ctx }, 'iam', {
      get() {
        throw 'opaque failure';
      },
    });
    expect(await runOps(throwing, { action: 'reconcile-all' }, noDefaults)).toEqual({ reconciled: 1, results: { 'invoice-review': { error: 'failed' } } });
  });

  it('aggregate accepts 1 to 366 days and otherwise uses two', async () => {
    const h = await createHarness();
    const days = async (d: unknown) => ((await runOps(h.ctx, { action: 'aggregate', days: d as number }, noDefaults)) as { days: string[] }).days.length;
    expect(await days(1)).toBe(1);
    expect(await days(366)).toBe(366);
    expect(await days(367)).toBe(2);
    expect(await days(0)).toBe(2);
    expect(await days(1.5)).toBe(2);
    expect(await days(undefined)).toBe(2);
  });

  it('doctor reports health and create-admin is routed', async () => {
    const h = await createHarness();
    expect((await runOps(h.ctx, { action: 'doctor' }, noDefaults)).checks).toBeDefined();
    expect(await runOps(h.ctx, { action: 'create-admin', email: 'admin@example.org' }, noDefaults)).toEqual({ userId: 'admin', created: false, status: 'CONFIRMED' });
  });
});

describe('createAdmin', () => {
  it('requires a directory and a valid email', async () => {
    const h = await createHarness();
    await expect(createAdmin({ ...h.ctx, directory: undefined }, 'a@example.org')).rejects.toThrow(/directory unavailable/);
    await expect(createAdmin(h.ctx, 'not-an-email')).rejects.toThrow(/valid email/);
    await expect(createAdmin(h.ctx, 42 as never)).rejects.toThrow(/valid email/);
  });

  it('adds the admin group to an existing user (case-insensitive match) without re-inviting', async () => {
    const h = await createHarness();
    const r = await createAdmin(h.ctx, 'CFO@Example.org');
    expect(r).toEqual({ userId: 'cfo', created: false, status: 'CONFIRMED' });
    expect(h.ctx.directory.users.get('cfo')!.groups).toEqual(['acp-cfo', ADMIN_GROUP]);
    const before = h.ctx.directory.users.size;
    await createAdmin(h.ctx, 'cfo@example.org');
    expect(h.ctx.directory.users.get('cfo')!.groups).toEqual(['acp-cfo', ADMIN_GROUP]);
    expect(h.ctx.directory.users.size).toBe(before);
  });

  it('invites a new administrator and audits the invitation', async () => {
    const h = await createHarness();
    const r = await createAdmin(h.ctx, 'new-admin@example.org');
    expect(r).toMatchObject({ created: true, status: 'FORCE_CHANGE_PASSWORD' });
    expect(h.ctx.directory.users.get(r.userId as string)!.groups).toEqual([ADMIN_GROUP]);
    const audits = h.ctx.store.dump().audit ?? [];
    expect(audits.some((a) => a.action === 'user.invite' && (a.target as { id?: string } | undefined)?.id === r.userId)).toBe(true);
  });
});
