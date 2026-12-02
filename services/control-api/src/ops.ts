// SPDX-License-Identifier: Apache-2.0
// Operator actions invoked directly with AWS credentials (lambda:InvokeFunction on this
// function is an administrator/break-glass permission). Never routed through API Gateway.
import { createAwsContext, type Env } from '@acp/aws-adapters';
import { ADMIN_GROUP, type OpsAction } from '@acp/contracts';
import { validateMarkdown } from '@acp/config';
import { adminService, audit, configService, permissionService, registryService, reportingService, type AppContext } from '@acp/core';
import { loadBundledDefaults, type DefaultDocument } from './defaults';

export async function runOps(ctx: AppContext, event: OpsAction, defaults: () => DefaultDocument[]): Promise<Record<string, unknown>> {
  switch (event?.action) {
    case 'seed':
      return { ...(await configService.seedDefaults(ctx, defaults(), 'system')) };
    case 'doctor':
      return adminService.health(ctx);
    case 'export-config':
      return { documents: await configService.exportActive(ctx) };
    case 'import-config': {
      if (!Array.isArray(event.documents) || event.documents.length > 200) throw new Error('documents must be an array of at most 200 items');
      const actor = typeof event.actor === 'string' && /^[A-Za-z0-9@._:+-]{1,128}$/.test(event.actor) ? `operator:${event.actor}` : 'operator';
      const manifest = await configService.getManifest(ctx);
      const candidates: Array<{ docId: string; revision: number }> = [];
      const results: Array<{ docId?: string; status: string; issues?: unknown }> = [];
      for (const d of event.documents) {
        const v = validateMarkdown(String(d?.markdown ?? ''));
        if (!v.valid || !v.document) {
          results.push({ status: 'invalid', issues: v.issues });
          continue;
        }
        if (v.document.kind === 'AgentCard' || v.document.kind === 'Release') {
          results.push({ docId: v.document.docId, status: 'skipped', issues: 'Agent Cards and releases are imported through the registry API' });
          continue;
        }
        if (manifest?.documents[v.document.docId]?.hash === v.document.hash) {
          results.push({ docId: v.document.docId, status: 'unchanged' });
          continue;
        }
        const up = await configService.uploadRevision(ctx, String(d.markdown), actor, { expectedDocId: v.document.docId });
        candidates.push({ docId: up.meta.docId, revision: up.meta.revision });
        results.push({ docId: up.meta.docId, status: 'uploaded' });
      }
      if (results.some((r) => r.status === 'invalid')) return { activated: false, results };
      if (!event.activate || candidates.length === 0) return { activated: false, results, candidates };
      const report = await configService.validateCandidates(ctx, candidates);
      if (!report.valid) return { activated: false, results, issues: report.issues };
      const m = await configService.activate(ctx, candidates, manifest?.revision ?? 0, actor, { reason: 'operator import' });
      return { activated: true, manifestRevision: m.revision, results };
    }
    case 'reconcile-all': {
      const agents = await registryService.listAgentItems(ctx);
      const out: Record<string, unknown> = {};
      for (const a of agents) {
        if (a.state === 'retired') continue;
        try {
          out[a.agentId] = await permissionService.reconcile(ctx, a.agentId, 'system');
        } catch (e) {
          out[a.agentId] = { error: e instanceof Error ? e.message : 'failed' };
        }
      }
      return { reconciled: Object.keys(out).length, results: out };
    }
    case 'aggregate': {
      const days = Number.isInteger(event.days) && event.days! > 0 && event.days! <= 366 ? event.days! : 2;
      return reportingService.runAggregation(ctx, days);
    }
    case 'create-admin':
      return createAdmin(ctx, event.email);
    default:
      throw new Error('unknown ops action');
  }
}

/** Creates the first administrator, or ensures admin group membership. Never resets an existing invitation. */
export async function createAdmin(ctx: AppContext, email: string): Promise<Record<string, unknown>> {
  if (!ctx.directory) throw new Error('directory unavailable');
  if (typeof email !== 'string' || !/^[^@\s]{1,64}@[^@\s]{1,255}\.[^@\s]{2,}$/.test(email)) throw new Error('valid email required');
  const existing = (await ctx.directory.listUsers()).find((u) => u.email.toLowerCase() === email.toLowerCase());
  if (existing) {
    if (!existing.groups.includes(ADMIN_GROUP)) await ctx.directory.setGroups(existing.userId, [...existing.groups, ADMIN_GROUP]);
    return { userId: existing.userId, created: false, status: existing.status };
  }
  const user = await ctx.directory.invite(email, [ADMIN_GROUP]);
  await audit(ctx, { actor: { type: 'system', id: 'installer' }, action: 'user.invite', target: { type: 'user', id: user.userId }, outcome: 'success', details: { groups: ADMIN_GROUP } });
  return { userId: user.userId, created: true, status: user.status };
}

export const handler = async (event: OpsAction, context?: { invokedFunctionArn?: string }) => {
  const ctx = createAwsContext(process.env as Env, { iam: true, directory: true }, context?.invokedFunctionArn);
  return runOps(ctx, event, loadBundledDefaults);
};
