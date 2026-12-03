// SPDX-License-Identifier: Apache-2.0
// Route handlers for every route in the canonical table. Each handler performs
// object-level authorisation (IDOR prevention) in addition to route permissions.
import { kindForDocId } from '@acp/config';
import type { AgentSummary, AuditEvent, BenefitRecord, Permission, ReleaseVersion } from '@acp/contracts';
import { AcpError, conflict, forbidden, invalid, notFound } from '../errors';
import { pageParams, type RouteContext, type RouteHandler, type RouteResult } from '../http';
import { can, require as requirePerm, type HumanPrincipal } from '../rbac';
import { utcDay } from '../ids';
import { listAudit } from '../services/audit';
import * as config from '../services/config';
import * as registry from '../services/registry';
import * as releases from '../services/releases';
import * as lifecycle from '../services/lifecycle';
import * as permissions from '../services/permissions';
import * as runs from '../services/runs';
import * as gateway from '../services/gateway';
import * as modelPermits from '../services/model-permits';
import * as modelAccess from '../services/model-access';
import * as approvals from '../services/approvals';
import * as models from '../services/models';
import * as benefits from '../services/benefits';
import * as reporting from '../services/reporting';
import * as admin from '../services/admin';
import { toCsv } from '@acp/metrics';
import { queryAll } from '../store';

const human = (rc: RouteContext): HumanPrincipal => {
  if (!rc.human) throw new AcpError('unauthenticated', 'authentication required', { status: 401 });
  return rc.human;
};
const workload = (rc: RouteContext) => {
  if (!rc.workload) throw new AcpError('unauthenticated', 'authentication required', { status: 401 });
  return rc.workload;
};
const str = (v: unknown, name: string): string => {
  if (typeof v !== 'string' || v.length === 0) throw invalid(`${name} is required`);
  return v;
};

const resourceOf = (a: { businessUnitId: string; businessOwnerUserId?: string; technicalOwnerUserId?: string }) => ({
  businessUnitId: a.businessUnitId,
  ownerUserIds: [a.businessOwnerUserId, a.technicalOwnerUserId],
});

/** Loads an agent and enforces object-level scope for `permission` (404 when out of scope). */
async function scopedAgent(rc: RouteContext, permission: Permission): Promise<registry.AgentItem> {
  const a = await registry.getAgentItem(rc.ctx, rc.params.id!);
  if (!a) throw notFound('agent');
  if (!can(human(rc), 'agents.read', resourceOf(a)) && !can(human(rc), permission, resourceOf(a))) throw notFound('agent');
  requirePerm(human(rc), permission, resourceOf(a));
  return a;
}

const reportScope = (p: HumanPrincipal, permission: Permission): reporting.ReportScope => ({
  agentVisible: (a) => can(p, permission, resourceOf(a)) || can(p, 'agents.read', resourceOf(a)),
  unitVisible: (u) => can(p, permission, { businessUnitId: u }),
});

const ok = (data: unknown, status = 200, meta?: Record<string, unknown>): RouteResult => ({ status, data, meta });

export const handlers: Record<string, RouteHandler> = {
  // ---------------- identity, setup, health ----------------
  'GET /api/v1/me': async (rc) => {
    const p = human(rc);
    return ok({
      userId: p.userId,
      email: p.email,
      groups: p.groups,
      roles: p.roles,
      permissions: [...p.permissions].sort(),
      businessUnits: p.grants.some((g) => g.businessUnits === '*') ? '*' : [...new Set(p.grants.flatMap((g) => (g.businessUnits === '*' ? [] : [...g.businessUnits])))],
      installation: await admin.installationStatus(rc.ctx),
    });
  },
  'GET /api/v1/health': async (rc) => ok(await admin.health(rc.ctx)),
  'GET /api/v1/setup': async (rc) => ok(await admin.getSetup(rc.ctx)),
  'POST /api/v1/setup/steps/{step}': async (rc) => ok(await admin.completeSetupStep(rc.ctx, rc.params.step!, human(rc).userId)),
  'GET /api/v1/users': async (rc) => ok(await admin.listUsers(rc.ctx)),
  'POST /api/v1/users': async (rc) => ok(await admin.inviteUser(rc.ctx, rc.body as never, human(rc).userId), 201),
  'PUT /api/v1/users/{userId}/groups': async (rc) => ok(await admin.setUserGroups(rc.ctx, rc.params.userId!, rc.body.groups as string[], human(rc).userId)),

  // ---------------- agents ----------------
  'GET /api/v1/agents': async (rc) => {
    const p = human(rc);
    const q = rc.req.query;
    const { limit, cursor } = pageParams(q);
    let items = (await registry.listAgentItems(rc.ctx)).filter((a) => can(p, 'agents.read', resourceOf(a)));
    if (q.state) items = items.filter((a) => a.state === q.state);
    if (q.businessUnitId) items = items.filter((a) => a.businessUnitId === q.businessUnitId);
    if (q.owner) items = items.filter((a) => a.businessOwnerUserId === q.owner || a.technicalOwnerUserId === q.owner);
    if (q.model) items = items.filter((a) => a.modelRefs.includes(q.model!));
    // How the agent is controlled: `managed` (ACP compiles and verifies its IAM role) or `registered` (it does not).
    if (q.control === 'managed') items = items.filter((a) => a.accessProfile !== 'registered');
    else if (q.control === 'registered') items = items.filter((a) => a.accessProfile === 'registered');
    else if (q.control) throw invalid('control must be managed or registered');
    if (q.search) {
      const s = q.search.toLowerCase().slice(0, 100);
      items = items.filter((a) => a.agentId.includes(s) || a.name.toLowerCase().includes(s));
    }
    items.sort((a, b) => a.agentId.localeCompare(b.agentId));
    const start = cursor ? Number(Buffer.from(cursor, 'base64url').toString()) || 0 : 0;
    let summaries: AgentSummary[] = await Promise.all(items.map((a) => registry.toSummary(rc.ctx, a)));
    if (q.coverage) summaries = summaries.filter((s) => s.coverage.overall === q.coverage);
    const page = summaries.slice(start, start + limit);
    const next = start + limit < summaries.length ? Buffer.from(String(start + limit)).toString('base64url') : undefined;
    return ok(page, 200, { count: page.length, total: summaries.length, nextCursor: next });
  },
  'POST /api/v1/agents': async (rc) => {
    const p = human(rc);
    const markdown = str(rc.body.markdown, 'markdown');
    // Object-level check happens after parsing: the actor must be allowed in the card's unit (and be an owner if owner-scoped).
    const { validateMarkdown } = await import('@acp/config');
    const parsed = validateMarkdown(markdown);
    if (!parsed.valid || !parsed.document || parsed.document.kind !== 'AgentCard') throw invalid('Agent Card failed validation', { issues: parsed.issues });
    const card = parsed.document.data as { businessUnitId: string; businessOwnerUserId?: string; technicalOwnerUserId?: string };
    if (!can(p, 'agents.write', resourceOf(card))) throw forbidden('not permitted to register agents in this business unit');
    const a = await registry.registerAgent(rc.ctx, markdown, p.userId, rc.requestId);
    return ok(await registry.toDetail(rc.ctx, a), 201);
  },
  'GET /api/v1/agents/{id}': async (rc) => ok(await registry.toDetail(rc.ctx, await scopedAgent(rc, 'agents.read'))),
  'PATCH /api/v1/agents/{id}': async (rc) => {
    const a = await scopedAgent(rc, 'agents.write');
    const expected = rc.body.expectedRevision;
    if (!Number.isInteger(expected)) throw invalid('expectedRevision is required');
    const next = await registry.updateAgentCard(rc.ctx, a.agentId, str(rc.body.markdown, 'markdown'), expected as number, human(rc).userId, rc.requestId);
    return ok(await registry.toDetail(rc.ctx, next));
  },
  'GET /api/v1/agents/{id}/card': async (rc) => {
    const a = await scopedAgent(rc, 'agents.read');
    const { markdown } = await registry.loadCard(rc.ctx, a.agentId, a.cardRevision, a.cardHash);
    return { raw: { body: markdown, contentType: 'text/markdown; charset=utf-8', filename: `${a.agentId}.md` } };
  },
  'POST /api/v1/agents/{id}/bindings': async (rc) => {
    const a = await scopedAgent(rc, 'permissions.apply');
    const kind = rc.body.kind;
    const stage = rc.body.stage;
    if (stage !== 'sandbox' && stage !== 'production') throw invalid('stage must be sandbox or production');
    const roleArn = str(rc.body.roleArn, 'roleArn');
    if (kind === 'workload') {
      return ok(await permissions.applyPermissions(rc.ctx, a.agentId, { stage, mode: 'adopt', roleArn }, human(rc).userId, rc.requestId), 201);
    }
    if (kind !== 'deployer') throw invalid('kind must be workload or deployer');
    let roleId: string | undefined;
    if (rc.ctx.iam) {
      const { parseRoleArn } = await import('../rbac');
      const parsed = parseRoleArn(roleArn);
      const observed = await rc.ctx.iam.observe(parsed.roleName, parsed.path);
      if (!observed.exists) throw invalid('deployment role not found');
      roleId = observed.roleId;
    }
    return ok(await registry.createBinding(rc.ctx, { agentId: a.agentId, stage, kind: 'deployer', roleArn, roleId, status: 'active' }, human(rc).userId), 201);
  },
  'DELETE /api/v1/agents/{id}/bindings/{bindingId}': async (rc) => {
    const a = await scopedAgent(rc, 'permissions.apply');
    return ok(await registry.revokeBinding(rc.ctx, a.agentId, rc.params.bindingId!, human(rc).userId));
  },

  // ---------------- versions ----------------
  'GET /api/v1/agents/{id}/versions': async (rc) => {
    const a = await scopedAgent(rc, 'agents.read');
    return ok((await releases.listVersions(rc.ctx, a.agentId)).map(releases.toVersion));
  },
  'GET /api/v1/releases': async (rc) => {
    const p = human(rc);
    const agents = (await registry.listAgentItems(rc.ctx)).filter((a) => a.state !== 'retired' && can(p, 'agents.read', resourceOf(a)));
    const versions = (
      await Promise.all(agents.map(async (a) => (await releases.listVersions(rc.ctx, a.agentId)).map((v) => ({ agentId: a.agentId, agentName: a.name, activeVersion: a.activeVersion, version: releases.toVersion(v) }))))
    ).flat();
    // Runs in progress: the latest runs of each stage, as the agent page lists them, kept only while still running.
    const readable = agents.filter((a) => can(p, 'runs.read', resourceOf(a)));
    const runningRuns = can(p, 'runs.read')
      ? (
          await Promise.all(
            readable.flatMap((a) =>
              (['sandbox', 'production'] as const).map(async (stage) => (await rc.ctx.store.query('runs', { index: 'gsi1', pk: `AGENT#${a.agentId}#${stage}`, descending: true, limit: 20 })).items.map((i) => runs.toRunRecord(i as runs.RunItem)).filter((r) => r.status === 'running')),
            ),
          )
        ).flat()
      : undefined;
    return ok({ versions, ...(runningRuns ? { runningRuns } : {}) });
  },
  'POST /api/v1/agents/{id}/versions': async (rc) => {
    const a = await scopedAgent(rc, 'releases.submit');
    return ok(releases.toVersion(await releases.createVersion(rc.ctx, a.agentId, rc.body as never, human(rc).userId)), 201);
  },
  'GET /api/v1/agents/{id}/versions/{v}': async (rc) => {
    const a = await scopedAgent(rc, 'agents.read');
    const v = await releases.findVersion(rc.ctx, a.agentId, rc.params.v!);
    const evals = await queryAll(rc.ctx.store, 'registry', { pk: `AGENT#${a.agentId}`, skPrefix: `EVAL#${v.releaseId}#` }, 50);
    return ok({ ...releases.toVersion(v), evaluationResults: evals.map((e) => ({ summary: e.summary, results: e.results, selfReported: true })) });
  },
  'POST /api/v1/agents/{id}/versions/{v}/test': async (rc) => {
    const a = await scopedAgent(rc, 'releases.submit');
    return ok(await releases.requestTest(rc.ctx, a.agentId, rc.params.v!, human(rc).userId));
  },
  'POST /api/v1/agents/{id}/versions/{v}/submit': async (rc) => {
    const a = await scopedAgent(rc, 'releases.submit');
    return ok(await releases.submitVersion(rc.ctx, a.agentId, rc.params.v!, human(rc).userId));
  },
  'POST /api/v1/agents/{id}/versions/{v}/approve': async (rc) => {
    const a = await scopedAgent(rc, 'releases.approve');
    return ok(await releases.approveVersion(rc.ctx, human(rc), a.agentId, rc.params.v!, rc.body as never));
  },
  'POST /api/v1/agents/{id}/versions/{v}/activate': async (rc) => {
    const a = await scopedAgent(rc, 'releases.activate');
    return ok(await releases.activateVersion(rc.ctx, human(rc), a.agentId, rc.params.v!));
  },
  'POST /api/v1/agents/{id}/versions/{v}/rollback': async (rc) => {
    const a = await scopedAgent(rc, 'releases.approve');
    return ok(await releases.authoriseRollback(rc.ctx, human(rc), a.agentId, rc.params.v!, rc.body.comment as string | undefined));
  },
  'POST /api/v1/agents/{id}/versions/{v}/withdraw': async (rc) => {
    const a = await scopedAgent(rc, 'releases.submit');
    return ok(await releases.withdrawVersion(rc.ctx, a.agentId, rc.params.v!, human(rc).userId));
  },

  // ---------------- lifecycle ----------------
  'GET /api/v1/agents/{id}/model-breaker': async (rc) => {
    const a = await scopedAgent(rc, 'agents.read');
    return ok({ sandbox: await modelAccess.getBreaker(rc.ctx, a.agentId, 'sandbox'), production: await modelAccess.getBreaker(rc.ctx, a.agentId, 'production') });
  },
  'POST /api/v1/agents/{id}/model-breaker/reset': async (rc) => {
    const a = await scopedAgent(rc, 'agents.suspend');
    return ok(await modelAccess.resetModelBreaker(rc.ctx, a.agentId, rc.body as never, human(rc).userId, rc.requestId));
  },
  'POST /api/v1/agents/{id}/suspend': async (rc) => {
    const a = await scopedAgent(rc, 'agents.suspend');
    const r = await lifecycle.suspendAgent(rc.ctx, a.agentId, rc.body.reason as string, human(rc).userId, rc.requestId);
    return ok({ agent: await registry.toSummary(rc.ctx, r.agent), cancelledApprovals: r.cancelledApprovals, notice: r.notice });
  },
  'POST /api/v1/agents/{id}/resume': async (rc) => {
    const a = await scopedAgent(rc, 'agents.suspend');
    return ok(await registry.toSummary(rc.ctx, await lifecycle.resumeAgent(rc.ctx, a.agentId, human(rc).userId, rc.requestId)));
  },
  'POST /api/v1/agents/{id}/retire': async (rc) => {
    const a = await scopedAgent(rc, 'agents.retire');
    return ok(await registry.toSummary(rc.ctx, await lifecycle.retireAgent(rc.ctx, a.agentId, human(rc).userId, rc.requestId)));
  },
  'POST /api/v1/suspensions': async (rc) => {
    const p = human(rc);
    const body = rc.body as { businessUnitId?: string; modelRef?: string; toolId?: string; reason?: string };
    return ok(await lifecycle.bulkSuspend(rc.ctx, { businessUnitId: body.businessUnitId, modelRef: body.modelRef, toolId: body.toolId }, body.reason ?? '', p.userId, (a) => can(p, 'agents.suspend', resourceOf(a))));
  },

  // ---------------- permissions ----------------
  'GET /api/v1/agents/{id}/permissions': async (rc) => {
    const a = await scopedAgent(rc, 'permissions.read');
    return ok({ ...(await permissions.getPermissionsView(rc.ctx, a.agentId)), coverage: await registry.computeCoverage(rc.ctx, a) });
  },
  'POST /api/v1/agents/{id}/permissions/reconcile': async (rc) => {
    const a = await scopedAgent(rc, 'permissions.read');
    return ok(await permissions.reconcile(rc.ctx, a.agentId, human(rc).userId), 202);
  },
  'POST /api/v1/agents/{id}/permissions/apply': async (rc) => {
    const a = await scopedAgent(rc, 'permissions.apply');
    return ok(await permissions.applyPermissions(rc.ctx, a.agentId, rc.body as never, human(rc).userId, rc.requestId), 202);
  },

  // ---------------- runs ----------------
  'GET /api/v1/agents/{id}/runs': async (rc) => {
    const a = await scopedAgent(rc, 'runs.read');
    const stage = rc.req.query.stage === 'sandbox' ? 'sandbox' : 'production';
    const { limit, cursor } = pageParams(rc.req.query);
    const page = await rc.ctx.store.query('runs', { index: 'gsi1', pk: `AGENT#${a.agentId}#${stage}`, descending: true, limit, cursor });
    return ok(page.items.map((i) => runs.toRunRecord(i as runs.RunItem)), 200, { count: page.items.length, nextCursor: page.cursor });
  },
  'GET /api/v1/runs/{id}': async (rc) => {
    const run = await runs.getRun(rc.ctx, rc.params.id!);
    if (!run) throw notFound('run');
    const a = await registry.getAgentItem(rc.ctx, run.agentId);
    if (!a || !can(human(rc), 'runs.read', resourceOf(a))) throw notFound('run');
    const actions = await queryAll(rc.ctx.store, 'runs', { pk: `RUN#${run.runId}`, skPrefix: 'ACTION#' }, 500);
    const events = await queryAll(rc.ctx.store, 'runs', { pk: `RUN#${run.runId}`, skPrefix: 'EVENT#' }, 200);
    const outcomes = await queryAll(rc.ctx.store, 'runs', { pk: `RUN#${run.runId}`, skPrefix: 'OUTCOME#' }, 200);
    return ok({
      run: runs.toRunRecord(run),
      actions: actions.map((x) => {
        const r = gateway.toActionRecord(x as gateway.ActionItem);
        // Tool results may contain drafted content: show only to agent writers/owners.
        if (!can(human(rc), 'agents.write', resourceOf(a))) delete (r as { result?: unknown }).result;
        return r;
      }),
      events: events.map((e) => ({ eventId: e.eventId, type: e.type, at: e.at, attributes: e.attributes, selfReported: true })),
      outcomes: outcomes.map((o) => ({ outcomeId: o.outcomeId, type: o.type, success: o.success, source: o.source, reportedAt: o.reportedAt })),
    });
  },

  // ---------------- configuration ----------------
  'GET /api/v1/config': async (rc) => {
    const manifest = await config.getManifest(rc.ctx);
    const docs = [];
    for (const [docId, ref] of Object.entries(manifest?.documents ?? {})) {
      const meta = await rc.ctx.store.get('config', `DOC#${docId}`, `REV#${String(ref.revision).padStart(10, '0')}`);
      const head = await rc.ctx.store.get('config', `DOC#${docId}`, 'HEAD');
      docs.push({ ...(meta ? config.toMeta(meta) : { docId, ...ref }), status: 'active', latestRevision: head?.latestRevision ?? ref.revision });
    }
    return ok(docs, 200, { count: docs.length, manifest: manifest ? { revision: manifest.revision, activatedAt: manifest.activatedAt, activatedBy: manifest.activatedBy } : null });
  },
  'GET /api/v1/config/{id}': async (rc) => {
    const manifest = await config.getManifest(rc.ctx);
    const ref = manifest?.documents[rc.params.id!];
    if (!ref) throw notFound('document');
    const { markdown, meta, doc } = await config.loadRevision(rc.ctx, rc.params.id!, ref.revision, ref.hash);
    return ok({ meta: { ...meta, status: 'active' }, markdown, data: doc.data, manifestRevision: manifest!.revision });
  },
  'GET /api/v1/config/{id}/revisions': async (rc) => ok(await config.listRevisions(rc.ctx, rc.params.id!)),
  'GET /api/v1/config/{id}/revisions/{rev}': async (rc) => {
    const rev = Number(rc.params.rev);
    if (!Number.isInteger(rev) || rev < 1) throw invalid('revision must be a positive integer');
    const { markdown, meta, doc } = await config.loadRevision(rc.ctx, rc.params.id!, rev);
    return ok({ meta, markdown, data: doc.data, issues: doc.issues });
  },
  'POST /api/v1/config/{id}/revisions': async (rc) => {
    const markdown = str(rc.body.markdown, 'markdown');
    const kind = kindForDocId(rc.params.id!);
    if (!kind || kind === 'AgentCard' || kind === 'Release') throw invalid('unsupported document id');
    const r = await config.uploadRevision(rc.ctx, markdown, human(rc).userId, { expectedDocId: rc.params.id });
    return ok({ meta: r.meta, issues: r.issues }, 201);
  },
  'POST /api/v1/config/{id}/validate': async (rc) => {
    const revision = rc.body.revision as number | undefined;
    if (rc.body.markdown !== undefined) {
      // Validate without storing: parse only (snapshot check requires a stored revision).
      const { validateMarkdown } = await import('@acp/config');
      const r = validateMarkdown(str(rc.body.markdown, 'markdown'));
      if (!r.valid || r.document?.docId !== rc.params.id) return ok({ valid: false, issues: r.valid ? [{ path: '/', message: `document id ${r.document?.docId} does not match ${rc.params.id}`, severity: 'error' }] : r.issues });
      return ok({ valid: true, issues: r.issues, note: 'syntax and schema only; upload a draft to check referential integrity and impact' });
    }
    if (!Number.isInteger(revision)) throw invalid('revision or markdown is required');
    return ok(await config.validateCandidates(rc.ctx, [{ docId: rc.params.id!, revision: revision! }]));
  },
  'POST /api/v1/config/{id}/activate': async (rc) => {
    const p = human(rc);
    const docId = rc.params.id!;
    const specific = config.activationPermissionFor(docId);
    if (!p.permissions.has('config.activate') && !(specific && p.permissions.has(specific))) throw forbidden(`activation requires config.activate${specific ? ` or ${specific}` : ''}`);
    const revision = rc.body.revision;
    const expected = rc.body.expectedManifestRevision;
    if (!Number.isInteger(revision) || !Number.isInteger(expected)) throw invalid('revision and expectedManifestRevision are required');
    const active = await config.loadActiveConfig(rc.ctx);
    if (active.organisation.requireIndependentConfigApprover) {
      const meta = await rc.ctx.store.get('config', `DOC#${docId}`, `REV#${String(revision).padStart(10, '0')}`);
      if (meta?.author === p.userId) throw new AcpError('self_approval_forbidden', 'configuration must be activated by someone other than its author', { status: 403 });
    }
    return ok(await config.activate(rc.ctx, [{ docId, revision: revision as number }], expected as number, p.userId, { requestId: rc.requestId, reason: rc.body.reason as string | undefined }));
  },
  'GET /api/v1/config-export': async (rc) => {
    const docs = await config.exportActive(rc.ctx);
    if (rc.req.query.format === 'json') return ok(docs);
    const body = docs.map((d) => `<!-- acp:document ${d.docId} revision=${d.revision} sha256=${d.hash} -->\n${d.markdown}`).join('\n');
    return { raw: { body, contentType: 'text/markdown; charset=utf-8', filename: `acp-config-${utcDay(rc.ctx.clock.now())}.md` } };
  },
  'GET /api/v1/models': async (rc) => ok(await models.listModels(rc.ctx)),
  'POST /api/v1/models/{id}/preflight': async (rc) => ok(await models.preflightModel(rc.ctx, rc.params.id!, human(rc).userId)),
  'GET /api/v1/tools': async (rc) => {
    const c = await config.loadActiveConfig(rc.ctx);
    return ok(c.tools.tools.map((t) => ({ ...t, realSideEffect: t.adapter === 'ses-email', secretArn: t.secretArn ? '[configured]' : null })));
  },

  // ---------------- approvals ----------------
  'GET /api/v1/approvals': async (rc) => {
    const { limit } = pageParams(rc.req.query);
    return ok(await approvals.listApprovals(rc.ctx, human(rc), { state: rc.req.query.state, agentId: rc.req.query.agentId, limit }));
  },
  'GET /api/v1/approvals/{id}': async (rc) => {
    const a = await approvals.getApprovalItem(rc.ctx, rc.params.id!);
    if (!a || !approvals.canView(human(rc), a)) throw notFound('approval');
    const p = human(rc);
    const record = approvals.toApprovalRecord(a, approvals.canDecide(p, a) || p.roles.includes('compliance'));
    const recheck = a.state === 'pending' ? await approvals.recheckAuthority(rc.ctx, a) : null;
    return ok({ ...record, canDecide: approvals.canDecide(p, a) && a.state === 'pending' && recheck?.ok === true, currentlyPermitted: recheck });
  },
  'POST /api/v1/approvals/{id}/decision': async (rc) => ok(await approvals.decide(rc.ctx, human(rc), rc.params.id!, rc.body as never, rc.requestId)),

  // ---------------- reporting ----------------
  'GET /api/v1/dashboards/{role}': async (rc) => {
    const p = human(rc);
    const role = rc.params.role!;
    const perm = `dashboards.${role}` as Permission;
    if (!['ceo', 'cfo', 'cto', 'compliance'].includes(role)) throw notFound('dashboard');
    if (!p.permissions.has(perm)) throw forbidden(`missing permission ${perm}`);
    return ok(await reporting.buildDashboard(rc.ctx, role, rc.req.query, reportScope(p, perm)));
  },
  'GET /api/v1/metrics/{metric}': async (rc) => {
    const p = human(rc);
    const perm = (['dashboards.ceo', 'dashboards.cfo', 'dashboards.cto', 'dashboards.compliance'] as Permission[]).find((x) => p.permissions.has(x));
    if (!perm) throw forbidden('a dashboard permission is required');
    return ok(await reporting.metricDrilldown(rc.ctx, rc.params.metric!, rc.req.query, reportScope(p, perm)));
  },
  'GET /api/v1/metrics-export': async (rc) => {
    const p = human(rc);
    const role = rc.req.query.dashboard ?? '';
    const perm = `dashboards.${role}` as Permission;
    if (!['ceo', 'cfo', 'cto', 'compliance'].includes(role) || !p.permissions.has(perm)) throw forbidden('dashboard permission required');
    const d = await reporting.buildDashboard(rc.ctx, role, rc.req.query, reportScope(p, perm));
    return { raw: { body: reporting.dashboardCsv(d), contentType: 'text/csv; charset=utf-8', filename: `acp-${role}-${d.period.from}-${d.period.to}.csv` } };
  },
  'GET /api/v1/agents/{id}/benefits': async (rc) => {
    const a = await scopedAgent(rc, 'agents.read');
    return ok(await benefits.listBenefits(rc.ctx, { agentId: a.agentId }));
  },
  'POST /api/v1/agents/{id}/benefits': async (rc) => {
    const a = await scopedAgent(rc, 'benefits.write');
    return ok(await benefits.createBenefit(rc.ctx, a.agentId, rc.body, human(rc).userId), 201);
  },
  'GET /api/v1/benefits': async (rc) => {
    const p = human(rc);
    const all = await benefits.listBenefits(rc.ctx);
    const state = rc.req.query.state;
    return ok(all.filter((b: BenefitRecord) => can(p, 'benefits.validate', { businessUnitId: b.businessUnitId }) && (!state || b.state === state)));
  },
  'POST /api/v1/benefits/{id}/validate': async (rc) => {
    const p = human(rc);
    return ok(await benefits.validateBenefit(rc.ctx, p, rc.params.id!, rc.body as never, (b) => can(p, 'benefits.validate', { businessUnitId: b.businessUnitId })));
  },
  'POST /api/v1/benefits/{id}/realise': async (rc) => {
    const p = human(rc);
    return ok(await benefits.realiseBenefit(rc.ctx, p, rc.params.id!, rc.body as never, (b) => can(p, 'benefits.validate', { businessUnitId: b.businessUnitId })));
  },
  'GET /api/v1/audit': async (rc) => {
    const p = human(rc);
    const { limit, cursor } = pageParams(rc.req.query);
    const today = utcDay(rc.ctx.clock.now());
    const from = rc.req.query.from ?? utcDay(new Date(rc.ctx.clock.now().getTime() - 6 * 86400000));
    const to = rc.req.query.to ?? today;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to)) throw invalid('from/to must be YYYY-MM-DD');
    const agentUnits = new Map((await registry.listAgentItems(rc.ctx)).map((a) => [a.agentId, a]));
    const allUnits = p.grants.some((g) => g.permissions.has('audit.read') && g.businessUnits === '*' && !g.ownedAgentsOnly);
    const page = await listAudit(rc.ctx, { from, to, agentId: rc.req.query.agentId, action: rc.req.query.action, limit, cursor }, (e) => {
      if (allUnits) return true;
      const a = e.agentId ? agentUnits.get(e.agentId) : undefined;
      return Boolean(a && can(p, 'audit.read', resourceOf(a)));
    });
    return ok(page.items, 200, { count: page.items.length, nextCursor: page.cursor });
  },
  'GET /api/v1/audit-export': async (rc) => {
    const res = await handlers['GET /api/v1/audit']!({ ...rc, req: { ...rc.req, query: { ...rc.req.query, limit: '200' } } });
    const rows: unknown[][] = [['eventId', 'at', 'actorType', 'actorId', 'action', 'targetType', 'targetId', 'outcome', 'reason', 'agentId', 'stage', 'beforeHash', 'afterHash', 'policyRevision']];
    for (const e of res.data as AuditEvent[]) {
      rows.push([e.eventId, e.at, e.actor.type, e.actor.id, e.action, e.target.type, e.target.id, e.outcome, e.reason, e.agentId, e.stage, e.beforeHash, e.afterHash, e.policyRevision]);
    }
    return { raw: { body: toCsv(rows), contentType: 'text/csv; charset=utf-8', filename: 'acp-audit.csv' } };
  },

  // ---------------- machine API (/agent/v1) ----------------
  'POST /agent/v1/runs': async (rc) => {
    const r = await runs.startRun(rc.ctx, workload(rc), rc.body as never, rc.requestId);
    return ok(r.body, r.replayed ? 200 : 201, r.replayed ? { replayed: true } : undefined);
  },
  'POST /agent/v1/runs/{id}/model-permits': async (rc) => replayAware(await modelPermits.requestModelPermit(rc.ctx, workload(rc), rc.params.id!, rc.body as never)),
  'POST /agent/v1/runs/{id}/model-permits/{permitId}/usage': async (rc) => {
    const r = await modelPermits.reportModelUsage(rc.ctx, workload(rc), rc.params.id!, rc.params.permitId!, rc.body as never);
    return ok(r.body, r.status);
  },
  'POST /agent/v1/runs/{id}/tools/{toolId}': async (rc) => replayAware(await gateway.invokeTool(rc.ctx, workload(rc), rc.params.id!, rc.params.toolId!, rc.body as never)),
  'GET /agent/v1/runs/{id}/actions/{actionId}': async (rc) => ok(await gateway.getActionForWorkload(rc.ctx, workload(rc), rc.params.id!, rc.params.actionId!)),
  'POST /agent/v1/runs/{id}/heartbeat': async (rc) => ok(await runs.heartbeat(rc.ctx, workload(rc), rc.params.id!, (rc.body.events as never) ?? []), 202),
  'POST /agent/v1/runs/{id}/complete': async (rc) => ok(await runs.completeRun(rc.ctx, workload(rc), rc.params.id!, rc.body as never)),
  'POST /agent/v1/runs/{id}/outcomes': async (rc) => {
    const r = await runs.reportOutcome(rc.ctx, workload(rc), rc.params.id!, rc.body as never);
    return ok(r.body, r.status);
  },
  'GET /agent/v1/config': async (rc) => {
    const { resolveWorkload, eligibleRelease } = await import('../services/workload');
    const w = await resolveWorkload(rc.ctx, workload(rc));
    const c = await config.loadActiveConfig(rc.ctx);
    const rel = await eligibleRelease(rc.ctx, w).catch(() => undefined);
    return ok({
      agentId: w.agent.agentId,
      stage: w.stage,
      releaseId: rel?.releaseId ?? null,
      configRevision: c.revision,
      models: c.models.models.filter((m) => rel?.modelRefs.includes(m.id)).map((m) => ({ id: m.id, provider: m.provider, maxOutputTokens: m.maxOutputTokens ?? null, enabled: m.enabled })),
      tools: c.tools.tools.filter((t) => rel?.toolRefs.includes(t.id) && t.stages.includes(w.stage)).map((t) => ({ id: t.id, adapter: t.adapter, capability: t.capability, inputSchemaRef: t.inputSchemaRef })),
      limits: c.budgets.perRun,
    });
  },

  // ---------------- deployment API (/deploy/v1) ----------------
  'GET /deploy/v1/agents/{id}/releases/{v}/manifest': async (rc) => ok(await releases.deployManifest(rc.ctx, workload(rc), rc.params.id!, rc.params.v!)),
  'POST /deploy/v1/agents/{id}/releases/{v}/evidence': async (rc) => ok(await releases.submitDeploymentEvidence(rc.ctx, workload(rc), rc.params.id!, rc.params.v!, rc.body as never)),
  'POST /deploy/v1/agents/{id}/releases/{v}/evaluations': async (rc) => {
    const r = await releases.submitEvaluation(rc.ctx, workload(rc), rc.params.id!, rc.params.v!, rc.body as never);
    return ok(r.body, r.status);
  },
};

/** Converts a replayed idempotent error result back into the stable error shape. */
function replayAware(r: { status: number; body: unknown; replayed?: boolean }): RouteResult {
  if (r.status >= 400) {
    const err = (r.body as { error?: { code?: string; message?: string } }).error;
    throw new AcpError((err?.code as never) ?? 'conflict', err?.message ?? 'replayed failure', { status: r.status });
  }
  return { status: r.status, data: r.body, meta: r.replayed ? { replayed: true } : undefined };
}

export type { ReleaseVersion };
void conflict;
