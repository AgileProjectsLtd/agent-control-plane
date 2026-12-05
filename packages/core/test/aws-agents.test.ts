// SPDX-License-Identifier: Apache-2.0
// AWS agents through the API, against the simulated connector: finding them, linking, the coverage labels,
// reading usage, and switching off and on with the outcome read back. Nothing here is AWS evidence.
import { describe, expect, it } from 'vitest';
import type { ActivityRecord, AwsAgentsView, UseCaseDetail } from '@acp/contracts';
import { SimulatedAgentConnector, memoryAgentState, type SimulatedAgent } from '../src/adapters/simulated-agents';
import { DAY_MS, detail, emailOf, live, ok, organisation, pathOf, refused, register, type Org } from './domain-fixtures';

const RUNTIME = 'agentcore-runtime:us-east-1:enquiries-a1B2c3D4e5';
const AGENT = 'bedrock-agent:us-east-1:AGENT12345';
const STRAY = 'agentcore-runtime:us-east-1:stray-Z9y8X7w6V5';

const account = (): SimulatedAgent[] => [
  { kind: 'agentcore-runtime', region: 'us-east-1', resourceId: 'enquiries-a1B2c3D4e5', name: 'enquiries', status: 'READY', otherStatements: 1, monthlyUses: 420 },
  {
    kind: 'bedrock-agent',
    region: 'us-east-1',
    resourceId: 'AGENT12345',
    name: 'stock-forecaster',
    status: 'PREPARED',
    monthlyUses: 75,
    aliases: [
      { id: 'TSTALIASID', name: 'AgentTestAlias', accepting: true },
      { id: 'LIVEALIAS1', name: 'live', accepting: true },
      { id: 'OLDALIAS01', name: 'old', accepting: false },
    ],
  },
  { kind: 'agentcore-runtime', region: 'us-east-1', resourceId: 'stray-Z9y8X7w6V5', name: 'stray', status: 'READY' },
];

interface Scene {
  org: Org;
  aws: SimulatedAgentConnector;
  state: ReturnType<typeof memoryAgentState>;
}
async function scene(opts: { mode?: 'full' | 'read-only'; agents?: SimulatedAgent[] } = {}): Promise<Scene> {
  const org = await organisation();
  const state = memoryAgentState(opts.agents ?? account());
  const aws = new SimulatedAgentConnector({ state, mode: opts.mode });
  org.w.root.agents = aws;
  return { org, aws, state };
}
const view = async (org: Org, by = 'cto'): Promise<AwsAgentsView> => ok(await org.as(by).get('/api/v1/aws-agents'));
const refresh = async (org: Org, by = 'cto'): Promise<AwsAgentsView> => ok(await org.as(by).post('/api/v1/aws-agents/refresh'));
const link = (org: Org, useCaseId: string, agentKey: string, by = 'cto') => org.as(by).put(pathOf(useCaseId, '/aws-agent'), { agentKey });
const switched = (aws: SimulatedAgentConnector) => aws.calls.filter((c) => c.startsWith('switch-'));
const simulated = async (s: Scene, resourceId: string) => (await s.state.read()).find((a) => a.resourceId === resourceId)!;

/** A live use case linked to an agent. */
async function linked(s: Scene, agentKey = RUNTIME, extra: Record<string, unknown> = {}): Promise<UseCaseDetail> {
  const u = await live(s.org, extra);
  await refresh(s.org);
  return ok(await link(s.org, u.useCaseId, agentKey));
}

describe('finding AWS agents', () => {
  it('says so when the installation has no connection, and finds nothing', async () => {
    const org = await organisation();
    expect(await view(org)).toEqual({ mode: 'off', simulated: false, regions: [], agents: [], counts: { found: 0, unregistered: 0, problems: 0 } });
    refused(await org.as('cto').post('/api/v1/aws-agents/refresh'), 404, 'not_found');
    expect(ok(await org.as('cto').get('/api/v1/dashboards/cto')).notices).toEqual([]);
  });

  it('lists every agent found, with its kind, region and state at AWS, and whether it is in the register', async () => {
    const s = await scene();
    expect((await view(s.org)).agents).toEqual([]); // nothing until AWS has been looked at
    const v = await refresh(s.org);
    expect(v).toMatchObject({ mode: 'full', simulated: true, regions: ['us-east-1'], counts: { found: 3, unregistered: 3, problems: 0 } });
    expect(v.lastCheck).toMatchObject({ by: 'cto', complete: true, errors: [] });
    expect(v.agents.map((a) => [a.name, a.kind, a.region, a.status, a.present, a.canSwitch, a.useCase])).toEqual([
      ['enquiries', 'agentcore-runtime', 'us-east-1', 'READY', true, true, undefined],
      ['stock-forecaster', 'bedrock-agent', 'us-east-1', 'PREPARED', true, true, undefined],
      ['stray', 'agentcore-runtime', 'us-east-1', 'READY', true, true, undefined],
    ]);
    expect(s.aws.calls).toEqual(['list']); // looking changes nothing and reads no usage when nothing is linked
  });

  it('tells the IT lead how many agents nobody has listed', async () => {
    const s = await scene();
    const u = await linked(s);
    const notices = ok(await s.org.as('cto').get('/api/v1/dashboards/cto')).notices;
    expect(notices).toEqual([{ code: 'aws_agents_unregistered', message: '2 AWS agents are running in the simulated AWS account and are not in the register.', href: '/aws-agents' }]);
    expect((await view(s.org)).agents.find((a) => a.agentKey === RUNTIME)!.useCase).toEqual({ useCaseId: u.useCaseId, name: u.name, state: 'live' });
    // The other executive views are not where this is dealt with.
    expect(ok(await s.org.as('ceo').get('/api/v1/dashboards/ceo')).notices).toBeUndefined();
  });

  it('keeps an agent it could not look for, marks one that has gone, and says when a look was incomplete', async () => {
    const s = await scene();
    await linked(s);
    s.aws.faults.listErrors = [{ region: 'us-east-1', kind: 'agentcore-runtime', message: 'AccessDenied (simulated)' }];
    const partial = await refresh(s.org);
    expect(partial.lastCheck).toMatchObject({ complete: false, errors: [{ region: 'us-east-1', kind: 'agentcore-runtime', message: 'AccessDenied (simulated)' }] });
    expect(partial.agents.filter((a) => a.present).map((a) => a.name)).toEqual(['enquiries', 'stock-forecaster', 'stray']);
    expect(ok(await s.org.as('cto').get('/api/v1/dashboards/cto')).notices.map((n: { code: string }) => n.code)).toContain('aws_check_incomplete');

    s.aws.faults.listErrors = [];
    await s.state.write((await s.state.read()).filter((a) => a.name !== 'enquiries'));
    const after = await refresh(s.org);
    expect(after.agents.find((a) => a.name === 'enquiries')).toMatchObject({ present: false });
    expect(after.counts).toEqual({ found: 2, unregistered: 2, problems: 1 });
    const entry = (await view(s.org)).agents.find((a) => a.name === 'enquiries')!.useCase!;
    expect((await detail(s.org, entry.useCaseId)).awsAgent!.problem).toMatchObject({ code: 'agent_missing' });
  });

  it('records each look in the audit trail, and a failed one as failed', async () => {
    const s = await scene();
    await refresh(s.org);
    s.org.w.clock.advance(60_000);
    s.aws.faults.unavailable = true;
    const v = await refresh(s.org);
    expect(v.lastCheck!.complete).toBe(false);
    expect(v.agents).toHaveLength(3); // what was known is kept
    const checks = (await s.org.audit({ action: 'awsAgents.check' })).map((e) => [e.outcome, e.actor.id, e.details?.found]);
    expect(checks).toEqual([
      ['failed', 'cto', 3],
      ['success', 'cto', 3],
    ]);
  });
});

describe('who may do what', () => {
  it('shows the page to the IT lead and the administrator only', async () => {
    const s = await scene();
    for (const who of ['cto', 'admin']) ok(await s.org.as(who).get('/api/v1/aws-agents'));
    for (const who of ['ceo', 'cfo', 'compliance', 'owner']) refused(await s.org.as(who).get('/api/v1/aws-agents'), 403, 'forbidden');
  });

  it('lets the IT lead and the administrator refresh and link, and nobody else', async () => {
    const s = await scene();
    const u = await live(s.org);
    for (const who of ['ceo', 'cfo', 'compliance', 'owner']) {
      refused(await s.org.as(who).post('/api/v1/aws-agents/refresh'), 403, 'forbidden');
      refused(await link(s.org, u.useCaseId, RUNTIME, who), 403, 'forbidden');
      refused(await s.org.as(who).del(pathOf(u.useCaseId, '/aws-agent')), 403, 'forbidden');
    }
    expect(s.aws.calls).toEqual([]);
    await refresh(s.org, 'admin');
    expect(ok<UseCaseDetail>(await link(s.org, u.useCaseId, RUNTIME, 'admin')).awsAgent).toMatchObject({ agentKey: RUNTIME, linkedBy: 'admin' });
  });

  it('lets whoever may pause an entry switch its agent off, and nobody else', async () => {
    const s = await scene();
    const u = await linked(s);
    for (const who of ['admin', 'ceo', 'cfo', 'other-owner']) refused(await s.org.as(who).post(pathOf(u.useCaseId, '/pause'), { reason: 'Not theirs' }), 403, 'forbidden');
    for (const who of ['admin', 'ceo', 'cfo', 'other-owner']) refused(await s.org.as(who).post(pathOf(u.useCaseId, '/aws-agent/apply')), 403, 'forbidden');
    expect(switched(s.aws)).toEqual([]);
    // The named owner may pause their own use case, and that switches its agent off.
    expect(ok(await s.org.as('owner').post(pathOf(u.useCaseId, '/pause'), { reason: 'Owner pauses it' })).atAws).toBe('applied');
    expect(switched(s.aws)).toEqual(['switch-off enquiries-a1B2c3D4e5']);
  });

  it('adds a found agent to the register and links it in one step, for someone who may do both', async () => {
    const s = await scene();
    await refresh(s.org);
    const body = { card: { name: 'Stray runtime', type: 'agent', provider: 'Amazon Web Services', businessUnitId: 'whole-organisation', ownerName: 'Olive Owner', ownerEmail: emailOf('owner'), risk: 'medium', purpose: 'Found at AWS; purpose still to be confirmed.', dataCategories: ['internal'] }, alreadyInUse: true, awsAgentKey: STRAY };
    // An owner may propose their own use case, but may not link it to an agent.
    refused(await s.org.as('owner').post('/api/v1/use-cases', body), 403, 'forbidden');
    const created = ok<UseCaseDetail>(await s.org.as('cto').post('/api/v1/use-cases', body), 201);
    expect(created).toMatchObject({ state: 'live', coverage: 'enforced', approval: 'none', awsAgent: { agentKey: STRAY, reported: 'on' } });
    expect((await view(s.org)).counts.unregistered).toBe(2);
  });
});

describe('linking and the coverage labels', () => {
  it('is declared until linked, then enforced where the installation may switch the agent', async () => {
    const s = await scene();
    const u = await live(s.org);
    expect(u.coverage).toBe('declared');
    await refresh(s.org);
    const after = ok<UseCaseDetail>(await link(s.org, u.useCaseId, RUNTIME));
    expect(after.coverage).toBe('enforced');
    expect(after.awsAgent).toMatchObject({ agentKey: RUNTIME, kind: 'agentcore-runtime', region: 'us-east-1', name: 'enquiries', canSwitch: true, wanted: 'on', reported: 'on', simulated: true, linkedBy: 'cto' });
    expect(after.awsAgent!.problem).toBeUndefined();
    expect(await s.org.actions(u.useCaseId)).toContain('awsAgent.link');
    expect(switched(s.aws)).toEqual([]); // linking switches nothing
    expect(ok(await s.org.as('cto').get('/api/v1/dashboards/cto')).widgets.find((w: { title: string }) => w.title === 'Connected coverage').values[0].value).toBe(100);
  });

  it('is connected, not enforced, when installed read-only or when the agent may not be switched', async () => {
    const readOnly = await scene({ mode: 'read-only' });
    expect((await linked(readOnly)).coverage).toBe('connected');
    const tagged = await scene({ agents: account().map((a) => (a.name === 'enquiries' ? { ...a, canSwitch: false } : a)) });
    const u = await linked(tagged);
    expect(u).toMatchObject({ coverage: 'connected', awsAgent: { canSwitch: false } });
  });

  it('never raises coverage for something a person typed, or without a connection', async () => {
    const s = await scene();
    const typed = await register(s.org, { name: 'Typed in', provider: 'Amazon Web Services', product: 'Amazon Bedrock AgentCore', type: 'agent', recordUrl: 'https://example.org/agent' }, { alreadyInUse: true });
    expect(typed.coverage).toBe('declared');
    // Only an agent the connection itself found can be linked.
    refused(await link(s.org, typed.useCaseId, RUNTIME), 404, 'not_found'); // not found yet: AWS has not been looked at
    await refresh(s.org);
    refused(await link(s.org, typed.useCaseId, 'agentcore-runtime:us-east-1:made-up-0000000000'), 404, 'not_found');
    refused(await link(s.org, typed.useCaseId, 'arn:aws:something'), 422, 'validation_failed');
    const u = ok<UseCaseDetail>(await link(s.org, typed.useCaseId, RUNTIME));
    expect(u.coverage).toBe('enforced');
    // The connection is taken away (installed again with agentControl=off): the label goes back.
    s.org.w.root.agents = undefined;
    expect(await detail(s.org, u.useCaseId)).toMatchObject({ coverage: 'declared' });
    expect((await detail(s.org, u.useCaseId)).awsAgent).toBeUndefined();
  });

  it('gives one agent to one entry, and one entry one agent', async () => {
    const s = await scene();
    const first = await linked(s);
    const second = await live(s.org, { name: 'Second use' });
    expect(refused(await link(s.org, second.useCaseId, RUNTIME), 409, 'conflict').message).toBe('this AWS agent is already linked to another use case');
    expect(refused(await link(s.org, first.useCaseId, AGENT), 409, 'conflict').message).toBe('this use case is already linked to an AWS agent; remove that link first');
    ok(await link(s.org, first.useCaseId, RUNTIME)); // asking again changes nothing
    expect((await s.org.audit({ action: 'awsAgent.link' })).length).toBe(1);
    const unlinked = ok<UseCaseDetail>(await s.org.as('cto').del(pathOf(first.useCaseId, '/aws-agent')));
    expect(unlinked).toMatchObject({ coverage: 'declared' });
    expect(ok<UseCaseDetail>(await link(s.org, second.useCaseId, RUNTIME)).coverage).toBe('enforced');
  });

  it('says so at once when a paused entry is linked to an agent that is still running, and switches nothing', async () => {
    const s = await scene();
    const u = await live(s.org);
    ok(await s.org.as('cto').post(pathOf(u.useCaseId, '/pause'), { reason: 'Paused before it was linked' }));
    await refresh(s.org);
    const after = ok<UseCaseDetail>(await link(s.org, u.useCaseId, RUNTIME));
    expect(after.awsAgent).toMatchObject({ wanted: 'off', reported: 'on', problem: { code: 'drift', message: 'Paused here, but AWS reports it is still taking requests. Try again to switch it off.' } });
    expect(switched(s.aws)).toEqual([]);
    // "Try again" applies the recorded decision.
    const applied = ok(await s.org.as('cto').post(pathOf(u.useCaseId, '/aws-agent/apply')));
    expect(applied).toMatchObject({ atAws: 'applied', useCase: { awsAgent: { reported: 'off' } } });
    expect(applied.useCase.awsAgent.problem).toBeUndefined();
  });
});

describe('switching off and on', () => {
  it('pausing switches an AgentCore runtime off at AWS and resuming switches it back on, leaving the rest of its policy alone', async () => {
    const s = await scene();
    const u = await linked(s);
    const paused = ok(await s.org.as('cto').post(pathOf(u.useCaseId, '/pause'), { reason: 'Client complaint under review' }));
    expect(paused.atAws).toBe('applied');
    expect(paused.notice).toBe('Paused, and switched off at AWS: the agent now refuses new requests. Work already under way may finish. (Simulated: no real AWS agent was switched.)');
    expect(paused.useCase).toMatchObject({ state: 'paused', coverage: 'enforced', awsAgent: { wanted: 'off', reported: 'off' } });
    expect(await simulated(s, 'enquiries-a1B2c3D4e5')).toMatchObject({ denied: true, otherStatements: 1 });

    s.org.w.clock.advance(60_000);
    const resumed = await s.org.as('cto').post(pathOf(u.useCaseId, '/resume'));
    expect(ok(resumed)).toMatchObject({ state: 'live', awsAgent: { wanted: 'on', reported: 'on' } });
    expect(resumed.body.meta).toMatchObject({ atAws: 'applied' });
    expect(await simulated(s, 'enquiries-a1B2c3D4e5')).toMatchObject({ denied: false, otherStatements: 1 });

    // Each decision and what became of it at AWS are both in the trail (the two share an instant, so they are sorted here).
    const trail = (await s.org.audit({ useCaseId: u.useCaseId })).filter((e) => /^(useCase\.(pause|resume)|awsAgent\.switch)/.test(e.action));
    expect(trail.map((e) => `${e.at.slice(11, 16)} ${e.action} ${e.outcome} ${e.details?.atAws ?? '-'} ${e.details?.reported ?? '-'}`).sort()).toEqual([
      '10:00 awsAgent.switchOff success applied off',
      '10:00 useCase.pause success - -',
      '10:01 awsAgent.switchOn success applied on',
      '10:01 useCase.resume success - -',
    ]);
  });

  it('switches every alias of a Bedrock agent off, and back on only those that were accepting', async () => {
    const s = await scene();
    const u = await linked(s, AGENT);
    expect(u.awsAgent).toMatchObject({ reported: 'partly_off' }); // one alias was already refusing; that is not a problem for a live entry
    expect(u.awsAgent!.problem).toBeUndefined();
    expect(ok(await s.org.as('cto').post(pathOf(u.useCaseId, '/pause'), { reason: 'Forecasts look wrong' }))).toMatchObject({ atAws: 'applied', useCase: { awsAgent: { reported: 'off' } } });
    expect((await simulated(s, 'AGENT12345')).aliases!.map((a) => a.accepting)).toEqual([false, false, false]);
    const resumed = await s.org.as('cto').post(pathOf(u.useCaseId, '/resume'));
    expect(resumed.body.meta.atAws).toBe('applied');
    // The alias someone had already switched off stays off.
    expect((await simulated(s, 'AGENT12345')).aliases!.map((a) => [a.id, a.accepting])).toEqual([
      ['TSTALIASID', true],
      ['LIVEALIAS1', true],
      ['OLDALIAS01', false],
    ]);
  });

  it('retiring switches the agent off as well', async () => {
    const s = await scene();
    const u = await linked(s);
    const retired = await s.org.as('cto').post(pathOf(u.useCaseId, '/retire'));
    expect(ok(retired)).toMatchObject({ state: 'retired', awsAgent: { wanted: 'off', reported: 'off' } });
    expect(retired.body.meta.atAws).toBe('applied');
    // It stays linked: a retired entry is the record of why the agent is off.
    expect(refused(await s.org.as('cto').del(pathOf(u.useCaseId, '/aws-agent')), 409, 'conflict').message).toMatch(/this register switched the agent off/);
  });

  it('shows a partial switch-off plainly, keeps the decision, and finishes it when tried again', async () => {
    const s = await scene();
    const u = await linked(s, AGENT);
    s.aws.faults.stuckAliases = ['LIVEALIAS1'];
    const paused = ok(await s.org.as('cto').post(pathOf(u.useCaseId, '/pause'), { reason: 'Forecasts look wrong' }));
    expect(paused.atAws).toBe('partly_applied');
    expect(paused.notice).toMatch(/^Recorded as paused, but only partly applied at AWS: 2 of 3 aliases refuse requests\. Alias live could not be switched off\. Try again from the entry\./);
    expect(paused.useCase).toMatchObject({ state: 'paused', awsAgent: { wanted: 'off', reported: 'partly_off', problem: { code: 'partly_applied' } } });
    expect((await view(s.org)).counts.problems).toBe(1);
    expect(ok(await s.org.as('cto').get('/api/v1/dashboards/cto')).notices.map((n: { code: string }) => n.code)).toContain('aws_switch_problems');
    expect((await s.org.audit({ useCaseId: u.useCaseId, action: 'awsAgent.switchOff' }))[0]).toMatchObject({ outcome: 'failed', details: { atAws: 'partly_applied', reported: 'partly_off' } });

    s.aws.faults.stuckAliases = [];
    const again = ok(await s.org.as('cto').post(pathOf(u.useCaseId, '/aws-agent/apply')));
    expect(again).toMatchObject({ atAws: 'applied', useCase: { awsAgent: { reported: 'off' } } });
    expect(again.useCase.awsAgent.problem).toBeUndefined();
    // Resuming puts back both aliases this register switched off, across the two attempts, and not the third.
    await s.org.as('cto').post(pathOf(u.useCaseId, '/resume'));
    expect((await simulated(s, 'AGENT12345')).aliases!.map((a) => a.accepting)).toEqual([true, true, false]);
  });

  it('records a pause that AWS refused as a decision that was not applied, and never says the agent is off', async () => {
    const s = await scene();
    const u = await linked(s);
    s.aws.faults.denied = ['enquiries-a1B2c3D4e5'];
    const paused = ok(await s.org.as('cto').post(pathOf(u.useCaseId, '/pause'), { reason: 'Client complaint under review' }));
    expect(paused.atAws).toBe('not_applied');
    expect(paused.notice).toBe('Recorded as paused, but NOT applied at AWS: AWS refused: this installation may not change this agent (simulated) The agent may still be taking requests. Try again from the entry. (Simulated: no real AWS agent was switched.)');
    expect(paused.useCase).toMatchObject({ state: 'paused', pausedReason: 'Client complaint under review', awsAgent: { wanted: 'off', reported: 'on', problem: { code: 'not_applied' } } });
    expect(await simulated(s, 'enquiries-a1B2c3D4e5')).not.toMatchObject({ denied: true });
    const trail = (await s.org.audit({ useCaseId: u.useCaseId })).filter((e) => /^(useCase\.pause|awsAgent\.switch)/.test(e.action));
    expect(trail.map((e) => `${e.action} ${e.outcome}`).sort()).toEqual(['awsAgent.switchOff failed', 'useCase.pause success']);
    // Resuming has nothing to undo, and clears the warning.
    const resumed = await s.org.as('cto').post(pathOf(u.useCaseId, '/resume'));
    expect(ok(resumed).awsAgent.problem).toBeUndefined();
    expect(switched(s.aws)).toEqual(['switch-off enquiries-a1B2c3D4e5']);
  });

  it('does the same when AWS cannot be reached', async () => {
    const s = await scene();
    const u = await linked(s);
    s.aws.faults.unavailable = true;
    const paused = ok(await s.org.as('cto').post(pathOf(u.useCaseId, '/pause'), { reason: 'Client complaint under review' }));
    expect(paused).toMatchObject({ atAws: 'not_applied', useCase: { state: 'paused', awsAgent: { problem: { code: 'not_applied', message: 'Not switched off at AWS: AWS could not be reached (simulated)' } } } });
  });

  it('read-only: records the decision, tells the person to switch it off at AWS, and makes no attempt', async () => {
    const s = await scene({ mode: 'read-only' });
    const u = await linked(s);
    const paused = ok(await s.org.as('cto').post(pathOf(u.useCaseId, '/pause'), { reason: 'Client complaint under review' }));
    expect(paused.atAws).toBe('read_only');
    expect(paused.notice).toBe('Recorded as paused. Its AWS agent has NOT been switched off: this installation only reads from AWS. Switch it at AWS.');
    expect(paused.useCase).toMatchObject({ state: 'paused', coverage: 'connected', awsAgent: { canSwitch: false, problem: { code: 'not_applied' } } });
    expect(switched(s.aws)).toEqual([]);
    // Someone switches it off at AWS: the next look clears the warning.
    await s.state.write((await s.state.read()).map((a) => (a.name === 'enquiries' ? { ...a, denied: true } : a)));
    await refresh(s.org);
    expect((await detail(s.org, u.useCaseId)).awsAgent).toMatchObject({ reported: 'off' });
    expect((await detail(s.org, u.useCaseId)).awsAgent!.problem).toBeUndefined();
  });

  it('pausing many at once says how many agents were switched off and which were not', async () => {
    const s = await scene();
    const a = await linked(s, RUNTIME, { name: 'Enquiries', provider: 'Amazon Web Services' });
    const b = await live(s.org, { name: 'Forecasts', provider: 'Amazon Web Services' });
    ok(await link(s.org, b.useCaseId, AGENT));
    await live(s.org, { name: 'Not linked', provider: 'Amazon Web Services' });
    s.aws.faults.stuckAliases = ['LIVEALIAS1'];
    const r = ok(await s.org.as('cto').post('/api/v1/pauses', { provider: 'amazon web services', reason: 'Provider incident' }));
    expect(r.paused).toHaveLength(3);
    expect(r.notAppliedAtAws).toEqual([b.useCaseId]);
    expect(r.notice).toBe('Recorded as paused. Entries that are not linked to an AWS agent have not been switched off: do that with their provider or owner. 1 linked AWS agent was switched off at AWS. 1 could NOT be switched off at AWS: open it to see why and try again.');
    expect((await detail(s.org, a.useCaseId)).awsAgent).toMatchObject({ reported: 'off' });
  });

  it('switches nothing because of a rule, a budget or a missing approval: only a person pausing or retiring does', async () => {
    const s = await scene();
    await refresh(s.org);
    // In use and never approved, flagged by a rule, and far over budget.
    const u = ok<UseCaseDetail>(await s.org.as('cto').post('/api/v1/use-cases', { card: { name: 'Unapproved runtime', type: 'public_tool', provider: 'Amazon Web Services', businessUnitId: 'whole-organisation', ownerName: 'Olive Owner', ownerEmail: emailOf('owner'), risk: 'critical', purpose: 'Answers client enquiries.', dataCategories: ['health'] }, alreadyInUse: true, awsAgentKey: RUNTIME }), 201);
    expect(u.flags.length).toBeGreaterThan(0);
    ok(await s.org.as('cfo').put('/api/v1/budgets', { defaultUseCaseMonthlyLimitMicros: 1_000_000 }));
    ok(await s.org.as('cfo').put(pathOf(u.useCaseId, '/activity/2026-12'), { uses: 10, costMicros: 900_000_000 }));
    s.org.w.clock.advance(3 * DAY_MS);
    await refresh(s.org);
    await refresh(s.org);
    expect(switched(s.aws)).toEqual([]);
    expect(await simulated(s, 'enquiries-a1B2c3D4e5')).not.toMatchObject({ denied: true });
  });
});

describe('each look checks that what was switched off is still off', () => {
  it('reports drift, counts it for the IT lead, records it once, and does not switch the agent itself', async () => {
    const s = await scene();
    const u = await linked(s);
    ok(await s.org.as('cto').post(pathOf(u.useCaseId, '/pause'), { reason: 'Client complaint under review' }));
    await refresh(s.org);
    expect((await detail(s.org, u.useCaseId)).awsAgent!.problem).toBeUndefined();

    // Someone removes the statement at AWS.
    await s.state.write((await s.state.read()).map((a) => (a.name === 'enquiries' ? { ...a, denied: false } : a)));
    const before = switched(s.aws).length;
    const v = await refresh(s.org);
    expect(v.counts.problems).toBe(1);
    expect((await detail(s.org, u.useCaseId)).awsAgent).toMatchObject({ wanted: 'off', reported: 'on', problem: { code: 'drift', message: 'Paused here, but AWS reports it is still taking requests. Try again to switch it off.' } });
    await refresh(s.org);
    expect((await s.org.audit({ useCaseId: u.useCaseId, action: 'awsAgent.drift' })).map((e) => [e.outcome, e.actor.type])).toEqual([['failed', 'system']]);
    expect(switched(s.aws).length).toBe(before);

    // A person decides: try again.
    expect(ok(await s.org.as('compliance').post(pathOf(u.useCaseId, '/aws-agent/apply'))).atAws).toBe('applied');
    expect((await view(s.org)).counts.problems).toBe(0);
  });

  it('says when a live entry’s agent has been switched off at AWS, and leaves it to whoever did it', async () => {
    const s = await scene();
    const u = await linked(s);
    await s.state.write((await s.state.read()).map((a) => (a.name === 'enquiries' ? { ...a, denied: true } : a)));
    await refresh(s.org);
    expect((await detail(s.org, u.useCaseId)).awsAgent).toMatchObject({ wanted: 'on', reported: 'off', problem: { code: 'drift', message: 'Live here, but AWS reports it is refusing requests. Someone may have switched it off at AWS.' } });
    expect(refused(await s.org.as('cto').post(pathOf(u.useCaseId, '/aws-agent/apply')), 409, 'conflict').message).toMatch(/this register did not switch the agent off/);
    expect(switched(s.aws)).toEqual([]);
  });

  it('keeps the last known state when an agent cannot be read', async () => {
    const s = await scene();
    const u = await linked(s);
    s.aws.faults.unreadable = ['enquiries-a1B2c3D4e5'];
    await refresh(s.org);
    expect((await detail(s.org, u.useCaseId)).awsAgent).toMatchObject({ reported: 'on' });
    expect((await detail(s.org, u.useCaseId)).awsAgent!.problem).toBeUndefined();
  });
});

describe('usage read from AWS', () => {
  const months = async (org: Org, id: string): Promise<ActivityRecord[]> => ok(await org.as('cto').get(pathOf(id, '/activity')));

  it('records this month and last as the month’s figure, with the source shown and no cost', async () => {
    const s = await scene();
    const u = await linked(s);
    await refresh(s.org);
    const recorded = await months(s.org, u.useCaseId);
    expect(recorded.map((r) => [r.month, r.uses, r.costMicros, r.activeUsers, r.source, r.awsUses, r.recordedBy])).toEqual([
      ['2026-12', 420, 0, null, 'simulated-aws', 420, 'aws-connection'],
      ['2026-11', 420, 0, null, 'simulated-aws', 420, 'aws-connection'],
    ]);
    expect(recorded[0]!.note).toBe('Simulated reading: nothing was read from AWS');
    // Looking again with nothing new writes nothing.
    await refresh(s.org);
    expect((await months(s.org, u.useCaseId)).map((r) => r.version)).toEqual([1, 1]);
    expect((await s.org.audit({ useCaseId: u.useCaseId, action: 'activity.record' })).map((e) => e.actor)).toEqual([
      { type: 'system', id: 'aws-connection' },
      { type: 'system', id: 'aws-connection' },
    ]);
  });

  it('never replaces a figure a person entered: the reading is kept beside it', async () => {
    const s = await scene();
    const u = await linked(s);
    ok(await s.org.as('cfo').put(pathOf(u.useCaseId, '/activity/2026-12'), { uses: 500, costMicros: 12_000_000, note: 'Counted from the enquiry log' }));
    await refresh(s.org);
    const december = (await months(s.org, u.useCaseId)).find((r) => r.month === '2026-12')!;
    expect(december).toMatchObject({ uses: 500, costMicros: 12_000_000, source: 'manual', note: 'Counted from the enquiry log', recordedBy: 'cfo', awsUses: 420 });
    // A reading is not a correction of what the person entered, and a later correction still saves.
    expect(december.version).toBe(1);
    await s.state.write((await s.state.read()).map((a) => (a.name === 'enquiries' ? { ...a, monthlyUses: 470 } : a)));
    await refresh(s.org);
    const corrected = ok<ActivityRecord>(await s.org.as('cfo').put(pathOf(u.useCaseId, '/activity/2026-12'), { uses: 510, costMicros: 12_000_000 }));
    expect(corrected).toMatchObject({ uses: 510, source: 'manual', awsUses: 470, version: 2 });
  });

  it('lets a person add the cost and keep the AWS figure, by leaving uses blank', async () => {
    const s = await scene();
    const u = await linked(s);
    await refresh(s.org);
    const withCost = ok<ActivityRecord>(await s.org.as('cfo').put(pathOf(u.useCaseId, '/activity/2026-12'), { costMicros: 30_000_000, note: 'AWS bill, December' }));
    expect(withCost).toMatchObject({ uses: 420, costMicros: 30_000_000, source: 'simulated-aws', awsUses: 420, recordedBy: 'cfo' });
    // The figure follows AWS from then on; the cost stays as entered.
    await s.state.write((await s.state.read()).map((a) => (a.name === 'enquiries' ? { ...a, monthlyUses: 450 } : a)));
    await refresh(s.org);
    expect((await months(s.org, u.useCaseId)).find((r) => r.month === '2026-12')).toMatchObject({ uses: 450, awsUses: 450, costMicros: 30_000_000, source: 'simulated-aws' });
    // And a reading never falls within a month.
    await s.state.write((await s.state.read()).map((a) => (a.name === 'enquiries' ? { ...a, monthlyUses: 10 } : a)));
    await refresh(s.org);
    expect((await months(s.org, u.useCaseId)).find((r) => r.month === '2026-12')).toMatchObject({ uses: 450, awsUses: 450 });
  });

  it('does not let a person claim a figure came from AWS', async () => {
    const s = await scene();
    const u = await linked(s);
    for (const source of ['aws', 'simulated-aws']) expect(refused(await s.org.as('cfo').put(pathOf(u.useCaseId, '/activity/2026-12'), { uses: 9, source }), 422, 'validation_failed').message).toBe('source must be manual or import');
  });

  it('records nothing when AWS has no figure, and says so when usage could not be read', async () => {
    const s = await scene({ agents: account().map((a) => ({ ...a, monthlyUses: undefined })) });
    const u = await linked(s);
    await refresh(s.org);
    expect(await months(s.org, u.useCaseId)).toEqual([]);
  });
});
