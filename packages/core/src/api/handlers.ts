// SPDX-License-Identifier: Apache-2.0
// Route handlers for the register, approvals, rules, cost and value, reporting and audit. Each runs inside one
// workspace (`rc.ctx` only ever reaches that workspace's data) and checks object-level permission where a role
// holds a permission only for use cases its holder owns. Account and workspace-management routes are in
// ./account-handlers.
import { DASHBOARD_ROLES, MONTH_REGEX, USE_CASE_STATES, type AuditEvent, type DashboardRole, type Permission, type UseCaseSummary } from '@acp/contracts';
import { toCsv } from '@acp/metrics';
import { forbidden, invalid, notFound, unauthenticated } from '../errors';
import { pageParams, type RouteContext, type RouteHandler, type RouteResult } from '../http';
import { can, require as requirePerm, type HumanPrincipal } from '../rbac';
import { utcDay, utcMonth } from '../ids';
import { listAudit } from '../services/audit';
import * as activity from '../services/activity';
import * as agents from '../services/agents';
import * as approvals from '../services/approvals';
import * as benefits from '../services/benefits';
import * as budgets from '../services/budgets';
import { toDetail } from '../services/detail';
import * as lifecycle from '../services/lifecycle';
import * as registry from '../services/registry';
import * as reporting from '../services/reporting';
import * as settings from '../services/settings';
import * as workspaces from '../services/workspaces';
import { accountHandlers } from './account-handlers';

const human = (rc: RouteContext): HumanPrincipal => {
  if (!rc.human) throw unauthenticated();
  return rc.human;
};

/** Loads a use case and checks `permission` for it (some roles hold a permission only for use cases they own). */
async function useCaseFor(rc: RouteContext, permission: Permission): Promise<registry.UseCaseItem> {
  const a = await registry.getUseCaseItem(rc.ctx, rc.params.id!);
  if (!a) throw notFound('use case');
  requirePerm(human(rc), permission, a);
  return a;
}

const isDashboardRole = (role: string): role is DashboardRole => (DASHBOARD_ROLES as readonly string[]).includes(role);
const dashboardPermission = (role: string) => `dashboards.${role}` as Permission;

const ok = (data: unknown, status = 200, meta?: Record<string, unknown>): RouteResult => ({ status, data, meta });
const raw = (body: string, contentType: string, filename: string): RouteResult => ({ raw: { body, contentType, filename } });
const MARKDOWN = 'text/markdown; charset=utf-8';
const CSV = 'text/csv; charset=utf-8';
const DAY = /^\d{4}-\d{2}-\d{2}$/;

const summary = async (rc: RouteContext, item: registry.UseCaseItem) => registry.summariseOne(rc.ctx, item);

const domainHandlers: Record<string, RouteHandler> = {
  // ---------------- organisation ----------------
  'PUT /api/v1/organisation': async (rc) => {
    const saved = await settings.putOrganisation(rc.ctx, rc.body, human(rc).userId, rc.requestId);
    // A workspace is listed under its organisation's name, so the two are kept the same.
    const id = rc.ctx.workspace?.workspaceId;
    if (id && (await workspaces.getWorkspace(rc.root, id))) await workspaces.renameWorkspace(rc.root, id, saved.organisation.name);
    return ok(saved);
  },

  // ---------------- register ----------------
  'GET /api/v1/use-cases': async (rc) => {
    const q = rc.req.query;
    const { limit, cursor } = pageParams(q);
    if (q.state && !(USE_CASE_STATES as readonly string[]).includes(q.state)) throw invalid(`state must be one of ${USE_CASE_STATES.join(', ')}`);
    let all: UseCaseSummary[] = await registry.summarise(rc.ctx, await registry.listUseCaseItems(rc.ctx));
    if (q.state) all = all.filter((a) => a.state === q.state);
    if (q.businessUnitId) all = all.filter((a) => a.businessUnitId === q.businessUnitId);
    if (q.type) all = all.filter((a) => a.type === q.type);
    if (q.risk) all = all.filter((a) => a.risk === q.risk);
    if (q.provider) all = all.filter((a) => a.provider.toLowerCase() === q.provider!.toLowerCase());
    if (q.owner) all = all.filter((a) => a.ownerEmail === q.owner!.toLowerCase());
    if (q.approval) all = all.filter((a) => a.approval === q.approval);
    if (q.flagged === 'true') all = all.filter((a) => a.flags.some((f) => !f.exception));
    if (q.reviewDue === 'true') all = all.filter((a) => a.reviewDue);
    if (q.search) {
      const s = q.search.toLowerCase().slice(0, 100);
      all = all.filter((a) => [a.useCaseId, a.name, a.provider, a.product ?? '', a.ownerName ?? ''].some((v) => v.toLowerCase().includes(s)));
    }
    all.sort((a, b) => a.name.localeCompare(b.name) || a.useCaseId.localeCompare(b.useCaseId));
    const start = cursor ? Number(Buffer.from(cursor, 'base64url').toString()) || 0 : 0;
    const page = all.slice(start, start + limit);
    const next = start + limit < all.length ? Buffer.from(String(start + limit)).toString('base64url') : undefined;
    return ok(page, 200, { count: page.length, total: all.length, nextCursor: next });
  },
  'POST /api/v1/use-cases': async (rc) => {
    const p = human(rc);
    // Someone who holds the permission only as an owner can propose a use case that names them as its owner.
    const ownerEmail = (rc.body.card as { ownerEmail?: unknown } | undefined)?.ownerEmail;
    if (!can(p, 'usecases.write', { ownerEmail: typeof ownerEmail === 'string' ? ownerEmail.trim() : undefined })) throw forbidden('name yourself as the owner to propose a use case');
    // Adding an agent found at AWS to the register: the new entry is linked to it in the same request.
    const agentKey = rc.body.awsAgentKey;
    if (agentKey !== undefined) {
      requirePerm(p, 'agents.manage');
      // A key that names no agent this workspace found makes no entry at all.
      await agents.requireLinkable(rc.ctx, agentKey);
    }
    const created = await registry.registerUseCase(rc.ctx, rc.body, p.userId, rc.requestId);
    if (agentKey === undefined) return ok(await toDetail(rc.ctx, created), 201);
    try {
      return ok(await toDetail(rc.ctx, await agents.linkAgent(rc.ctx, created.useCaseId, agentKey, p.userId, rc.requestId)), 201);
    } catch (e) {
      // The entry exists; only the link failed. Say so, so that nobody registers it twice.
      return ok(await toDetail(rc.ctx, created), 201, { linkFailed: e instanceof Error ? e.message : 'the link could not be made' });
    }
  },
  'POST /api/v1/use-cases/import': async (rc) => {
    const p = human(rc);
    // A whole list is loaded by someone who looks after the register; an owner adds their own use cases one at a time.
    if (!can(p, 'usecases.write', {})) throw forbidden('loading a list needs permission to add any use case, not only your own');
    // Always 200: the reply says, row by row, whether this was a check, an import, or an import that stopped part-way.
    return ok(await registry.importUseCases(rc.ctx, rc.body, p.userId, rc.requestId));
  },
  'GET /api/v1/use-cases/{id}': async (rc) => ok(await toDetail(rc.ctx, await useCaseFor(rc, 'usecases.read'))),
  'PUT /api/v1/use-cases/{id}': async (rc) => {
    const a = await useCaseFor(rc, 'usecases.write');
    return ok(await toDetail(rc.ctx, await registry.updateUseCaseCard(rc.ctx, a.useCaseId, rc.body, human(rc).userId, rc.requestId)));
  },
  'GET /api/v1/use-cases/{id}/card': async (rc) => {
    const a = await useCaseFor(rc, 'usecases.read');
    return raw((await registry.loadCard(rc.ctx, a.useCaseId, a.cardRevision, a.cardHash)).markdown, MARKDOWN, `${a.useCaseId}.md`);
  },

  // ---------------- lifecycle ----------------
  'POST /api/v1/use-cases/{id}/assess': async (rc) => {
    const a = await useCaseFor(rc, 'usecases.assess');
    return ok(await summary(rc, await lifecycle.assessUseCase(rc.ctx, a.useCaseId, human(rc).userId, rc.requestId)));
  },
  'POST /api/v1/use-cases/{id}/go-live': async (rc) => {
    const a = await useCaseFor(rc, 'usecases.golive');
    return ok(await summary(rc, await lifecycle.goLive(rc.ctx, a.useCaseId, human(rc).userId, rc.requestId)));
  },
  'POST /api/v1/use-cases/{id}/pause': async (rc) => {
    const a = await useCaseFor(rc, 'usecases.pause');
    const r = await lifecycle.pauseUseCase(rc.ctx, a.useCaseId, rc.body.reason, human(rc).userId, rc.requestId);
    return ok({ useCase: await summary(rc, r.useCase), notice: r.notice, atAws: r.atAws });
  },
  // Resume and retire answer with the entry, as before; what happened at AWS travels beside it.
  'POST /api/v1/use-cases/{id}/resume': async (rc) => {
    const a = await useCaseFor(rc, 'usecases.pause');
    const r = await lifecycle.resumeUseCase(rc.ctx, a.useCaseId, human(rc).userId, rc.requestId);
    return ok(await summary(rc, r.useCase), 200, { notice: r.notice, atAws: r.atAws });
  },
  'POST /api/v1/use-cases/{id}/retire': async (rc) => {
    const a = await useCaseFor(rc, 'usecases.retire');
    const r = await lifecycle.retireUseCase(rc.ctx, a.useCaseId, human(rc).userId, rc.requestId);
    return ok(await summary(rc, r.useCase), 200, { notice: r.notice, atAws: r.atAws });
  },
  'POST /api/v1/use-cases/{id}/review': async (rc) => {
    const a = await useCaseFor(rc, 'usecases.write');
    return ok(await summary(rc, await lifecycle.reviewUseCase(rc.ctx, a.useCaseId, human(rc).userId, rc.requestId)));
  },
  'POST /api/v1/pauses': async (rc) => {
    const p = human(rc);
    return ok(await lifecycle.bulkPause(rc.ctx, { businessUnitId: rc.body.businessUnitId, provider: rc.body.provider }, rc.body.reason, p.userId, (a) => can(p, 'usecases.pause', a), rc.requestId));
  },

  // ---------------- AWS agents ----------------
  'GET /api/v1/aws-agents': async (rc) => ok(await agents.agentsView(rc.ctx)),
  'POST /api/v1/aws-agents/refresh': async (rc) => ok(await agents.refresh(rc.ctx, { type: 'human', id: human(rc).userId }, rc.requestId)),
  'PUT /api/v1/use-cases/{id}/aws-agent': async (rc) => {
    const a = await useCaseFor(rc, 'usecases.read');
    return ok(await toDetail(rc.ctx, await agents.linkAgent(rc.ctx, a.useCaseId, rc.body.agentKey, human(rc).userId, rc.requestId)));
  },
  'DELETE /api/v1/use-cases/{id}/aws-agent': async (rc) => {
    const a = await useCaseFor(rc, 'usecases.read');
    return ok(await toDetail(rc.ctx, await agents.unlinkAgent(rc.ctx, a.useCaseId, human(rc).userId, rc.requestId)));
  },
  'POST /api/v1/use-cases/{id}/aws-agent/apply': async (rc) => {
    // Whoever may pause this entry may try again to apply its decision.
    const a = await useCaseFor(rc, 'usecases.pause');
    const r = await agents.retryDecision(rc.ctx, a.useCaseId, human(rc).userId, rc.requestId);
    return ok({ useCase: await summary(rc, r.useCase), notice: r.notice, atAws: r.atAws });
  },

  // ---------------- approvals and rules ----------------
  'GET /api/v1/approvals': async (rc) => {
    const list = await approvals.listApprovals(rc.ctx, { state: rc.req.query.state });
    return ok(list, 200, { count: list.length });
  },
  'GET /api/v1/use-cases/{id}/approvals': async (rc) => {
    const a = await useCaseFor(rc, 'usecases.read');
    return ok(await approvals.listApprovals(rc.ctx, { useCaseId: a.useCaseId }));
  },
  'POST /api/v1/use-cases/{id}/approvals': async (rc) => {
    const a = await useCaseFor(rc, 'usecases.write');
    return ok(await approvals.requestApproval(rc.ctx, human(rc), a.useCaseId, rc.body, rc.requestId), 201);
  },
  'POST /api/v1/approvals/{id}/decide': async (rc) => ok(await approvals.decide(rc.ctx, human(rc), rc.params.id!, rc.body, rc.requestId)),
  'POST /api/v1/approvals/{id}/withdraw': async (rc) => ok(await approvals.withdraw(rc.ctx, human(rc), rc.params.id!, rc.requestId)),
  'GET /api/v1/rules': async (rc) => ok(await settings.getRules(rc.ctx)),
  'PUT /api/v1/rules': async (rc) => ok(await settings.putRules(rc.ctx, rc.body, human(rc).userId, rc.requestId)),

  // ---------------- cost, usage and value ----------------
  'GET /api/v1/activity': async (rc) => {
    const month = rc.req.query.month ?? utcMonth(rc.ctx.clock.now());
    if (!MONTH_REGEX.test(month)) throw invalid('month must be YYYY-MM');
    const records = await activity.listForMonth(rc.ctx, month);
    return ok(records, 200, { count: records.length, month });
  },
  'GET /api/v1/use-cases/{id}/activity': async (rc) => {
    const a = await useCaseFor(rc, 'usecases.read');
    return ok(await activity.listForUseCase(rc.ctx, a.useCaseId));
  },
  'PUT /api/v1/use-cases/{id}/activity/{month}': async (rc) => {
    const a = await useCaseFor(rc, 'activity.write');
    return ok(await activity.putMonth(rc.ctx, a.useCaseId, rc.params.month!, rc.body, human(rc).userId, { requestId: rc.requestId }));
  },
  'GET /api/v1/budgets': async (rc) => ok(await budgets.budgetsView(rc.ctx)),
  'PUT /api/v1/budgets': async (rc) => {
    const known = new Set((await registry.listUseCaseItems(rc.ctx)).map((u) => u.useCaseId));
    await settings.putBudgets(rc.ctx, rc.body, known, human(rc).userId, rc.requestId);
    return ok(await budgets.budgetsView(rc.ctx));
  },
  'GET /api/v1/use-cases/{id}/benefits': async (rc) => {
    const a = await useCaseFor(rc, 'usecases.read');
    return ok(await benefits.listBenefits(rc.ctx, { useCaseId: a.useCaseId }));
  },
  'POST /api/v1/use-cases/{id}/benefits': async (rc) => {
    const a = await useCaseFor(rc, 'benefits.write');
    return ok(await benefits.createBenefit(rc.ctx, a.useCaseId, rc.body, human(rc).userId), 201);
  },
  'GET /api/v1/benefits': async (rc) => {
    const state = rc.req.query.state;
    return ok((await benefits.listBenefits(rc.ctx)).filter((b) => !state || b.state === state));
  },
  'POST /api/v1/benefits/{id}/validate': async (rc) => ok(await benefits.validateBenefit(rc.ctx, human(rc), rc.params.id!, rc.body as never)),
  'POST /api/v1/benefits/{id}/realise': async (rc) => ok(await benefits.realiseBenefit(rc.ctx, human(rc), rc.params.id!, rc.body as never)),

  // ---------------- reporting and audit ----------------
  'GET /api/v1/dashboards/{role}': async (rc) => {
    const role = rc.params.role!;
    if (!isDashboardRole(role)) throw notFound('dashboard');
    requirePerm(human(rc), dashboardPermission(role));
    return ok(await reporting.buildDashboard(rc.ctx, role, rc.req.query));
  },
  'GET /api/v1/metrics/{metric}': async (rc) => {
    if (!DASHBOARD_ROLES.some((r) => human(rc).permissions.has(dashboardPermission(r)))) throw forbidden('one of the executive views is needed to see metrics');
    return ok(await reporting.metricDrilldown(rc.ctx, rc.params.metric!, rc.req.query));
  },
  'GET /api/v1/metrics-export': async (rc) => {
    const role = rc.req.query.dashboard ?? '';
    if (!isDashboardRole(role)) throw invalid(`dashboard must be one of ${DASHBOARD_ROLES.join(', ')}`);
    requirePerm(human(rc), dashboardPermission(role));
    const d = await reporting.buildDashboard(rc.ctx, role, rc.req.query);
    return raw(reporting.dashboardCsv(d), CSV, `ai-register-${role}-${d.period.from}-${d.period.to}.csv`);
  },
  'GET /api/v1/audit': async (rc) => {
    const { limit, cursor } = pageParams(rc.req.query);
    const from = rc.req.query.from ?? utcDay(new Date(rc.ctx.clock.now().getTime() - 29 * 86400000));
    const to = rc.req.query.to ?? utcDay(rc.ctx.clock.now());
    if (!DAY.test(from) || !DAY.test(to)) throw invalid('from and to must be YYYY-MM-DD');
    const page = await listAudit(rc.ctx, { from, to, useCaseId: rc.req.query.useCaseId, action: rc.req.query.action, limit, cursor });
    return ok(page.items, 200, { count: page.items.length, nextCursor: page.cursor });
  },
  'GET /api/v1/audit-export': async (rc) => {
    const res = await domainHandlers['GET /api/v1/audit']!({ ...rc, req: { ...rc.req, query: { ...rc.req.query, limit: '200' } } });
    const rows: unknown[][] = [['eventId', 'at', 'actorType', 'actorId', 'action', 'targetType', 'targetId', 'outcome', 'reason', 'useCaseId', 'beforeHash', 'afterHash']];
    for (const e of res.data as AuditEvent[]) rows.push([e.eventId, e.at, e.actor.type, e.actor.id, e.action, e.target.type, e.target.id, e.outcome, e.reason, e.useCaseId, e.beforeHash, e.afterHash]);
    return raw(toCsv(rows), CSV, 'ai-register-audit.csv');
  },
};

export const handlers: Record<string, RouteHandler> = { ...accountHandlers, ...domainHandlers };
