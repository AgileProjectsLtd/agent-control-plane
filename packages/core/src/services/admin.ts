// SPDX-License-Identifier: Apache-2.0
// User administration (admin invitation only), setup wizard state and installation health.
import { ADMIN_GROUP, type InstallationStatus } from '@acp/contracts';
import type { AppContext, IdentityDirectory } from '../ports';
import { AcpError, conflict, invalid, notFound } from '../errors';
import { audit } from './audit';
import { getManifest, loadActiveConfig } from './config';
import { listAgentItems } from './registry';

const GROUP_RE = /^[A-Za-z0-9_.-]{1,128}$/;
/** Plausible email address (shape only). Shared with the operator `create-admin` action. */
export const EMAIL_RE = /^[^@\s]{1,64}@[^@\s]{1,255}\.[^@\s]{2,}$/;

function requireDirectory(ctx: AppContext): IdentityDirectory {
  if (!ctx.directory) throw new AcpError('dependency_unavailable', 'identity directory unavailable');
  return ctx.directory;
}

/** Every group must be mapped to a role in roles.md (or be the built-in administrator group). */
async function requireMappedGroups(ctx: AppContext, groups: string[]): Promise<void> {
  const config = await loadActiveConfig(ctx);
  const known = new Set([...config.roles.groupBindings.map((g) => g.group), ADMIN_GROUP]);
  for (const g of groups) if (!known.has(g)) throw invalid(`group ${g} is not mapped in roles.md`);
}

export async function listUsers(ctx: AppContext) {
  return requireDirectory(ctx).listUsers();
}

export async function inviteUser(ctx: AppContext, body: { email: string; groups: string[] }, actor: string) {
  const directory = requireDirectory(ctx);
  if (typeof body?.email !== 'string' || !EMAIL_RE.test(body.email)) throw invalid('valid email required');
  const groups = Array.isArray(body.groups) ? body.groups : [];
  if (groups.some((g) => typeof g !== 'string' || !GROUP_RE.test(g))) throw invalid('invalid group name');
  await requireMappedGroups(ctx, groups);
  const existing = (await directory.listUsers()).find((u) => u.email.toLowerCase() === body.email.toLowerCase());
  if (existing) throw conflict('a user with this email already exists; existing invitations are not reset');
  const user = await directory.invite(body.email, groups);
  await audit(ctx, { actor: { type: 'human', id: actor }, action: 'user.invite', target: { type: 'user', id: user.userId }, outcome: 'success', details: { groups: groups.join(',') } });
  return user;
}

export async function setUserGroups(ctx: AppContext, userId: string, groups: string[], actor: string) {
  const directory = requireDirectory(ctx);
  if (!Array.isArray(groups) || groups.some((g) => typeof g !== 'string' || !GROUP_RE.test(g))) throw invalid('groups must be an array of group names');
  await requireMappedGroups(ctx, groups);
  const users = await directory.listUsers();
  const target = users.find((u) => u.userId === userId);
  if (!target) throw notFound('user');
  if (target.groups.includes(ADMIN_GROUP) && !groups.includes(ADMIN_GROUP)) {
    const admins = users.filter((u) => u.enabled && u.groups.includes(ADMIN_GROUP));
    if (admins.length <= 1) throw conflict('cannot remove the last administrator');
  }
  const user = await directory.setGroups(userId, groups);
  await audit(ctx, { actor: { type: 'human', id: actor }, action: 'user.groups', target: { type: 'user', id: userId }, outcome: 'success', details: { groups: groups.join(',') } });
  return user;
}

export const SETUP_STEPS = ['confirm-organisation', 'review-budgets', 'invite-users', 'register-agent'] as const;

export async function getSetup(ctx: AppContext) {
  const item = await ctx.store.get('registry', 'INSTALLATION', 'SETUP');
  const completed = (item?.completed as Record<string, { by: string; at: string }>) ?? {};
  const agents = await listAgentItems(ctx);
  const derived: Record<string, boolean> = { 'register-agent': agents.length > 0 };
  return {
    steps: SETUP_STEPS.map((s) => ({ id: s, completed: Boolean(completed[s]) || Boolean(derived[s]), by: completed[s]?.by, at: completed[s]?.at })),
    complete: SETUP_STEPS.every((s) => completed[s] || derived[s]),
  };
}

export async function completeSetupStep(ctx: AppContext, step: string, actor: string) {
  if (!(SETUP_STEPS as readonly string[]).includes(step)) throw invalid('unknown setup step');
  const item = await ctx.store.get('registry', 'INSTALLATION', 'SETUP');
  const completed = { ...((item?.completed as Record<string, unknown>) ?? {}), [step]: { by: actor, at: ctx.clock.now().toISOString() } };
  await ctx.store.put('registry', { pk: 'INSTALLATION', sk: 'SETUP', completed });
  await audit(ctx, { actor: { type: 'human', id: actor }, action: 'setup.step', target: { type: 'setup', id: step }, outcome: 'success' });
  return getSetup(ctx);
}

export async function installationStatus(ctx: AppContext): Promise<InstallationStatus> {
  const base = { installationName: ctx.installation.installationName, region: ctx.installation.region, version: ctx.installation.version };
  let config;
  try {
    config = await loadActiveConfig(ctx);
  } catch {
    return {
      ...base,
      stageLabel: 'unknown',
      demoMode: false,
      configRevision: 0,
      setupComplete: false,
      degraded: [{ feature: 'configuration', reason: 'active configuration unavailable' }],
    };
  }
  const setup = await getSetup(ctx);
  return {
    ...base,
    stageLabel: config.deployment.stageLabel,
    demoMode: config.deployment.demoMode,
    configRevision: config.revision,
    setupComplete: setup.complete,
    degraded: [],
    sourceCommit: ctx.installation.sourceCommit,
    demo: ctx.installation.demo === true,
  };
}

export async function health(ctx: AppContext) {
  const checks: Array<{ name: string; ok: boolean; detail: string }> = [];
  try {
    const m = await getManifest(ctx);
    checks.push({ name: 'config-manifest', ok: Boolean(m), detail: m ? `revision ${m.revision}, ${Object.keys(m.documents).length} documents` : 'missing' });
    await loadActiveConfig(ctx);
    checks.push({ name: 'config-verification', ok: true, detail: 'all active documents verified by hash' });
  } catch (e) {
    checks.push({ name: 'config-verification', ok: false, detail: e instanceof Error ? e.message : 'failed' });
  }
  const wm = await ctx.store.get('aggregates', 'WATERMARK', 'META').catch(() => undefined);
  const age = wm ? (ctx.clock.now().getTime() - Date.parse(wm.computedAt as string)) / 60000 : null;
  checks.push({ name: 'aggregates', ok: age !== null && age < 15, detail: age === null ? 'never computed' : `last computed ${Math.round(age)} minutes ago` });
  return {
    ok: checks.every((c) => c.ok),
    checks,
    status: await installationStatus(ctx),
  };
}
