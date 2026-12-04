// SPDX-License-Identifier: Apache-2.0
// Route handlers for every route in the canonical table. Each handler performs
// object-level authorisation (IDOR prevention) in addition to route permissions.
import { kindForDocId, validateMarkdown } from '@acp/config';
import { COVERAGE_LEVELS, DASHBOARD_ROLES, type AgentSummary, type AuditEvent, type BenefitRecord, type Permission } from '@acp/contracts';
import { AcpError, forbidden, invalid, notFound, unauthenticated } from '../errors';
import { pageParams, type RouteContext, type RouteHandler, type RouteResult } from '../http';
import { can, require as requirePerm, type HumanPrincipal } from '../rbac';
import { pad, utcDay } from '../ids';
import { listAudit } from '../services/audit';
import * as config from '../services/config';
import * as registry from '../services/registry';
import * as lifecycle from '../services/lifecycle';
import * as benefits from '../services/benefits';
import * as reporting from '../services/reporting';
import * as admin from '../services/admin';
import { toCsv } from '@acp/metrics';

const human = (rc: RouteContext): HumanPrincipal => {
  if (!rc.human) throw unauthenticated();
  return rc.human;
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

/** Finance validators see benefits in the business units they hold `benefits.validate` for. */
const benefitScope = (p: HumanPrincipal) => (b: { businessUnitId: string }) => can(p, 'benefits.validate', { businessUnitId: b.businessUnitId });

const isDashboardRole = (role: string): role is (typeof DASHBOARD_ROLES)[number] => (DASHBOARD_ROLES as readonly string[]).includes(role);
const dashboardPermission = (role: string) => `dashboards.${role}` as Permission;

const reportScope = (p: HumanPrincipal, permission: Permission): reporting.ReportScope => ({
  agentVisible: (a) => can(p, permission, resourceOf(a)) || can(p, 'agents.read', resourceOf(a)),
});

const ok = (data: unknown, status = 200, meta?: Record<string, unknown>): RouteResult => ({ status, data, meta });
const raw = (body: string, contentType: string, filename: string): RouteResult => ({ raw: { body, contentType, filename } });
const MARKDOWN = 'text/markdown; charset=utf-8';
const CSV = 'text/csv; charset=utf-8';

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
    if (q.coverage && !(COVERAGE_LEVELS as readonly string[]).includes(q.coverage)) throw invalid(`coverage must be one of ${COVERAGE_LEVELS.join(', ')}`);
    if (q.search) {
      const s = q.search.toLowerCase().slice(0, 100);
      items = items.filter((a) => a.agentId.includes(s) || a.name.toLowerCase().includes(s));
    }
    items.sort((a, b) => a.agentId.localeCompare(b.agentId));
    const start = cursor ? Number(Buffer.from(cursor, 'base64url').toString()) || 0 : 0;
    let summaries: AgentSummary[] = items.map(registry.toSummary);
    if (q.coverage) summaries = summaries.filter((s) => s.coverage === q.coverage);
    const page = summaries.slice(start, start + limit);
    const next = start + limit < summaries.length ? Buffer.from(String(start + limit)).toString('base64url') : undefined;
    return ok(page, 200, { count: page.length, total: summaries.length, nextCursor: next });
  },
  'POST /api/v1/agents': async (rc) => {
    const p = human(rc);
    const markdown = str(rc.body.markdown, 'markdown');
    // Object-level check happens after parsing: the actor must be allowed in the card's unit (and be an owner if owner-scoped).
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
    return raw(markdown, MARKDOWN, `${a.agentId}.md`);
  },

  // ---------------- lifecycle ----------------
  'POST /api/v1/agents/{id}/activate': async (rc) => {
    const a = await scopedAgent(rc, 'agents.activate');
    return ok(registry.toSummary(await lifecycle.activateAgent(rc.ctx, a.agentId, human(rc).userId, rc.requestId)));
  },
  'POST /api/v1/agents/{id}/suspend': async (rc) => {
    const a = await scopedAgent(rc, 'agents.suspend');
    const r = await lifecycle.suspendAgent(rc.ctx, a.agentId, rc.body.reason as string, human(rc).userId, rc.requestId);
    return ok({ agent: registry.toSummary(r.agent), notice: r.notice });
  },
  'POST /api/v1/agents/{id}/resume': async (rc) => {
    const a = await scopedAgent(rc, 'agents.suspend');
    return ok(registry.toSummary(await lifecycle.resumeAgent(rc.ctx, a.agentId, human(rc).userId, rc.requestId)));
  },
  'POST /api/v1/agents/{id}/retire': async (rc) => {
    const a = await scopedAgent(rc, 'agents.retire');
    return ok(registry.toSummary(await lifecycle.retireAgent(rc.ctx, a.agentId, human(rc).userId, rc.requestId)));
  },
  'POST /api/v1/suspensions': async (rc) => {
    const p = human(rc);
    const body = rc.body as { businessUnitId?: string; modelRef?: string; reason?: string };
    return ok(await lifecycle.bulkSuspend(rc.ctx, { businessUnitId: body.businessUnitId, modelRef: body.modelRef }, body.reason ?? '', p.userId, (a) => can(p, 'agents.suspend', resourceOf(a))));
  },

  // ---------------- configuration ----------------
  'GET /api/v1/config': async (rc) => {
    const manifest = await config.getManifest(rc.ctx);
    const docs = [];
    for (const [docId, ref] of Object.entries(manifest?.documents ?? {})) {
      const meta = await rc.ctx.store.get('config', `DOC#${docId}`, `REV#${pad(ref.revision)}`);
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
    const rev = /^[1-9]\d{0,9}$/.test(rc.params.rev!) ? Number(rc.params.rev) : NaN;
    if (!Number.isSafeInteger(rev)) throw invalid('revision must be a positive integer');
    const { markdown, meta, doc } = await config.loadRevision(rc.ctx, rc.params.id!, rev);
    return ok({ meta, markdown, data: doc.data, issues: doc.issues });
  },
  'POST /api/v1/config/{id}/revisions': async (rc) => {
    const markdown = str(rc.body.markdown, 'markdown');
    const kind = kindForDocId(rc.params.id!);
    if (!kind || kind === 'AgentCard') throw invalid('unsupported document id');
    const r = await config.uploadRevision(rc.ctx, markdown, human(rc).userId, { expectedDocId: rc.params.id });
    return ok({ meta: r.meta, issues: r.issues }, 201);
  },
  'POST /api/v1/config/{id}/validate': async (rc) => {
    const revision = rc.body.revision as number | undefined;
    if (rc.body.markdown !== undefined) {
      // Validate without storing: parse only (snapshot check requires a stored revision).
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
      const meta = await rc.ctx.store.get('config', `DOC#${docId}`, `REV#${pad(revision as number)}`);
      if (meta?.author === p.userId) throw new AcpError('self_approval_forbidden', 'configuration must be activated by someone other than its author');
    }
    return ok(await config.activate(rc.ctx, [{ docId, revision: revision as number }], expected as number, p.userId, { requestId: rc.requestId, reason: rc.body.reason as string | undefined }));
  },
  'GET /api/v1/config-export': async (rc) => {
    const docs = await config.exportActive(rc.ctx);
    if (rc.req.query.format === 'json') return ok(docs);
    const body = docs.map((d) => `<!-- acp:document ${d.docId} revision=${d.revision} sha256=${d.hash} -->\n${d.markdown}`).join('\n');
    return raw(body, MARKDOWN, `acp-config-${utcDay(rc.ctx.clock.now())}.md`);
  },
  'GET /api/v1/models': async (rc) => ok((await config.loadActiveConfig(rc.ctx)).models.models),

  // ---------------- reporting ----------------
  'GET /api/v1/dashboards/{role}': async (rc) => {
    const p = human(rc);
    const role = rc.params.role!;
    if (!isDashboardRole(role)) throw notFound('dashboard');
    const perm = dashboardPermission(role);
    if (!p.permissions.has(perm)) throw forbidden(`missing permission ${perm}`);
    return ok(await reporting.buildDashboard(rc.ctx, role, rc.req.query, reportScope(p, perm)));
  },
  'GET /api/v1/metrics/{metric}': async (rc) => {
    const p = human(rc);
    const perm = DASHBOARD_ROLES.map(dashboardPermission).find((x) => p.permissions.has(x));
    if (!perm) throw forbidden('a dashboard permission is required');
    return ok(await reporting.metricDrilldown(rc.ctx, rc.params.metric!, rc.req.query, reportScope(p, perm)));
  },
  'GET /api/v1/metrics-export': async (rc) => {
    const p = human(rc);
    const role = rc.req.query.dashboard ?? '';
    const perm = dashboardPermission(role);
    if (!isDashboardRole(role) || !p.permissions.has(perm)) throw forbidden('dashboard permission required');
    const d = await reporting.buildDashboard(rc.ctx, role, rc.req.query, reportScope(p, perm));
    return raw(reporting.dashboardCsv(d), CSV, `acp-${role}-${d.period.from}-${d.period.to}.csv`);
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
    const inScope = benefitScope(human(rc));
    const all = await benefits.listBenefits(rc.ctx);
    const state = rc.req.query.state;
    return ok(all.filter((b: BenefitRecord) => inScope(b) && (!state || b.state === state)));
  },
  'POST /api/v1/benefits/{id}/validate': async (rc) => {
    const p = human(rc);
    return ok(await benefits.validateBenefit(rc.ctx, p, rc.params.id!, rc.body as never, benefitScope(p)));
  },
  'POST /api/v1/benefits/{id}/realise': async (rc) => {
    const p = human(rc);
    return ok(await benefits.realiseBenefit(rc.ctx, p, rc.params.id!, rc.body as never, benefitScope(p)));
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
    const rows: unknown[][] = [['eventId', 'at', 'actorType', 'actorId', 'action', 'targetType', 'targetId', 'outcome', 'reason', 'agentId', 'stage', 'beforeHash', 'afterHash', 'configRevision']];
    for (const e of res.data as AuditEvent[]) {
      rows.push([e.eventId, e.at, e.actor.type, e.actor.id, e.action, e.target.type, e.target.id, e.outcome, e.reason, e.agentId, e.stage, e.beforeHash, e.afterHash, e.configRevision]);
    }
    return raw(toCsv(rows), CSV, 'acp-audit.csv');
  },

};
