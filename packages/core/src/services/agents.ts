// SPDX-License-Identifier: Apache-2.0
// AI agents in the installation's own AWS account: what the connection found, which register entry each belongs
// to, and whether a decision made here (pause, retire, resume) has been applied at AWS.
//
// Three rules hold throughout. People decide and this code applies: nothing here switches an agent because of a
// rule, a budget or a missing approval. An agent is only ever said to be off when AWS reported it off. And a
// decision that could not be applied stays recorded, with the entry saying plainly that AWS does not match it.
import {
  AWS_AGENT_KEY_REGEX,
  AWS_AGENT_KIND_LABELS,
  type AgentSwitchState,
  type AtAwsOutcome,
  type AuditEvent,
  type AwsAgentKind,
  type AwsAgentView,
  type AwsAgentsView,
  type DashboardNotice,
} from '@acp/contracts';
import { AgentConnectorError, type AgentConnector, type AgentRef, type AgentSwitchResult, type AppContext, type FoundAgent } from '../ports';
import { AcpError, conflict, invalid, notFound } from '../errors';
import { utcMonth } from '../ids';
import { queryAll, revisionIs, type Item } from '../store';
import { monthsBefore, recordProviderReading } from './activity';
import { audit, byHuman } from './audit';
import { AWS_AGENTS_PK, awsAgentSk, listUseCaseItems, mutateUseCase, requireUseCase, wantedOf, type StoredAwsLink, type UseCaseItem } from './registry';

/** The system actor for what the daily check does. */
export const AWS_CONNECTION_ACTOR = 'aws-connection';
const CHECK_SK = 'CHECK';

export type Actor = AuditEvent['actor'];
export const systemActor: Actor = { type: 'system', id: AWS_CONNECTION_ACTOR };

interface AgentItem extends Item {
  agentKey: string;
  kind: AwsAgentKind;
  region: string;
  resourceId: string;
  arn: string;
  name: string;
  status: string;
  canSwitch: boolean;
  firstSeenAt: string;
  lastSeenAt: string;
  present: boolean;
  useCaseId?: string;
  reported?: AgentSwitchState;
  checkedAt?: string;
  revision: number;
}

interface CheckItem extends Item {
  at: string;
  by: string;
  complete: boolean;
  errors: Array<{ region: string; kind: AwsAgentKind | 'usage'; message: string }>;
}

export const agentKeyOf = (a: Pick<AgentRef, 'kind' | 'region' | 'resourceId'>): string => `${a.kind}:${a.region}:${a.resourceId}`;
const refOf = (a: Pick<AgentRef, 'kind' | 'region' | 'resourceId' | 'arn'>): AgentRef => ({ kind: a.kind, region: a.region, resourceId: a.resourceId, arn: a.arn });
const clip = (s: string, n = 300) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
/** What went wrong, in words that can be shown and kept: a connector's own message, or a plain fallback. */
const reasonOf = (e: unknown): string => (e instanceof AgentConnectorError ? clip(e.message) : 'AWS could not be reached');

const listAgentItems = async (ctx: AppContext): Promise<AgentItem[]> => (await queryAll(ctx.store, 'registry', { pk: AWS_AGENTS_PK, skPrefix: 'AGENT#' }, 5000)) as AgentItem[];
const getAgentItem = async (ctx: AppContext, agentKey: string): Promise<AgentItem | undefined> => (await ctx.store.get('registry', AWS_AGENTS_PK, awsAgentSk(agentKey))) as AgentItem | undefined;
const putAgentItem = (ctx: AppContext, item: AgentItem, expected: number) => ctx.store.put('registry', { ...item, revision: expected + 1 }, revisionIs(expected));

function connector(ctx: AppContext): AgentConnector {
  if (!ctx.agents) throw new AcpError('not_found', 'this installation has no connection to AWS agents', { status: 404 });
  return ctx.agents;
}

// ---------------- reading ----------------

/** Entries whose decision and AWS disagree, among those that are linked. */
const hasProblem = (u: UseCaseItem): boolean => Boolean(u.awsAgent?.problem);

/** The page: every agent found, and whether each is in the register. */
export async function agentsView(ctx: AppContext): Promise<AwsAgentsView> {
  const c = ctx.agents;
  if (!c) return { mode: 'off', simulated: false, regions: [], agents: [], counts: { found: 0, unregistered: 0, problems: 0 } };
  const [items, check, useCases] = await Promise.all([listAgentItems(ctx), ctx.store.get('registry', AWS_AGENTS_PK, CHECK_SK) as Promise<CheckItem | undefined>, listUseCaseItems(ctx)]);
  const byId = new Map(useCases.map((u) => [u.useCaseId, u]));
  const agents: AwsAgentView[] = items
    .map((a) => {
      const linked = a.useCaseId ? byId.get(a.useCaseId) : undefined;
      return {
        agentKey: a.agentKey,
        kind: a.kind,
        region: a.region,
        resourceId: a.resourceId,
        arn: a.arn,
        name: a.name,
        status: a.status,
        firstSeenAt: a.firstSeenAt,
        lastSeenAt: a.lastSeenAt,
        present: a.present,
        canSwitch: c.mode === 'full' && a.canSwitch,
        // Only a link the entry itself still holds counts: the entry is where a link is recorded.
        ...(linked?.awsAgent?.agentKey === a.agentKey ? { useCase: { useCaseId: linked.useCaseId, name: linked.name, state: linked.state } } : {}),
      };
    })
    .sort((x, y) => x.name.localeCompare(y.name) || x.agentKey.localeCompare(y.agentKey));
  return {
    mode: c.mode,
    simulated: c.simulated,
    regions: [...c.regions],
    ...(c.switchTag ? { switchTag: c.switchTag } : {}),
    ...(check ? { lastCheck: { at: check.at, by: check.by, complete: check.complete, errors: check.errors } } : {}),
    agents,
    counts: {
      found: agents.filter((a) => a.present).length,
      unregistered: agents.filter((a) => a.present && !a.useCase).length,
      problems: useCases.filter(hasProblem).length,
    },
  };
}

/** What the IT lead's view says needs attention. Empty when the installation has no connection. */
export async function notices(ctx: AppContext): Promise<DashboardNotice[]> {
  if (!ctx.agents) return [];
  const v = await agentsView(ctx);
  const where = ctx.agents.simulated ? 'the simulated AWS account' : 'your AWS account';
  const out: DashboardNotice[] = [];
  const n = v.counts.unregistered;
  if (n > 0) out.push({ code: 'aws_agents_unregistered', message: `${n} AWS agent${n === 1 ? ' is' : 's are'} running in ${where} and ${n === 1 ? 'is' : 'are'} not in the register.`, href: '/aws-agents' });
  const p = v.counts.problems;
  if (p > 0) out.push({ code: 'aws_switch_problems', message: `${p} use case${p === 1 ? '' : 's'}: what the register says and what AWS reports differ (for example paused here, still on at AWS).`, href: '/aws-agents' });
  if (v.lastCheck && !v.lastCheck.complete) out.push({ code: 'aws_check_incomplete', message: 'The last look at AWS was incomplete: part of the account could not be read, so agents may be missing from the list.', href: '/aws-agents' });
  return out;
}

// ---------------- what AWS says against what the register says ----------------

/**
 * The problem an entry should show, given what AWS reports now. Undefined: nothing to show. A failed or partial
 * attempt keeps its own wording until AWS reports the state the decision asked for.
 */
export function problemFor(useCase: Pick<UseCaseItem, 'state'>, link: StoredAwsLink, seen: { present: boolean; reported: AgentSwitchState; canSwitch: boolean }, at: string): StoredAwsLink['problem'] {
  if (!seen.present) return link.problem?.code === 'agent_missing' ? link.problem : { code: 'agent_missing', message: 'AWS no longer lists this agent. It may have been deleted there.', at };
  if (seen.reported === 'unknown') return link.problem?.code === 'agent_missing' ? undefined : link.problem;
  const wanted = wantedOf(useCase);
  if (wanted === 'off') {
    if (seen.reported === 'off') return undefined;
    if (link.problem && link.problem.code !== 'agent_missing' && link.problem.code !== 'drift') return link.problem;
    const how = seen.reported === 'partly_off' ? 'only partly off' : 'still taking requests';
    const next = seen.canSwitch ? 'Try again to switch it off.' : 'This installation may not switch this agent: switch it off at AWS.';
    return link.problem?.code === 'drift' ? link.problem : { code: 'drift', message: `${useCase.state === 'retired' ? 'Retired' : 'Paused'} here, but AWS reports it is ${how}. ${next}`, at };
  }
  if (useCase.state === 'live' && seen.reported === 'off') {
    if (link.problem && link.problem.code !== 'agent_missing' && link.problem.code !== 'drift') return link.problem;
    return link.problem?.code === 'drift' ? link.problem : { code: 'drift', message: 'Live here, but AWS reports it is refusing requests. Someone may have switched it off at AWS.', at };
  }
  return undefined;
}

const sameProblem = (a: StoredAwsLink['problem'], b: StoredAwsLink['problem']) => a?.code === b?.code && a?.message === b?.message;

/** Stores what the entry should show, when that changed. Returns the entry as it now stands. */
async function setProblem(ctx: AppContext, useCase: UseCaseItem, problem: StoredAwsLink['problem']): Promise<UseCaseItem> {
  if (!useCase.awsAgent || sameProblem(useCase.awsAgent.problem, problem)) return useCase;
  return mutateUseCase(ctx, useCase.useCaseId, (a) => (a.awsAgent && !sameProblem(a.awsAgent.problem, problem) ? { ...a, awsAgent: { ...a.awsAgent, problem } } : null));
}

/** Writes what AWS reported for one agent. Lost races are harmless: the next check writes again. */
async function observe(ctx: AppContext, agentKey: string, reported: AgentSwitchState, at: string): Promise<void> {
  const item = await getAgentItem(ctx, agentKey);
  if (!item) return;
  await putAgentItem(ctx, { ...item, reported, checkedAt: at }, item.revision).catch(() => undefined);
}

// ---------------- the check ----------------

const inParallel = async <T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> => {
  const out: R[] = [];
  for (let i = 0; i < items.length; i += limit) out.push(...(await Promise.all(items.slice(i, i + limit).map(fn))));
  return out;
};

/**
 * Looks at AWS: which agents exist, whether the linked ones take requests, and how much they were used this month
 * and last. Run once a day and by "Refresh now". It changes nothing at AWS, and it does not correct drift: it
 * reports it, and a person decides.
 */
export async function refresh(ctx: AppContext, actor: Actor, requestId?: string): Promise<AwsAgentsView> {
  const c = connector(ctx);
  const at = ctx.clock.now().toISOString();
  let found: FoundAgent[] = [];
  let errors: CheckItem['errors'];
  let listed = true;
  try {
    const listing = await c.list();
    found = listing.agents;
    errors = listing.errors.map((e) => ({ region: e.region, kind: e.kind, message: clip(e.message) }));
  } catch (e) {
    listed = false;
    errors = c.regions.flatMap((region) => (['bedrock-agent', 'agentcore-runtime'] as const).map((kind) => ({ region, kind, message: reasonOf(e) })));
  }
  const failed = new Set<string>(errors.map((e) => `${e.kind}:${e.region}`));
  const existing = new Map((await listAgentItems(ctx)).map((a) => [a.agentKey, a]));

  // What was found is written; what was not found is marked absent only where AWS was actually read.
  const seenKeys = new Set<string>();
  for (const f of found) {
    const agentKey = agentKeyOf(f);
    if (!AWS_AGENT_KEY_REGEX.test(agentKey)) continue;
    seenKeys.add(agentKey);
    const before = existing.get(agentKey);
    const next: AgentItem = {
      ...(before ?? { pk: AWS_AGENTS_PK, sk: awsAgentSk(agentKey), agentKey, firstSeenAt: at, revision: 0 }),
      kind: f.kind,
      region: f.region,
      resourceId: f.resourceId,
      arn: f.arn,
      name: clip(f.name, 200),
      status: clip(f.status, 60),
      canSwitch: f.canSwitch,
      lastSeenAt: at,
      present: true,
    } as AgentItem;
    await putAgentItem(ctx, next, before?.revision ?? 0).catch(() => undefined);
    existing.set(agentKey, { ...next, revision: (before?.revision ?? 0) + 1 });
  }
  if (listed) {
    for (const a of existing.values()) {
      if (seenKeys.has(a.agentKey) || !a.present || failed.has(`${a.kind}:${a.region}`) || !c.regions.includes(a.region)) continue;
      await putAgentItem(ctx, { ...a, present: false }, a.revision).catch(() => undefined);
      existing.set(a.agentKey, { ...a, present: false, revision: a.revision + 1 });
    }
  }

  // Linked entries: read the agent's state, and say so when it is not what the register decided.
  const linked = (await listUseCaseItems(ctx)).filter((u) => u.awsAgent && existing.has(u.awsAgent.agentKey));
  let drift = 0;
  await inParallel(linked, 4, async (u) => {
    const link = u.awsAgent!;
    const record = existing.get(link.agentKey)!;
    let reported: AgentSwitchState = 'unknown';
    if (record.present) {
      try {
        reported = (await c.readState(refOf(link))).state;
      } catch {
        reported = 'unknown';
      }
      if (reported !== 'unknown') await observe(ctx, link.agentKey, reported, at);
    }
    const problem = problemFor(u, link, { present: record.present, reported, canSwitch: c.mode === 'full' && record.canSwitch }, at);
    if (sameProblem(link.problem, problem)) return;
    await setProblem(ctx, u, problem);
    if (problem && (problem.code === 'drift' || problem.code === 'agent_missing')) {
      drift++;
      await audit(ctx, { actor: systemActor, action: 'awsAgent.drift', target: { type: 'use_case', id: u.useCaseId }, outcome: 'failed', reason: problem.message, useCaseId: u.useCaseId, requestId, details: { agentKey: link.agentKey, reported, simulated: c.simulated } });
    }
  });

  // Usage for this month and last. Cost is not read: AWS does not report it for an agent.
  const present = linked.filter((u) => existing.get(u.awsAgent!.agentKey)!.present);
  if (present.length > 0) {
    const thisMonth = utcMonth(ctx.clock.now());
    for (const month of [monthsBefore(thisMonth, 1), thisMonth]) {
      try {
        const readings = new Map((await c.readUsage(present.map((u) => refOf(u.awsAgent!)), month)).map((r) => [r.arn, r.uses]));
        for (const u of present) {
          const uses = readings.get(u.awsAgent!.arn);
          if (typeof uses === 'number' && Number.isSafeInteger(uses) && uses >= 0) await recordProviderReading(ctx, u.useCaseId, month, uses, c.simulated);
        }
      } catch (e) {
        errors.push({ region: '-', kind: 'usage', message: `Usage for ${month} could not be read: ${reasonOf(e)}` });
      }
    }
  }

  const complete = errors.length === 0;
  await ctx.store.put('registry', { pk: AWS_AGENTS_PK, sk: CHECK_SK, at, by: actor.id, complete, errors: errors.slice(0, 50) });
  const view = await agentsView(ctx);
  await audit(ctx, {
    actor,
    action: 'awsAgents.check',
    target: { type: 'aws_agents', id: 'account' },
    outcome: complete ? 'success' : 'failed',
    reason: complete ? undefined : clip(errors.map((e) => e.message).join('; ')),
    requestId,
    details: { found: view.counts.found, unregistered: view.counts.unregistered, problems: view.counts.problems, newDrift: drift, simulated: c.simulated },
  });
  return view;
}

// ---------------- linking ----------------

/**
 * Whether this agent could be linked to a new entry now: it was found by the connection, is still there and belongs
 * to no entry. Asked before an entry is made for it, so that a wrong key makes nothing.
 */
export async function requireLinkable(ctx: AppContext, agentKey: unknown): Promise<void> {
  connector(ctx);
  if (typeof agentKey !== 'string' || !AWS_AGENT_KEY_REGEX.test(agentKey)) throw invalid('agentKey must name an agent found in the AWS account');
  const agent = await getAgentItem(ctx, agentKey);
  if (!agent || !agent.present) throw notFound('AWS agent');
  if (agent.useCaseId) {
    const other = await ctx.store.get('registry', `USECASE#${agent.useCaseId}`, 'META');
    if ((other as UseCaseItem | undefined)?.awsAgent?.agentKey === agentKey) throw conflict('this AWS agent is already linked to another use case');
  }
}

/** Links a register entry to an agent the connection found. One agent belongs to one entry. */
export async function linkAgent(ctx: AppContext, useCaseId: string, agentKey: unknown, actor: string, requestId?: string): Promise<UseCaseItem> {
  const c = connector(ctx);
  if (typeof agentKey !== 'string' || !AWS_AGENT_KEY_REGEX.test(agentKey)) throw invalid('agentKey must name an agent found in the AWS account');
  const [useCase, agent] = await Promise.all([requireUseCase(ctx, useCaseId), getAgentItem(ctx, agentKey)]);
  // Only what the connection itself found can be linked: a link is never made from something a person typed.
  if (!agent || !agent.present) throw notFound('AWS agent');
  if (useCase.awsAgent?.agentKey === agentKey && agent.useCaseId === useCaseId) return useCase;
  if (useCase.state === 'retired') throw conflict('this use case is retired');
  if (useCase.awsAgent) throw conflict('this use case is already linked to an AWS agent; remove that link first');
  if (agent.useCaseId && agent.useCaseId !== useCaseId) {
    const other = await ctx.store.get('registry', `USECASE#${agent.useCaseId}`, 'META');
    if ((other as UseCaseItem | undefined)?.awsAgent?.agentKey === agentKey) throw conflict('this AWS agent is already linked to another use case');
  }
  const at = ctx.clock.now().toISOString();
  const link: StoredAwsLink = { agentKey, kind: agent.kind, region: agent.region, resourceId: agent.resourceId, arn: agent.arn, name: agent.name, linkedAt: at, linkedBy: actor };
  try {
    await ctx.store.transact([
      { type: 'put', table: 'registry', item: { ...agent, useCaseId, revision: agent.revision + 1 }, condition: revisionIs(agent.revision) },
      { type: 'put', table: 'registry', item: { ...useCase, awsAgent: link, revision: useCase.revision + 1, updatedAt: at }, condition: revisionIs(useCase.revision) },
    ]);
  } catch (e) {
    if ((e as { name?: string }).name === 'ConditionFailedError') throw conflict('this use case or agent was changed by someone else; try again');
    throw e;
  }
  await audit(ctx, { actor: byHuman(actor), action: 'awsAgent.link', target: { type: 'use_case', id: useCaseId }, outcome: 'success', useCaseId, requestId, details: { agentKey, kind: AWS_AGENT_KIND_LABELS[agent.kind], simulated: c.simulated } });
  // Say straight away whether AWS matches the entry (linking a paused entry to a running agent switches nothing).
  const reported: AgentSwitchState = await c.readState(refOf(link)).then((r) => r.state, () => 'unknown' as const);
  if (reported !== 'unknown') await observe(ctx, agentKey, reported, at);
  const linked = await requireUseCase(ctx, useCaseId);
  return setProblem(ctx, linked, problemFor(linked, link, { present: true, reported, canSwitch: c.mode === 'full' && agent.canSwitch }, at));
}

export async function unlinkAgent(ctx: AppContext, useCaseId: string, actor: string, requestId?: string): Promise<UseCaseItem> {
  const useCase = await requireUseCase(ctx, useCaseId);
  const link = useCase.awsAgent;
  if (!link) return useCase;
  const agent = await getAgentItem(ctx, link.agentKey);
  // Removing the link while this register holds the agent off would leave it off with nothing here saying why.
  if (link.offByRegister && agent?.present !== false) throw conflict('this register switched the agent off; resume the use case (which switches it back on) before removing the link');
  const next = await mutateUseCase(ctx, useCaseId, (a) => (a.awsAgent ? { ...a, awsAgent: undefined } : null));
  if (agent?.useCaseId === useCaseId) await putAgentItem(ctx, { ...agent, useCaseId: undefined }, agent.revision).catch(() => undefined);
  await audit(ctx, { actor: byHuman(actor), action: 'awsAgent.unlink', target: { type: 'use_case', id: useCaseId }, outcome: 'success', useCaseId, requestId, details: { agentKey: link.agentKey } });
  return next;
}

// ---------------- applying a decision ----------------

export interface Applied {
  useCase: UseCaseItem;
  atAws: AtAwsOutcome;
  /** One or two plain sentences for the person who made the decision. */
  notice: string;
}

const NOT_LINKED = 'This register is not connected to the tool, so it has not been switched off: do that with its provider or owner.';

function noticeFor(useCase: UseCaseItem, wanted: 'on' | 'off', atAws: AtAwsOutcome, detail: string, simulated: boolean): string {
  const done = useCase.state === 'retired' ? 'Retired' : wanted === 'off' ? 'Paused' : 'Resumed';
  const recorded = `Recorded as ${done.toLowerCase()}`;
  const sim = simulated ? ' (Simulated: no real AWS agent was switched.)' : '';
  switch (atAws) {
    case 'not_linked':
      return wanted === 'off' ? `${recorded}. ${NOT_LINKED}` : `${recorded}. This register is not connected to the tool, so nothing was switched on.`;
    case 'read_only':
      return `${recorded}. Its AWS agent has NOT been switched ${wanted}: ${detail}`;
    case 'applied':
      return wanted === 'off' ? `${done}, and switched off at AWS: the agent now refuses new requests. Work already under way may finish.${sim}` : `${done}, and switched back on at AWS.${sim}`;
    case 'partly_applied':
      return `${recorded}, but only partly applied at AWS: ${detail} Try again from the entry.${sim}`;
    case 'not_applied':
      return `${recorded}, but NOT applied at AWS: ${detail} ${wanted === 'off' ? 'The agent may still be taking requests. ' : ''}Try again from the entry.${sim}`;
  }
}

/**
 * Applies the entry's recorded decision to its linked agent: off when it is paused or retired, on otherwise. The
 * decision itself is already recorded and stays recorded whatever happens here. The outcome is read back from AWS,
 * written to the audit trail and, when AWS does not match, shown on the entry until it does.
 */
export async function applyDecision(ctx: AppContext, useCase: UseCaseItem, actor: string, requestId?: string): Promise<Applied> {
  const link = useCase.awsAgent;
  const c = ctx.agents;
  const wanted = wantedOf(useCase);
  if (!link || !c) return { useCase, atAws: 'not_linked', notice: noticeFor(useCase, wanted, 'not_linked', '', false) };
  // Switching on only ever undoes what this register switched off.
  if (wanted === 'on' && !link.offByRegister) {
    const cleared = await setProblem(ctx, useCase, link.problem?.code === 'agent_missing' ? link.problem : undefined);
    return { useCase: cleared, atAws: 'applied', notice: `Recorded as ${useCase.state === 'live' ? 'live' : useCase.state}. This register had not switched its AWS agent off, so there was nothing to switch back on.` };
  }
  const at = ctx.clock.now().toISOString();
  const agent = await getAgentItem(ctx, link.agentKey);
  const record = (outcome: 'success' | 'failed', atAws: AtAwsOutcome, reported: AgentSwitchState, reason?: string) =>
    audit(ctx, { actor: byHuman(actor), action: wanted === 'off' ? 'awsAgent.switchOff' : 'awsAgent.switchOn', target: { type: 'use_case', id: useCase.useCaseId }, outcome, reason, useCaseId: useCase.useCaseId, requestId, details: { agentKey: link.agentKey, atAws, reported, simulated: c.simulated } });

  const mayNot = c.mode !== 'full' ? 'this installation only reads from AWS. Switch it at AWS.' : agent && !agent.canSwitch ? 'this installation may not switch this agent (it does not carry the tag switching is limited to). Switch it at AWS.' : undefined;
  if (mayNot) {
    const message = `Not applied at AWS: ${mayNot}`;
    const next = await mutateUseCase(ctx, useCase.useCaseId, (a) => (a.awsAgent ? { ...a, awsAgent: { ...a.awsAgent, problem: wanted === 'off' ? { code: 'not_applied', message, at } : a.awsAgent.problem } } : null));
    await record('failed', 'read_only', agent?.reported ?? 'unknown', message);
    return { useCase: next, atAws: 'read_only', notice: noticeFor(useCase, wanted, 'read_only', mayNot, c.simulated) };
  }

  let result: AgentSwitchResult | undefined;
  let failure = '';
  try {
    result = wanted === 'off' ? await c.switchOff(refOf(link)) : await c.switchOn(refOf(link), link.restore);
  } catch (e) {
    failure = reasonOf(e);
  }
  let atAws: AtAwsOutcome;
  if (!result) atAws = 'not_applied';
  else if (wanted === 'off') atAws = result.state === 'off' ? 'applied' : result.state === 'partly_off' ? 'partly_applied' : 'not_applied';
  else atAws = result.failures.length === 0 && result.state !== 'off' && result.state !== 'unknown' ? 'applied' : result.state === 'off' || result.state === 'unknown' ? 'not_applied' : 'partly_applied';
  const detail = clip(result ? [result.detail, ...result.failures].filter(Boolean).join(' ') : failure);
  const problem: StoredAwsLink['problem'] = atAws === 'applied' ? undefined : { code: atAws === 'partly_applied' ? 'partly_applied' : 'not_applied', message: `${atAws === 'partly_applied' ? 'Only partly' : 'Not'} switched ${wanted} at AWS: ${detail}`, at };

  const next = await mutateUseCase(ctx, useCase.useCaseId, (a) => {
    if (!a.awsAgent) return null;
    const l: StoredAwsLink = { ...a.awsAgent, problem };
    if (wanted === 'off' && result) {
      // A second attempt must not forget what the first one changed.
      const aliasIds = [...new Set([...(l.restore?.aliasIds ?? []), ...(result.restore?.aliasIds ?? [])])];
      const statement = l.restore?.statement === true || result.restore?.statement === true;
      // Only what this register changed is its to undo: an agent someone else switched off is left as they left it.
      if (aliasIds.length > 0 || statement) {
        l.restore = { ...(aliasIds.length > 0 ? { aliasIds } : {}), ...(statement ? { statement } : {}) };
        l.offByRegister = true;
      }
    }
    if (wanted === 'on' && atAws === 'applied') {
      l.restore = undefined;
      l.offByRegister = undefined;
    }
    return { ...a, awsAgent: l };
  });
  if (result && result.state !== 'unknown') await observe(ctx, link.agentKey, result.state, at);
  await record(atAws === 'applied' ? 'success' : 'failed', atAws, result?.state ?? 'unknown', atAws === 'applied' ? undefined : detail);
  return { useCase: next, atAws, notice: noticeFor(useCase, wanted, atAws, detail, c.simulated) };
}

/** "Try again": applies the entry's recorded decision once more. */
export async function retryDecision(ctx: AppContext, useCaseId: string, actor: string, requestId?: string): Promise<Applied> {
  connector(ctx);
  const useCase = await requireUseCase(ctx, useCaseId);
  if (!useCase.awsAgent) throw conflict('this use case is not linked to an AWS agent');
  // A live entry whose agent someone switched off at AWS is theirs to switch back on: this register only undoes its own switch-off.
  if (wantedOf(useCase) === 'on' && !useCase.awsAgent.offByRegister) throw conflict('this register did not switch the agent off, so it has nothing to switch back on; do that at AWS, then refresh');
  return applyDecision(ctx, useCase, actor, requestId);
}
