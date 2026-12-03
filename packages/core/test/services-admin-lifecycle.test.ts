// SPDX-License-Identifier: Apache-2.0
// Direct tests of the admin (users, setup, status, health) and lifecycle (suspend/resume/retire) services.
import { describe, expect, it } from 'vitest';
import { ADMIN_GROUP } from '@acp/contracts';
import { createLocalContext } from '../src/local-context';
import * as adminService from '../src/services/admin';
import * as lifecycleService from '../src/services/lifecycle';
import * as registryService from '../src/services/registry';
import * as approvalService from '../src/services/approvals';
import { listAudit } from '../src/services/audit';
import { governedReleaseScenario, externalAgentRun } from '../../../scripts/local/scenario';
import { editDoc, errorOf, registerAgent, setup, testClock } from './service-fixtures';

const TODAY = '2026-12-02';
const auditActions = async (h: Awaited<ReturnType<typeof setup>>, agentId?: string) =>
  (await listAudit(h.ctx, { from: TODAY, to: TODAY, agentId, limit: 1000 }, () => true)).items.map((e) => e.action);

describe('admin: users', () => {
  it('fails closed with dependency_unavailable when no identity directory is configured', async () => {
    const h = await setup();
    const ctx = { ...h.ctx, directory: undefined };
    for (const p of [
      adminService.listUsers(ctx),
      adminService.inviteUser(ctx, { email: 'new@example.org', groups: [] }, 'admin'),
      adminService.setUserGroups(ctx, 'ceo', [], 'admin'),
    ]) {
      const e = await errorOf(p);
      expect(e).toMatchObject({ code: 'dependency_unavailable', status: 503, retryable: true });
    }
  });

  it('lists directory users', async () => {
    const h = await setup();
    const users = await adminService.listUsers(h.ctx);
    expect(users.map((u) => u.userId)).toContain('admin');
  });

  it('validates invitations: email shape, group names, mapped groups and duplicates', async () => {
    const h = await setup();
    for (const email of ['', 'no-at-sign', 'a@b', 'with space@example.org', 42]) {
      expect(await errorOf(adminService.inviteUser(h.ctx, { email: email as string, groups: [] }, 'admin'))).toMatchObject({ code: 'validation_failed', message: 'valid email required' });
    }
    expect(await errorOf(adminService.inviteUser(h.ctx, null as never, 'admin'))).toMatchObject({ code: 'validation_failed' });
    expect(await errorOf(adminService.inviteUser(h.ctx, { email: 'x@example.org', groups: ['bad group'] }, 'admin'))).toMatchObject({ message: 'invalid group name' });
    expect(await errorOf(adminService.inviteUser(h.ctx, { email: 'x@example.org', groups: [7 as never] }, 'admin'))).toMatchObject({ message: 'invalid group name' });
    expect(await errorOf(adminService.inviteUser(h.ctx, { email: 'x@example.org', groups: ['acp-unknown'] }, 'admin'))).toMatchObject({
      code: 'validation_failed',
      message: 'group acp-unknown is not mapped in roles.md',
    });
    // Duplicate detection is case-insensitive and never resets the existing invitation.
    const dup = await errorOf(adminService.inviteUser(h.ctx, { email: 'CEO@Example.org', groups: ['acp-ceo'] }, 'admin'));
    expect(dup).toMatchObject({ code: 'conflict', status: 409 });
    expect(h.ctx.directory.users.get('ceo')!.groups).toEqual(['acp-ceo']);
    expect(h.ctx.directory.users.size).toBe(8);
  });

  it('invites a user into mapped groups (or none) and audits it', async () => {
    const h = await setup({ clock: testClock(`${TODAY}T10:00:00.000Z`) });
    const u = await adminService.inviteUser(h.ctx, { email: 'new.person@example.org', groups: ['acp-approvers', ADMIN_GROUP] }, 'admin');
    expect(u).toMatchObject({ email: 'new.person@example.org', status: 'FORCE_CHANGE_PASSWORD', groups: ['acp-approvers', ADMIN_GROUP] });
    expect(h.ctx.directory.users.get(u.userId)).toBeDefined();
    const noGroups = await adminService.inviteUser(h.ctx, { email: 'other@example.org', groups: 'nope' as never }, 'admin');
    expect(noGroups.groups).toEqual([]);
    const events = (await listAudit(h.ctx, { from: TODAY, to: TODAY, action: 'user.invite', limit: 10 }, () => true)).items;
    expect(events.map((e) => e.target.id).sort()).toEqual([noGroups.userId, u.userId].sort());
    expect(events.find((e) => e.target.id === u.userId)!.details).toEqual({ groups: `acp-approvers,${ADMIN_GROUP}` });
  });

  it('validates group changes and refuses to remove the last enabled administrator', async () => {
    const h = await setup();
    expect(await errorOf(adminService.setUserGroups(h.ctx, 'ceo', 'acp-cfo' as never, 'admin'))).toMatchObject({ message: 'groups must be an array of group names' });
    expect(await errorOf(adminService.setUserGroups(h.ctx, 'ceo', ['bad/group'], 'admin'))).toMatchObject({ code: 'validation_failed' });
    expect(await errorOf(adminService.setUserGroups(h.ctx, 'ceo', ['acp-unmapped'], 'admin'))).toMatchObject({ message: 'group acp-unmapped is not mapped in roles.md' });
    expect(await errorOf(adminService.setUserGroups(h.ctx, 'nobody', ['acp-cfo'], 'admin'))).toMatchObject({ code: 'not_found', status: 404 });
    const last = await errorOf(adminService.setUserGroups(h.ctx, 'admin', ['acp-cto'], 'admin'));
    expect(last).toMatchObject({ code: 'conflict', message: 'cannot remove the last administrator' });
    expect(h.ctx.directory.users.get('admin')!.groups).toEqual([ADMIN_GROUP]);
    // A disabled second administrator does not count.
    const second = h.ctx.directory.add('admin2', 'admin2@example.org', [ADMIN_GROUP]);
    second.enabled = false;
    expect(await errorOf(adminService.setUserGroups(h.ctx, 'admin', ['acp-cto'], 'admin'))).toMatchObject({ code: 'conflict' });
    second.enabled = true;
    const updated = await adminService.setUserGroups(h.ctx, 'admin', ['acp-cto'], 'admin2');
    expect(updated.groups).toEqual(['acp-cto']);
    // Non-admin changes are unrestricted by the last-admin rule.
    expect((await adminService.setUserGroups(h.ctx, 'ceo', ['acp-ceo', 'acp-cfo'], 'admin2')).groups).toEqual(['acp-ceo', 'acp-cfo']);
  });
});

describe('admin: setup wizard', () => {
  it('tracks explicit and derived step completion', async () => {
    const clock = testClock(`${TODAY}T10:00:00.000Z`);
    const h = await setup({ clock });
    const initial = await adminService.getSetup(h.ctx);
    expect(initial.complete).toBe(false);
    expect(initial.steps.map((s) => s.id)).toEqual([...adminService.SETUP_STEPS]);
    expect(initial.steps.every((s) => !s.completed)).toBe(true);
    expect(await errorOf(adminService.completeSetupStep(h.ctx, 'not-a-step', 'admin'))).toMatchObject({ code: 'validation_failed', message: 'unknown setup step' });

    const after = await adminService.completeSetupStep(h.ctx, 'confirm-organisation', 'admin');
    expect(after.steps.find((s) => s.id === 'confirm-organisation')).toEqual({ id: 'confirm-organisation', completed: true, by: 'admin', at: `${TODAY}T10:00:00.000Z` });
    for (const s of adminService.SETUP_STEPS.filter((x) => x !== 'register-agent')) await adminService.completeSetupStep(h.ctx, s, 'admin');
    expect((await adminService.getSetup(h.ctx)).complete).toBe(false);
    // Registering an agent completes the derived step.
    await registerAgent(h);
    const done = await adminService.getSetup(h.ctx);
    expect(done.steps.find((s) => s.id === 'register-agent')).toMatchObject({ completed: true, by: undefined });
    expect(done.complete).toBe(true);
    expect(await auditActions(h)).toContain('setup.step');
  });
});

describe('admin: installation status', () => {
  it('reports degraded features for the default seeded installation', async () => {
    const h = await setup();
    const s = await adminService.installationStatus(h.ctx);
    expect(s).toMatchObject({ installationName: 'acp', region: 'us-east-1', inferenceMode: 'demo', stageLabel: 'prod', setupComplete: false, demo: false });
    expect(s.configRevision).toBeGreaterThan(0);
    expect(s.degraded.map((d) => d.feature)).toEqual(['live-inference', 'budgets', 'real-email', 'iam-controller']);
    expect(s.degraded[0]!.reason).toMatch(/demo inference mode/);
  });

  it('reports live mode without an enabled Bedrock model, and no IAM simulation finding without a simulated controller', async () => {
    const h = await setup();
    await editDoc(h, 'deployment', (md) => md.replace('inferenceMode: demo', 'inferenceMode: live').replace('sesEnabled: false', 'sesEnabled: true'));
    await editDoc(h, 'budgets', (md) => md.replace('confirmedByAdministrator: false', 'confirmedByAdministrator: true'));
    const s = await adminService.installationStatus({ ...h.ctx, iam: undefined });
    expect(s.inferenceMode).toBe('live');
    expect(s.degraded).toEqual([{ feature: 'live-inference', reason: 'no Bedrock model enabled' }]);
  });

  it('falls back to a fail-closed status when the active configuration is unavailable', async () => {
    const ctx = createLocalContext({ installation: { installationName: 'unseeded', sourceCommit: 'abc' } });
    const s = await adminService.installationStatus(ctx);
    expect(s).toEqual({
      installationName: 'unseeded',
      region: 'us-east-1',
      version: '0.1.0-local',
      stageLabel: 'unknown',
      inferenceMode: 'demo',
      demoMode: false,
      configRevision: 0,
      setupComplete: false,
      degraded: [{ feature: 'configuration', reason: 'active configuration unavailable; controlled actions fail closed' }],
    });
  });
});

describe('admin: health', () => {
  it('reports each check for a fresh installation', async () => {
    const clock = testClock(`${TODAY}T10:00:00.000Z`);
    const h = await setup({ clock });
    const r = await adminService.health(h.ctx);
    const byName = Object.fromEntries(r.checks.map((c) => [c.name, c]));
    expect(byName['config-manifest']).toMatchObject({ ok: true });
    expect(byName['config-manifest']!.detail).toMatch(/^revision \d+, \d+ documents$/);
    expect(byName['config-verification']).toMatchObject({ ok: true });
    expect(byName.aggregates).toEqual({ name: 'aggregates', ok: false, detail: 'never computed' });
    expect(byName['ambiguous-reservations']).toMatchObject({ ok: true, detail: '0 reservations await operator reconciliation' });
    expect(byName.outbox).toMatchObject({ ok: true, detail: '0 pending dispatches' });
    expect(byName['iam-controller']).toEqual({ name: 'iam-controller', ok: true, detail: 'simulated' });
    expect(byName['bedrock-invocation-logging']).toMatchObject({ ok: true, detail: 'not needed in demo inference mode' });
    expect(byName['bedrock-log-reconciliation']).toMatchObject({ ok: true, detail: 'no invocation-log objects processed yet' });
    expect(r.ok).toBe(false);
    expect(r.bedrockLogs).toBeNull();
    expect(r.status.installationName).toBe('acp');
  });

  it('turns healthy with fresh aggregates and flags ambiguous reservations, pending outbox entries and missing IAM', async () => {
    const clock = testClock(`${TODAY}T10:00:00.000Z`);
    const h = await setup({ clock });
    await h.ctx.store.put('aggregates', { pk: 'WATERMARK', sk: 'META', computedAt: `${TODAY}T09:55:00.000Z` });
    await h.ctx.store.put('registry', { pk: 'INSTALLATION', sk: 'BEDROCK_LOGS', lastRecordAt: `${TODAY}T09:00:00.000Z`, lastSummary: { records: 3 } });
    const healthy = await adminService.health(h.ctx);
    expect(healthy.checks.find((c) => c.name === 'aggregates')).toMatchObject({ ok: true, detail: 'last computed 5 minutes ago' });
    expect(healthy.ok).toBe(true);
    expect(healthy.bedrockLogs).toEqual({ lastRecordAt: `${TODAY}T09:00:00.000Z`, lastSummary: { records: 3 } });
    expect(healthy.checks.find((c) => c.name === 'bedrock-log-reconciliation')!.detail).toBe(`last log object processed ${TODAY}T09:00:00.000Z`);

    clock.advance(20 * 60_000);
    await h.ctx.store.put('ledger', { pk: 'RES#x', sk: 'META', gsi1pk: 'RES#ambiguous', gsi1sk: 'x' });
    await h.ctx.store.put('outbox', { pk: 'OUTBOX#a', sk: 'META', status: 'pending', gsi1pk: 'OUTBOX#pending', gsi1sk: 'a' });
    await h.ctx.store.put('outbox', { pk: 'OUTBOX#b', sk: 'META', status: 'done', gsi1pk: 'OUTBOX#pending', gsi1sk: 'b' });
    const r = await adminService.health({ ...h.ctx, iam: undefined });
    const byName = Object.fromEntries(r.checks.map((c) => [c.name, c]));
    expect(byName.aggregates).toMatchObject({ ok: false, detail: 'last computed 25 minutes ago' });
    expect(byName['ambiguous-reservations']).toMatchObject({ ok: false, detail: '1 reservations await operator reconciliation' });
    expect(byName.outbox).toMatchObject({ ok: false, detail: '1 pending dispatches' });
    expect(byName['iam-controller']).toEqual({ name: 'iam-controller', ok: false, detail: 'unavailable' });
    expect(r.ok).toBe(false);
  });

  it('requires verified Bedrock invocation logging in live inference mode', async () => {
    const h = await setup();
    await editDoc(h, 'deployment', (md) => md.replace('inferenceMode: demo', 'inferenceMode: live'));
    const never = await adminService.health(h.ctx);
    expect(never.checks.find((c) => c.name === 'bedrock-invocation-logging')).toMatchObject({ ok: false, detail: 'never checked' });
    await h.ctx.store.put('registry', { pk: 'INSTALLATION', sk: 'BEDROCK_LOGGING', verified: false, simulated: true, detail: 'sim' });
    const unverified = await adminService.health(h.ctx);
    expect(unverified.checks.find((c) => c.name === 'bedrock-invocation-logging')).toMatchObject({ ok: false, detail: 'not verified (simulated): sim' });
    await h.ctx.store.put('registry', { pk: 'INSTALLATION', sk: 'BEDROCK_LOGGING', verified: true, detail: 'ok' });
    const verified = await adminService.health(h.ctx);
    expect(verified.checks.find((c) => c.name === 'bedrock-invocation-logging')).toMatchObject({ ok: true, detail: 'verified: ok' });
  });

  it('reports a missing manifest and failed verification without throwing', async () => {
    const ctx = createLocalContext();
    const r = await adminService.health(ctx);
    const byName = Object.fromEntries(r.checks.map((c) => [c.name, c]));
    expect(byName['config-manifest']).toMatchObject({ ok: false, detail: 'missing' });
    expect(byName['config-verification']).toMatchObject({ ok: false, detail: 'no active configuration; run installation seeding' });
    expect(r.status.degraded[0]!.feature).toBe('configuration');
    expect(r.ok).toBe(false);
  });

  it('tolerates a storage outage in the auxiliary checks', async () => {
    const h = await setup();
    h.ctx.store.unavailable = true;
    const r = await adminService.health(h.ctx);
    const byName = Object.fromEntries(r.checks.map((c) => [c.name, c]));
    expect(byName['config-verification']).toMatchObject({ ok: false, detail: 'authoritative storage unavailable' });
    expect(byName.aggregates).toMatchObject({ ok: false, detail: 'never computed' });
    expect(byName['ambiguous-reservations']!.ok).toBe(true);
    expect(r.status.degraded[0]!.feature).toBe('configuration');
  });
});

describe('lifecycle: suspend', () => {
  it('validates the reason', async () => {
    const h = await setup();
    await registerAgent(h);
    for (const reason of ['', '  ab  ', 'x'.repeat(501), 42 as never]) {
      expect(await errorOf(lifecycleService.suspendAgent(h.ctx, 'invoice-review', reason, 'cto'))).toMatchObject({ code: 'validation_failed', status: 422 });
    }
    expect((await registryService.requireAgent(h.ctx, 'invoice-review')).state).toBe('draft');
  });

  it('suspends, is idempotent when already suspended, and 404s for unknown agents', async () => {
    const clock = testClock(`${TODAY}T10:00:00.000Z`);
    const h = await setup({ clock });
    await registerAgent(h);
    const r = await lifecycleService.suspendAgent(h.ctx, 'invoice-review', 'incident 42', 'cto', 'req-1');
    expect(r.agent).toMatchObject({ state: 'suspended', previousState: 'draft', suspendedReason: 'incident 42', suspendedAt: `${TODAY}T10:00:00.000Z`, revision: 2 });
    expect(r.cancelledApprovals).toBe(0);
    expect(r.notice).toBe(lifecycleService.SUSPENSION_NOTICE);
    const again = await lifecycleService.suspendAgent(h.ctx, 'invoice-review', 'second reason', 'cto');
    expect(again.agent).toMatchObject({ state: 'suspended', suspendedReason: 'incident 42', revision: 2 });
    expect(await errorOf(lifecycleService.suspendAgent(h.ctx, 'ghost', 'reason', 'cto'))).toMatchObject({ code: 'not_found' });
    expect((await auditActions(h, 'invoice-review')).filter((a) => a === 'agent.suspend')).toHaveLength(2);
  });

  it('refuses to suspend a retired agent', async () => {
    const h = await setup();
    await registerAgent(h);
    await lifecycleService.retireAgent(h.ctx, 'invoice-review', 'cto');
    expect(await errorOf(lifecycleService.suspendAgent(h.ctx, 'invoice-review', 'reason', 'cto'))).toMatchObject({ code: 'conflict', message: 'agent is retired' });
  });

  it('cancels pending approvals and their actions', async () => {
    const h = await setup();
    const s = await governedReleaseScenario(h);
    const run = await externalAgentRun(h, s.prodRoleArn, s.prodRoleId, 'k');
    const r = await lifecycleService.suspendAgent(h.ctx, s.agentId, 'stop now', 'cto');
    expect(r.cancelledApprovals).toBe(1);
    const ap = await approvalService.getApprovalItem(h.ctx, run.approvalId!);
    expect(ap).toMatchObject({ state: 'cancelled', dispatch: { status: 'cancelled', reason: 'agent_suspended' } });
    const action = await h.ctx.store.get('runs', `RUN#${run.runId}`, `ACTION#${run.approvalActionId}`);
    expect(action).toMatchObject({ status: 'cancelled', reason: 'agent_suspended' });
    // Resume restores the previous state.
    const resumed = await lifecycleService.resumeAgent(h.ctx, s.agentId, 'cto');
    expect(resumed).toMatchObject({ state: 'production_active', previousState: undefined, suspendedReason: undefined });
  });
});

describe('lifecycle: resume and retire', () => {
  it('rejects resuming an agent that is not suspended', async () => {
    const h = await setup();
    await registerAgent(h);
    expect(await errorOf(lifecycleService.resumeAgent(h.ctx, 'invoice-review', 'cto'))).toMatchObject({ code: 'conflict', message: 'agent is not suspended' });
    expect(await errorOf(lifecycleService.resumeAgent(h.ctx, 'ghost', 'cto'))).toMatchObject({ code: 'not_found' });
  });

  it('blocks resume on critical IAM drift and when configuration cannot load', async () => {
    const h = await setup({ clock: testClock(`${TODAY}T10:00:00.000Z`) });
    await registerAgent(h);
    await lifecycleService.suspendAgent(h.ctx, 'invoice-review', 'drift found', 'cto');
    await h.ctx.store.put('registry', { pk: 'AGENT#invoice-review', sk: 'IAM#production', agentId: 'invoice-review', stage: 'production', drift: { status: 'drifted', critical: true, findings: [] }, revision: 1 });
    expect(await errorOf(lifecycleService.resumeAgent(h.ctx, 'invoice-review', 'cto'))).toMatchObject({ code: 'conflict', message: 'cannot resume: critical IAM drift on production role; reconcile first' });
    await h.ctx.store.put('registry', { pk: 'AGENT#invoice-review', sk: 'IAM#production', agentId: 'invoice-review', stage: 'production', drift: { status: 'in_sync', critical: false, findings: [] }, revision: 2 });
    const manifest = await h.ctx.store.get('config', 'MANIFEST', 'ACTIVE');
    await h.ctx.store.delete('config', 'MANIFEST', 'ACTIVE');
    expect(await errorOf(lifecycleService.resumeAgent(h.ctx, 'invoice-review', 'cto'))).toMatchObject({ code: 'config_unavailable' });
    await h.ctx.store.put('config', manifest!);
    const resumed = await lifecycleService.resumeAgent(h.ctx, 'invoice-review', 'cto', 'req');
    expect(resumed).toMatchObject({ state: 'draft', suspendedAt: undefined });
    expect(await auditActions(h, 'invoice-review')).toContain('agent.resume');
  });

  it('defaults to draft when the previous state is unknown', async () => {
    const h = await setup();
    const a = await registerAgent(h);
    await h.ctx.store.put('registry', { ...a, state: 'suspended', revision: a.revision + 1 });
    expect((await lifecycleService.resumeAgent(h.ctx, 'invoice-review', 'cto')).state).toBe('draft');
  });

  it('retires once and keeps retirement idempotent', async () => {
    const h = await setup();
    await registerAgent(h);
    const r = await lifecycleService.retireAgent(h.ctx, 'invoice-review', 'cto', 'req');
    expect(r).toMatchObject({ state: 'retired', previousState: 'draft', revision: 2 });
    const again = await lifecycleService.retireAgent(h.ctx, 'invoice-review', 'cto');
    expect(again).toMatchObject({ state: 'retired', previousState: 'draft', revision: 2 });
    expect(await errorOf(lifecycleService.resumeAgent(h.ctx, 'invoice-review', 'cto'))).toMatchObject({ message: 'agent is not suspended' });
  });
});

describe('lifecycle: bulk suspend', () => {
  it('requires exactly one selector', async () => {
    const h = await setup();
    for (const sel of [{}, { businessUnitId: 'finance', modelRef: 'demo-model' }, null as never, { businessUnitId: undefined }]) {
      expect(await errorOf(lifecycleService.bulkSuspend(h.ctx, sel, 'reason', 'cto', () => true))).toMatchObject({
        code: 'validation_failed',
        message: 'exactly one of businessUnitId, modelRef or toolId is required',
      });
    }
  });

  it('suspends matching agents, skips out-of-scope and already-suspended ones, and ignores retired agents', async () => {
    const h = await setup();
    await registerAgent(h, 'fin-a');
    await registerAgent(h, 'fin-b');
    await registerAgent(h, 'fin-suspended');
    await registerAgent(h, 'fin-retired');
    await registerAgent(h, 'ops-a', { businessUnitId: 'operations' });
    await lifecycleService.suspendAgent(h.ctx, 'fin-suspended', 'earlier', 'cto');
    await lifecycleService.retireAgent(h.ctx, 'fin-retired', 'cto');

    const r = await lifecycleService.bulkSuspend(h.ctx, { businessUnitId: 'finance', modelRef: undefined }, 'finance incident', 'cto', (a) => a.agentId !== 'fin-b');
    expect(r.suspended).toEqual(['fin-a']);
    expect(r.skipped.sort()).toEqual(['fin-b', 'fin-suspended']);
    expect(r.notice).toBe(lifecycleService.SUSPENSION_NOTICE);
    expect((await registryService.requireAgent(h.ctx, 'fin-a')).suspendedReason).toBe('finance incident');
    expect((await registryService.requireAgent(h.ctx, 'ops-a')).state).toBe('draft');
    expect((await registryService.requireAgent(h.ctx, 'fin-retired')).state).toBe('retired');

    const byTool = await lifecycleService.bulkSuspend(h.ctx, { toolId: 'fixture-invoices' }, 'tool incident', 'cto', () => true);
    expect(byTool.suspended.sort()).toEqual(['fin-b', 'ops-a']);
    expect(byTool.skipped.sort()).toEqual(['fin-a', 'fin-suspended']);
    const byModel = await lifecycleService.bulkSuspend(h.ctx, { modelRef: 'no-such-model' }, 'model incident', 'cto', () => true);
    expect(byModel).toMatchObject({ suspended: [], skipped: [] });
  });
});
