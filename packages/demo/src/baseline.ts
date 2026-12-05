// SPDX-License-Identifier: Apache-2.0
// Builds the demo workspace every visitor starts from. It is built by calling the REAL product services, in the
// order things would have happened, against an in-memory installation with a clock that is moved from step to
// step: the workspace is created, people join, use cases are registered, assessed, approved and so on, monthly
// figures are recorded and benefits are claimed and validated. Storage is never written directly, so the register,
// approvals, figures and audit trail are in a state the product itself could have reached.
//
// Every usage and cost figure is made up, and is recorded with the source `synthetic-demo`. Where the content has
// a simulated AWS account, it is looked at once, as the daily check would, and the agents the content links are
// linked by the IT lead: what it reports is recorded with the source `simulated-aws`. No AWS account is involved.
import type { ScenarioProfileDocument } from '@acp/contracts';
import {
  InMemoryBlobStore,
  InMemoryTableStore,
  activityService,
  agentService,
  approvalService,
  benefitService,
  lifecycleService,
  principalFor,
  putAll,
  registryService,
  settingsService,
  silentLogger,
  utcMonth,
  workspaceService,
  type AppContext,
  type BlobStore,
  type Item,
  type TableName,
  type TableStore,
} from '@acp/core';
import type { DemoContent, Person, SeedStep } from './content';
import { between, hash32, rng } from './rng';
import { DemoDirectory, claimsFor, demoInstallation, simulatedConnection } from './workspace';

export const SYNTHETIC_ACTOR = 'synthetic-demo';
const DAY = 86_400_000;
const HOUR = 3_600_000;

/** A built demo workspace as plain data: what a new visitor's storage is filled with. */
export interface Baseline {
  /** Every stored item, keyed as an installation holding this one workspace would hold them. */
  items: Partial<Record<TableName, Item[]>>;
  blobs: Array<[string, string]>;
  workspaceId: string;
  /** When it was built. Monthly figures end in this month. */
  asOf: string;
}

/**
 * One month of made-up figures for a use case. `index` 0 is the profile's oldest month. The same profile and
 * index always give the same figures; cost is rounded to whole cents.
 */
export function syntheticMonth(profile: ScenarioProfileDocument, index: number): { uses: number; activeUsers: number; costMicros: number } {
  const r = rng(hash32(profile.seed, 'month', index));
  const trend = (1 + (profile.growthPercent ?? 0) / 100) ** (index - (profile.months - 1));
  const uses = Math.round(between(r, profile.usesPerMonth) * trend);
  const activeUsers = Math.round(between(r, profile.activeUsers) * trend);
  const costMicros = Math.round((between(r, profile.monthlyCostMicros) * trend) / 10_000) * 10_000;
  return { uses, activeUsers, costMicros };
}

/** The months a profile covers, oldest first, given the month the demo is built in. */
export function profileMonths(profile: ScenarioProfileDocument, asOfMonth: string, endsMonthsAgo = 0): string[] {
  return Array.from({ length: profile.months }, (_, i) => activityService.monthsBefore(asOfMonth, endsMonthsAgo + profile.months - 1 - i));
}

const firstDay = (month: string) => `${month}-01`;
const lastDay = (month: string) => {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
};

/** Builds the workspace as of `asOf` (now, unless a test fixes it). */
export async function buildBaseline(content: DemoContent, release: { version: string; sourceCommit: string | null }, asOf: Date = new Date()): Promise<Baseline> {
  let now = asOf.getTime();
  const store = new InMemoryTableStore();
  const blobs = new InMemoryBlobStore();
  const agents = simulatedConnection(store, content.awsAgents);
  const root: AppContext = { store, blobs, clock: { now: () => new Date(now) }, log: silentLogger, installation: demoInstallation(release), directory: new DemoDirectory(content.people), ...(agents ? { agents } : {}) };

  const people = new Map(content.people.map((p) => [p.userId, p]));
  const person = (userId: string): Person => {
    const p = people.get(userId);
    if (!p) throw new Error(`demo content names ${userId}, who is not in people.json`);
    return p;
  };
  const principal = (userId: string) => principalFor(person(userId), person(userId).roles);
  const account = (userId: string) => ({ userId, claims: claimsFor(person(userId)) });

  // What happens, and when. Steps run oldest first; steps at the same moment keep the order they were added in.
  const timeline: Array<{ at: number; run: () => Promise<unknown> }> = [];
  const at = (when: number, run: () => Promise<unknown>) => timeline.push({ at: Math.min(when, asOf.getTime()), run });
  const daysAgo = (n: number) => asOf.getTime() - n * DAY;

  let ctx!: ReturnType<typeof workspaceService.workspaceContext>;
  let workspaceId = '';
  const { seed } = content;
  const founder = person(seed.workspace.founder);

  // The administrator creates the workspace, the others are invited and accept, and the administrator then
  // hands over the roles a founder starts with.
  at(daysAgo(seed.workspace.createdDaysAgo), async () => {
    const { workspace } = await workspaceService.createWorkspace(root, { name: content.organisation.name, currency: content.organisation.currency }, account(founder.userId));
    workspaceId = workspace.workspaceId;
    ctx = workspaceService.workspaceContext(root, workspace);
  });
  content.people.filter((p) => p.userId !== founder.userId).forEach((p, i) => {
    at(daysAgo(seed.workspace.createdDaysAgo) + (i + 1) * 20 * 60_000, async () => {
      const invitation = await workspaceService.createInvitation(root, workspaceId, { email: p.email, roles: p.roles }, { userId: founder.userId, email: founder.email });
      now += 5 * 60_000;
      await workspaceService.acceptInvitation(root, invitation.invitationId, account(p.userId));
    });
  });
  at(daysAgo(seed.workspace.createdDaysAgo) + 12 * HOUR, () => workspaceService.setMemberRoles(root, workspaceId, founder.userId, founder.roles, { userId: founder.userId, email: founder.email }));
  at(daysAgo(seed.workspace.settingsDaysAgo), () => settingsService.putOrganisation(ctx, { name: content.organisation.name, businessUnits: content.organisation.businessUnits }, founder.userId));
  at(daysAgo(seed.workspace.settingsDaysAgo) + HOUR, () => settingsService.putRules(ctx, { rules: content.rules.rules }, 'demo-compliance'));
  at(daysAgo(seed.workspace.budgetsDaysAgo), () =>
    settingsService.putBudgets(
      ctx,
      {
        organisationMonthlyLimitMicros: content.budgets.organisationMonthlyLimitMicros,
        defaultUseCaseMonthlyLimitMicros: content.budgets.defaultUseCaseMonthlyLimitMicros,
        alertThresholdPercent: content.budgets.alertThresholdPercent,
        useCases: content.budgets.useCases ?? [],
      },
      new Set(content.cards.map((c) => c.card.id)),
      'demo-cfo',
    ),
  );

  // Each use case's history.
  const cards = new Map(content.cards.map((c) => [c.card.id, c]));
  const registeredAt = new Map<string, number>();
  const step = async (useCaseId: string, s: SeedStep): Promise<unknown> => {
    switch (s.do) {
      case 'register': {
        const { card, notes } = cards.get(useCaseId)!;
        const { kind: _kind, schemaVersion: _version, ...fields } = card;
        return registryService.registerUseCase(ctx, { card: fields, notes, alreadyInUse: s.alreadyInUse === true }, s.by);
      }
      case 'assess':
        return lifecycleService.assessUseCase(ctx, useCaseId, s.by);
      case 'request-approval':
        return approvalService.requestApproval(ctx, principal(s.by), useCaseId, { comment: s.comment });
      case 'request-exception':
        return approvalService.requestApproval(ctx, principal(s.by), useCaseId, { kind: 'exception', ruleId: s.ruleId, comment: s.comment });
      case 'sign': {
        const signer = principal(s.by);
        const open = (await approvalService.listApprovals(ctx, { useCaseId, state: 'pending' }))
          .filter((a) => a.signoffs.some((line) => !line.decision && signer.roles.includes(line.role)))
          .sort((a, b) => a.requestedAt.localeCompare(b.requestedAt))[0];
        if (!open) throw new Error(`demo content: ${useCaseId} has no open request waiting for ${s.by}`);
        return approvalService.decide(ctx, signer, open.approvalId, { decision: s.decision ?? 'approve', comment: s.comment });
      }
      case 'go-live':
        return lifecycleService.goLive(ctx, useCaseId, s.by);
      case 'pause':
        return lifecycleService.pauseUseCase(ctx, useCaseId, s.reason, s.by);
      case 'resume':
        return lifecycleService.resumeUseCase(ctx, useCaseId, s.by);
      case 'retire':
        return lifecycleService.retireUseCase(ctx, useCaseId, s.by);
      case 'review':
        return lifecycleService.reviewUseCase(ctx, useCaseId, s.by);
    }
  };
  for (const u of seed.useCases) {
    u.steps.forEach((s, i) => {
      // Steps of one use case on the same day stay in order, a few minutes apart.
      const when = daysAgo(s.daysAgo) + i * 7 * 60_000;
      if (s.do === 'register') registeredAt.set(u.id, when);
      at(when, () => step(u.id, s));
    });
  }

  // Monthly figures: each month is entered early in the following month (or, for a use case registered later,
  // straight after it was registered). The current month carries a whole month's figure.
  const asOfMonth = utcMonth(asOf);
  for (const profile of content.profiles) {
    const registered = registeredAt.get(profile.useCaseId);
    if (registered === undefined) throw new Error(`demo content: scenario ${profile.id} has no registered use case`);
    profileMonths(profile, asOfMonth, seed.activity?.[profile.useCaseId]?.endsMonthsAgo).forEach((month, index) => {
      const [y, m] = month.split('-').map(Number) as [number, number];
      const entered = Math.max(Date.UTC(y, m, 4, 9), registered + HOUR + index * 60_000);
      const note = month === asOfMonth ? 'Synthetic demo figure for the whole month' : 'Synthetic demo figure';
      at(entered, () => activityService.putMonth(ctx, profile.useCaseId, month, { ...syntheticMonth(profile, index), source: 'synthetic-demo', note }, SYNTHETIC_ACTOR, { allowSynthetic: true }));
    });
  }

  // Benefits: entered by an owner, then decided by Finance.
  for (const b of seed.benefits) {
    let benefitId = '';
    at(daysAgo(b.createdDaysAgo), async () => {
      const record = await benefitService.createBenefit(
        ctx,
        b.useCaseId,
        {
          type: b.type,
          periodStart: firstDay(activityService.monthsBefore(asOfMonth, b.startMonthsAgo)),
          periodEnd: lastDay(activityService.monthsBefore(asOfMonth, b.startMonthsAgo - b.months + 1)),
          quantity: b.quantity,
          unit: b.unit,
          unitValueMicros: b.unitValueMicros,
          marginPercent: b.marginPercent,
          evidence: b.evidence,
          assumptions: b.assumptions,
          attributionRef: b.attributionRef,
        },
        b.createdBy,
      );
      benefitId = record.benefitId;
    });
    if (b.state === 'claimed') continue;
    const decision = b.state === 'rejected' ? 'reject' : b.state === 'correction_requested' ? 'request_correction' : 'approve';
    at(daysAgo(b.decidedDaysAgo!), () => benefitService.validateBenefit(ctx, principal(b.decidedBy!), benefitId, { decision, comment: b.comment }));
    if (b.state === 'realised') at(daysAgo(b.realisedDaysAgo!), () => benefitService.realiseBenefit(ctx, principal(b.decidedBy!), benefitId, {}));
  }

  // The simulated AWS account: the IT lead looks, links the agents the content says are in the register, and the
  // daily check then reads usage for them.
  if (agents && content.awsAgents) {
    const linked = content.awsAgents.agents.filter((a) => a.useCaseId);
    // Last, and after every made-up figure: a reading then sits beside a figure instead of creating the month.
    const last = asOf.getTime();
    at(last, () => agentService.refresh(ctx, { type: 'human', id: linked[0]?.linkedBy ?? founder.userId }));
    linked.forEach((a) => at(last, () => agentService.linkAgent(ctx, a.useCaseId!, agentService.agentKeyOf({ kind: a.kind, region: content.awsAgents!.region, resourceId: a.resourceId }), a.linkedBy!)));
    at(last, () => agentService.refresh(ctx, agentService.systemActor));
  }

  const ordered = timeline.map((e, i) => ({ ...e, i })).sort((a, b) => a.at - b.at || a.i - b.i);
  now = 0;
  for (const event of ordered) {
    // Time never runs backwards (a step may have nudged the clock forward) and never passes the build time.
    now = Math.min(Math.max(now + 1000, event.at), asOf.getTime());
    await event.run();
  }
  now = asOf.getTime();
  // Works out the setup checklist once, so a visitor's first page does not have to.
  await workspaceService.getSetup(ctx, root);

  return { items: store.dump() as Partial<Record<TableName, Item[]>>, blobs: [...blobs.objects.entries()], workspaceId, asOf: asOf.toISOString() };
}

/** Copies a built workspace into a visitor's own storage. Nothing mutable is shared between visitors. */
export async function cloneBaseline(baseline: Baseline, target: { store: TableStore; blobs: BlobStore }): Promise<void> {
  await Promise.all(Object.entries(baseline.items).map(([table, list]) => putAll(target.store, table as TableName, list ?? [])));
  for (let i = 0; i < baseline.blobs.length; i += 16) {
    await Promise.all(baseline.blobs.slice(i, i + 16).map(([key, body]) => target.blobs.putImmutable(key, body, 'text/markdown; charset=utf-8')));
  }
}
