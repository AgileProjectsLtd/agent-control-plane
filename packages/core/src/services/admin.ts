// SPDX-License-Identifier: Apache-2.0
// User administration (admin invitation only), setup wizard state and installation health.
import { ADMIN_GROUP, type InstallationStatus } from '@acp/contracts';
import type { AppContext } from '../ports';
import { AcpError, conflict, invalid } from '../errors';
import { audit } from './audit';
import { getManifest, loadActiveConfig } from './config';
import { listAgentItems } from './registry';
import { queryAll } from '../store';

const GROUP_RE = /^[A-Za-z0-9_.-]{1,128}$/;
const EMAIL_RE = /^[^@\s]{1,64}@[^@\s]{1,255}\.[^@\s]{2,}$/;

export async function listUsers(ctx: AppContext) {
  if (!ctx.directory) throw new AcpError('dependency_unavailable', 'identity directory unavailable', { status: 503 });
  return ctx.directory.listUsers();
}

export async function inviteUser(ctx: AppContext, body: { email: string; groups: string[] }, actor: string) {
  if (!ctx.directory) throw new AcpError('dependency_unavailable', 'identity directory unavailable', { status: 503 });
  if (typeof body?.email !== 'string' || !EMAIL_RE.test(body.email)) throw invalid('valid email required');
  const groups = Array.isArray(body.groups) ? body.groups : [];
  if (groups.some((g) => typeof g !== 'string' || !GROUP_RE.test(g))) throw invalid('invalid group name');
  const config = await loadActiveConfig(ctx);
  const known = new Set([...config.roles.groupBindings.map((g) => g.group), ADMIN_GROUP]);
  for (const g of groups) if (!known.has(g)) throw invalid(`group ${g} is not mapped in roles.md`);
  const existing = (await ctx.directory.listUsers()).find((u) => u.email.toLowerCase() === body.email.toLowerCase());
  if (existing) throw conflict('a user with this email already exists; existing invitations are not reset');
  const user = await ctx.directory.invite(body.email, groups);
  await audit(ctx, { actor: { type: 'human', id: actor }, action: 'user.invite', target: { type: 'user', id: user.userId }, outcome: 'success', details: { groups: groups.join(',') } });
  return user;
}

export async function setUserGroups(ctx: AppContext, userId: string, groups: string[], actor: string) {
  if (!ctx.directory) throw new AcpError('dependency_unavailable', 'identity directory unavailable', { status: 503 });
  if (!Array.isArray(groups) || groups.some((g) => typeof g !== 'string' || !GROUP_RE.test(g))) throw invalid('groups must be an array of group names');
  const config = await loadActiveConfig(ctx);
  const known = new Set([...config.roles.groupBindings.map((g) => g.group), ADMIN_GROUP]);
  for (const g of groups) if (!known.has(g)) throw invalid(`group ${g} is not mapped in roles.md`);
  const users = await ctx.directory.listUsers();
  const target = users.find((u) => u.userId === userId);
  if (!target) throw new AcpError('not_found', 'user not found', { status: 404 });
  if (target.groups.includes(ADMIN_GROUP) && !groups.includes(ADMIN_GROUP)) {
    const admins = users.filter((u) => u.enabled && u.groups.includes(ADMIN_GROUP));
    if (admins.length <= 1) throw conflict('cannot remove the last administrator');
  }
  const user = await ctx.directory.setGroups(userId, groups);
  await audit(ctx, { actor: { type: 'human', id: actor }, action: 'user.groups', target: { type: 'user', id: userId }, outcome: 'success', details: { groups: groups.join(',') } });
  return user;
}

export const SETUP_STEPS = ['confirm-organisation', 'review-baseline', 'configure-model', 'inference-mode', 'sandbox-example', 'invite-users', 'register-agent'] as const;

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
  const degraded: InstallationStatus['degraded'] = [];
  let config;
  try {
    config = await loadActiveConfig(ctx);
  } catch {
    return {
      installationName: ctx.installation.installationName,
      region: ctx.installation.region,
      stageLabel: 'unknown',
      inferenceMode: 'demo',
      demoMode: false,
      configRevision: 0,
      setupComplete: false,
      degraded: [{ feature: 'configuration', reason: 'active configuration unavailable; controlled actions fail closed' }],
      version: ctx.installation.version,
    };
  }
  const bedrockModels = config.models.models.filter((m) => m.provider === 'aws-bedrock' && m.enabled);
  if (config.deployment.inferenceMode === 'demo') degraded.push({ feature: 'live-inference', reason: 'demo inference mode: only the synthetic model is available' });
  else if (bedrockModels.length === 0) degraded.push({ feature: 'live-inference', reason: 'no Bedrock model enabled' });
  if (!config.budgets.confirmedByAdministrator) degraded.push({ feature: 'budgets', reason: 'budget amounts not yet confirmed by an administrator; live inference blocked' });
  if (!config.deployment.sesEnabled) degraded.push({ feature: 'real-email', reason: 'SES disabled (simulated email only)' });
  if (ctx.iam?.simulated) degraded.push({ feature: 'iam-controller', reason: 'simulated IAM controller (local/demo): no AWS enforcement evidence' });
  const setup = await getSetup(ctx);
  return {
    installationName: ctx.installation.installationName,
    region: ctx.installation.region,
    stageLabel: config.deployment.stageLabel,
    inferenceMode: config.deployment.inferenceMode,
    demoMode: config.deployment.demoMode,
    configRevision: config.revision,
    setupComplete: setup.complete,
    degraded,
    version: ctx.installation.version,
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
  const ambiguous = await queryAll(ctx.store, 'ledger', { index: 'gsi1', pk: 'RES#ambiguous' }, 100).catch(() => []);
  checks.push({ name: 'ambiguous-reservations', ok: ambiguous.length === 0, detail: `${ambiguous.length} reservations await operator reconciliation` });
  const stuck = await queryAll(ctx.store, 'outbox', { index: 'gsi1', pk: 'OUTBOX#pending' }, 100).catch(() => []);
  checks.push({ name: 'outbox', ok: stuck.filter((o) => o.status === 'pending').length === 0, detail: `${stuck.filter((o) => o.status === 'pending').length} pending dispatches` });
  checks.push({ name: 'iam-controller', ok: Boolean(ctx.iam), detail: ctx.iam ? (ctx.iam.simulated ? 'simulated' : 'AWS IAM') : 'unavailable' });
  // Bedrock invocation logging feeds the independent check of model calls. It only matters with live inference.
  const live = await loadActiveConfig(ctx).then((c) => c.deployment.inferenceMode === 'live').catch(() => false);
  const logging = await ctx.store.get('registry', 'INSTALLATION', 'BEDROCK_LOGGING').catch(() => undefined);
  checks.push({
    name: 'bedrock-invocation-logging',
    ok: !live || logging?.verified === true,
    detail: logging ? `${logging.verified ? 'verified' : 'not verified'}${logging.simulated ? ' (simulated)' : ''}: ${String(logging.detail ?? '')}` : live ? 'never checked' : 'not needed in demo inference mode',
  });
  const bedrockLogs = await ctx.store.get('registry', 'INSTALLATION', 'BEDROCK_LOGS').catch(() => undefined);
  checks.push({ name: 'bedrock-log-reconciliation', ok: true, detail: bedrockLogs ? `last log object processed ${String(bedrockLogs.lastRecordAt)}` : 'no invocation-log objects processed yet' });
  return {
    ok: checks.every((c) => c.ok),
    checks,
    status: await installationStatus(ctx),
    bedrockLogs: bedrockLogs ? { lastRecordAt: bedrockLogs.lastRecordAt as string, lastSummary: bedrockLogs.lastSummary } : null,
  };
}
