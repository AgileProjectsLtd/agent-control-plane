// SPDX-License-Identifier: Apache-2.0
// The AWS connector against mocked AWS clients. Nothing here reaches AWS: every command is answered by a small
// in-memory account. What these tests cannot show is that AWS behaves as its documentation says; see
// docs/overview.md#status.
import { beforeEach, describe, expect, it } from 'vitest';
import { AGENT_SWITCH_OFF_SID, LAMBDA_ENV } from '@acp/contracts';
import { AgentConnectorError, type AgentRef } from '@acp/core';
import { AGENTCORE_INVOKE_ACTIONS, AwsAgentConnector, RemoteAgentConnector, agentControlFromEnv, createAgentsFunctionHandler, createAwsContext, describeAwsError, parseSwitchTag, runAgentsRequest, switchOffStatement, type AwsAgentClients, type AwsClientLike, type Env } from '../src/index';

const ACCOUNT = '123456789012';
const REGION = 'eu-west-1';
const awsError = (name: string, message = name) => Object.assign(new Error(message), { name });

interface FakeAlias {
  name: string;
  state?: 'ACCEPT_INVOCATIONS' | 'REJECT_INVOCATIONS';
  description?: string;
  routing?: Array<{ agentVersion?: string; provisionedThroughput?: string }>;
  tags?: Record<string, string>;
}
interface FakeAgent {
  name: string;
  status?: string;
  aliases: Record<string, FakeAlias>;
}
interface FakeRuntime {
  name: string;
  status?: string;
  policy?: string;
  tags?: Record<string, string>;
  arn?: string;
}
interface FakeMetric {
  Namespace: string;
  MetricName: string;
  Dimensions: Array<{ Name: string; Value: string }>;
  values: number[];
}

/** One region of a pretend AWS account, with a record of every command sent to it. */
class FakeRegion {
  agents: Record<string, FakeAgent> = {};
  runtimes: Record<string, FakeRuntime> = {};
  metrics: FakeMetric[] = [];
  pageSize = 100;
  /** Command name → error to throw (once per call while set), optionally only for a matching input. */
  fail: Array<{ command: string; error: Error; when?: (input: Record<string, any>) => boolean }> = [];
  sent: Array<{ command: string; input: Record<string, any> }> = [];
  constructor(readonly region: string) {}

  private page<T>(items: T[], token: string | undefined): { items: T[]; next?: string } {
    const from = token ? Number(token) : 0;
    const to = from + this.pageSize;
    return { items: items.slice(from, to), next: to < items.length ? String(to) : undefined };
  }
  runtimeArn(id: string) {
    return `arn:aws:bedrock-agentcore:${this.region}:${ACCOUNT}:runtime/${id}`;
  }
  private runtimeByArn(arn: string): FakeRuntime {
    const id = arn.split(':runtime/')[1] ?? '';
    const r = this.runtimes[id];
    if (!r || arn !== this.runtimeArn(id)) throw awsError('ResourceNotFoundException', 'no such runtime');
    return r;
  }

  readonly client: AwsClientLike = {
    send: async (command: object) => {
      const name = command.constructor.name;
      const input = (command as { input: Record<string, any> }).input;
      this.sent.push({ command: name, input: structuredClone(input) });
      const failure = this.fail.find((f) => f.command === name && (!f.when || f.when(input)));
      if (failure) throw failure.error;
      switch (name) {
        case 'ListAgentsCommand': {
          const p = this.page(Object.entries(this.agents), input.nextToken);
          return { agentSummaries: p.items.map(([agentId, a]) => ({ agentId, agentName: a.name, agentStatus: a.status ?? 'PREPARED' })), nextToken: p.next };
        }
        case 'ListAgentAliasesCommand': {
          const agent = this.agents[input.agentId];
          if (!agent) throw awsError('ResourceNotFoundException');
          const p = this.page(Object.entries(agent.aliases), input.nextToken);
          return { agentAliasSummaries: p.items.map(([agentAliasId, a]) => ({ agentAliasId, agentAliasName: a.name, ...(a.state ? { aliasInvocationState: a.state } : {}) })), nextToken: p.next };
        }
        case 'GetAgentAliasCommand': {
          const a = this.agents[input.agentId]?.aliases[input.agentAliasId];
          if (!a) throw awsError('ResourceNotFoundException');
          return { agentAlias: { agentAliasId: input.agentAliasId, agentAliasName: a.name, description: a.description, routingConfiguration: a.routing, aliasInvocationState: a.state } };
        }
        case 'UpdateAgentAliasCommand': {
          const a = this.agents[input.agentId]?.aliases[input.agentAliasId];
          if (!a) throw awsError('ResourceNotFoundException');
          // Like AWS, the update replaces what it is given: a field left out is lost.
          a.name = input.agentAliasName;
          a.description = input.description;
          a.routing = input.routingConfiguration;
          a.state = input.aliasInvocationState;
          return {};
        }
        case 'ListAgentRuntimesCommand': {
          const p = this.page(Object.entries(this.runtimes), input.nextToken);
          return { agentRuntimes: p.items.map(([agentRuntimeId, r]) => ({ agentRuntimeId, agentRuntimeName: r.name, agentRuntimeArn: r.arn ?? this.runtimeArn(agentRuntimeId), status: r.status ?? 'READY' })), nextToken: p.next };
        }
        case 'GetAgentRuntimeCommand': {
          if (!this.runtimes[input.agentRuntimeId]) throw awsError('ResourceNotFoundException', 'no such runtime');
          return { agentRuntimeId: input.agentRuntimeId };
        }
        case 'GetResourcePolicyCommand': {
          const r = this.runtimeByArn(input.resourceArn);
          if (r.policy === undefined) throw awsError('ResourceNotFoundException', 'no policy');
          return { policy: r.policy };
        }
        case 'PutResourcePolicyCommand': {
          this.runtimeByArn(input.resourceArn).policy = input.policy;
          return {};
        }
        case 'DeleteResourcePolicyCommand': {
          delete this.runtimeByArn(input.resourceArn).policy;
          return {};
        }
        case 'ListTagsForResourceCommand': {
          const arn = String(input.resourceArn);
          if (arn.includes(':runtime/')) return { tags: this.runtimeByArn(arn).tags ?? {} };
          const [agentId, aliasId] = (arn.split(':agent-alias/')[1] ?? '').split('/');
          return { tags: this.agents[agentId!]?.aliases[aliasId!]?.tags ?? {} };
        }
        case 'ListMetricsCommand': {
          const p = this.page(this.metrics.filter((m) => m.Namespace === input.Namespace && m.MetricName === input.MetricName), input.NextToken);
          return { Metrics: p.items.map(({ Namespace, MetricName, Dimensions }) => ({ Namespace, MetricName, Dimensions })), NextToken: p.next };
        }
        case 'GetMetricDataCommand': {
          return {
            MetricDataResults: (input.MetricDataQueries as Array<Record<string, any>>).map((q) => {
              const wanted = JSON.stringify(q.MetricStat.Metric.Dimensions);
              const m = this.metrics.find((x) => x.Namespace === q.MetricStat.Metric.Namespace && x.MetricName === q.MetricStat.Metric.MetricName && JSON.stringify(x.Dimensions) === wanted);
              return { Id: q.Id, Values: m?.values ?? [] };
            }),
          };
        }
        default:
          throw new Error(`the fake account does not answer ${name}`);
      }
    },
  };
  commands(...names: string[]) {
    return this.sent.filter((s) => names.length === 0 || names.includes(s.command));
  }
  policyOf(id: string): { Statement: Array<Record<string, unknown>> } & Record<string, unknown> {
    return JSON.parse(this.runtimes[id]!.policy!);
  }
}

class FakeAccount implements AwsAgentClients {
  private readonly byRegion = new Map<string, FakeRegion>();
  in(region: string): FakeRegion {
    let r = this.byRegion.get(region);
    if (!r) this.byRegion.set(region, (r = new FakeRegion(region)));
    return r;
  }
  bedrockAgent = (region: string) => this.in(region).client;
  agentCore = (region: string) => this.in(region).client;
  cloudWatch = (region: string) => this.in(region).client;
  /** The price list is its own "region": these tests never price anything (see aws-cost.test.ts). */
  pricing = () => this.in('price-list').client;
}

const agentRef = (resourceId: string, region = REGION): AgentRef => ({ kind: 'bedrock-agent', region, resourceId, arn: `arn:aws:bedrock:${region}:${ACCOUNT}:agent/${resourceId}` });
const runtimeRef = (resourceId: string, region = REGION): AgentRef => ({ kind: 'agentcore-runtime', region, resourceId, arn: `arn:aws:bedrock-agentcore:${region}:${ACCOUNT}:runtime/${resourceId}` });
const WRITES = ['UpdateAgentAliasCommand', 'PutResourcePolicyCommand', 'DeleteResourcePolicyCommand'];

let account: FakeAccount;
let here: FakeRegion;
const connector = (over: Partial<ConstructorParameters<typeof AwsAgentConnector>[0]> = {}) => new AwsAgentConnector({ mode: 'full', regions: [REGION], accountId: ACCOUNT, clients: account, now: () => new Date('2026-12-05T12:00:00Z'), ...over });

beforeEach(() => {
  account = new FakeAccount();
  here = account.in(REGION);
  here.agents = {
    AGENT00001: { name: 'claims-triage', aliases: { TSTALIASID: { name: 'AgentTestAlias', state: 'ACCEPT_INVOCATIONS' }, LIVE000001: { name: 'live', state: 'ACCEPT_INVOCATIONS', description: 'Production', routing: [{ agentVersion: '4' }] } } },
  };
  here.runtimes = { 'enquiries-Ab12Cd34Ef': { name: 'enquiries' } };
});

describe('finding agents', () => {
  it('lists Bedrock agents and AgentCore runtimes with the ARN this account and region give them', async () => {
    const { agents, errors } = await connector().list();
    expect(errors).toEqual([]);
    expect(agents).toEqual([
      { kind: 'bedrock-agent', region: REGION, resourceId: 'AGENT00001', arn: `arn:aws:bedrock:${REGION}:${ACCOUNT}:agent/AGENT00001`, name: 'claims-triage', status: 'PREPARED', canSwitch: true },
      { kind: 'agentcore-runtime', region: REGION, resourceId: 'enquiries-Ab12Cd34Ef', arn: `arn:aws:bedrock-agentcore:${REGION}:${ACCOUNT}:runtime/enquiries-Ab12Cd34Ef`, name: 'enquiries', status: 'READY', canSwitch: true },
    ]);
    // Finding sends nothing that changes anything.
    expect(here.commands(...WRITES)).toEqual([]);
    expect(here.commands().map((c) => c.command).sort()).toEqual(['ListAgentRuntimesCommand', 'ListAgentsCommand']);
  });

  it('reads every page', async () => {
    here.pageSize = 2;
    for (let i = 0; i < 5; i++) here.agents[`AGENTPAGE${i}`] = { name: `agent-${i}`, aliases: {} };
    for (let i = 0; i < 4; i++) here.runtimes[`runtime-${i}`] = { name: `runtime-${i}` };
    const { agents } = await connector().list();
    expect(agents.filter((a) => a.kind === 'bedrock-agent')).toHaveLength(6);
    expect(agents.filter((a) => a.kind === 'agentcore-runtime')).toHaveLength(5);
    expect(here.commands('ListAgentsCommand').map((c) => c.input.nextToken)).toEqual([undefined, '2', '4']);
    expect(here.commands('ListAgentRuntimesCommand').map((c) => c.input.nextToken)).toEqual([undefined, '2', '4']);
  });

  it('stops with an error instead of returning a partial list when AWS never stops paging', async () => {
    const endless: AwsAgentClients = { ...account, bedrockAgent: () => ({ send: async () => ({ agentSummaries: [], nextToken: 'again' }) }), agentCore: account.agentCore, cloudWatch: account.cloudWatch, pricing: account.pricing };
    const { agents, errors } = await connector({ clients: endless }).list();
    expect(errors).toEqual([{ region: REGION, kind: 'bedrock-agent', message: expect.stringMatching(/more pages than this installation reads/) }]);
    expect(agents.map((a) => a.kind)).toEqual(['agentcore-runtime']);
  });

  it('looks in each region asked for, and one region or one kind failing does not hide the rest', async () => {
    const us = account.in('us-east-1');
    us.runtimes = { 'us-runtime': { name: 'us' } };
    us.fail.push({ command: 'ListAgentsCommand', error: awsError('AccessDeniedException', 'User is not authorized to perform bedrock:ListAgents') });
    const { agents, errors } = await connector({ regions: [REGION, 'us-east-1', REGION] }).list();
    expect(agents.map((a) => `${a.region}/${a.resourceId}`)).toEqual([`${REGION}/AGENT00001`, `${REGION}/enquiries-Ab12Cd34Ef`, 'us-east-1/us-runtime']);
    expect(errors).toEqual([{ region: 'us-east-1', kind: 'bedrock-agent', message: 'AWS refused (AccessDeniedException): User is not authorized to perform bedrock:ListAgents' }]);
    expect(account.in('ap-southeast-2').sent).toEqual([]);
  });

  it('leaves out a runtime whose ARN is not the one this account gives it', async () => {
    here.runtimes.elsewhere = { name: 'shared', arn: 'arn:aws:bedrock-agentcore:eu-west-1:999999999999:runtime/elsewhere' };
    expect((await connector().list()).agents.map((a) => a.resourceId)).toEqual(['AGENT00001', 'enquiries-Ab12Cd34Ef']);
  });

  it('read-only: finds the same agents and says none can be switched', async () => {
    const { agents } = await connector({ mode: 'read-only' }).list();
    expect(agents.map((a) => a.canSwitch)).toEqual([false, false]);
    expect(here.commands('ListTagsForResourceCommand')).toEqual([]);
  });

  it('with a tag: only an agent whose every alias carries it, or a runtime that carries it, can be switched', async () => {
    const tag = { key: 'acp-switch', value: 'allowed' };
    const c = connector({ switchTag: tag });
    expect((await c.list()).agents.map((a) => a.canSwitch)).toEqual([false, false]);
    here.runtimes['enquiries-Ab12Cd34Ef']!.tags = { 'acp-switch': 'allowed' };
    here.agents.AGENT00001!.aliases.LIVE000001!.tags = { 'acp-switch': 'allowed' };
    expect((await c.list()).agents.map((a) => a.canSwitch)).toEqual([false, true]);
    here.agents.AGENT00001!.aliases.TSTALIASID!.tags = { 'acp-switch': 'allowed' };
    expect((await c.list()).agents.map((a) => a.canSwitch)).toEqual([true, true]);
    here.runtimes['enquiries-Ab12Cd34Ef']!.tags = { 'acp-switch': 'no' };
    expect((await c.list()).agents.map((a) => a.canSwitch)).toEqual([true, false]);
    // Tags that cannot be read are not taken as a yes.
    here.fail.push({ command: 'ListTagsForResourceCommand', error: awsError('AccessDeniedException') });
    expect((await c.list()).agents.map((a) => a.canSwitch)).toEqual([false, false]);
    expect((await c.list()).errors).toEqual([]);
  });
});

describe('switching an AgentCore runtime off and on', () => {
  const ref = runtimeRef('enquiries-Ab12Cd34Ef');

  it('the statement denies every way of invoking the runtime, to everyone, on its exact ARN', () => {
    expect(switchOffStatement(ref.arn)).toEqual({ Sid: AGENT_SWITCH_OFF_SID, Effect: 'Deny', Principal: '*', Action: [...AGENTCORE_INVOKE_ACTIONS], Resource: ref.arn });
    expect(AGENTCORE_INVOKE_ACTIONS.every((a) => a.startsWith('bedrock-agentcore:InvokeAgentRuntime'))).toBe(true);
    expect(AGENTCORE_INVOKE_ACTIONS).toHaveLength(6);
  });

  it('a runtime with no policy: gets a policy holding the one statement, read back as off; switching on deletes it', async () => {
    const c = connector();
    expect(await c.readState(ref)).toMatchObject({ state: 'on' });
    const off = await c.switchOff(ref);
    expect(off).toMatchObject({ state: 'off', restore: { statement: true }, failures: [] });
    expect(here.policyOf(ref.resourceId)).toEqual({ Version: '2012-10-17', Statement: [switchOffStatement(ref.arn)] });
    // The answer came from AWS after the change, not from the request.
    const sequence = here.commands().map((x) => x.command);
    expect(sequence.lastIndexOf('GetResourcePolicyCommand')).toBeGreaterThan(sequence.lastIndexOf('PutResourcePolicyCommand'));
    expect(await c.readState(ref)).toMatchObject({ state: 'off' });

    const on = await c.switchOn(ref, off.restore);
    expect(on).toMatchObject({ state: 'on', failures: [] });
    expect(here.runtimes[ref.resourceId]!.policy).toBeUndefined();
    expect(here.commands('DeleteResourcePolicyCommand')).toHaveLength(1);
  });

  it('an existing policy is preserved: other statements and fields stay, and switching on removes only ours', async () => {
    const theirs = { Sid: 'PartnerMayInvoke', Effect: 'Allow', Principal: { AWS: 'arn:aws:iam::222222222222:role/partner' }, Action: 'bedrock-agentcore:InvokeAgentRuntime', Resource: ref.arn };
    here.runtimes[ref.resourceId]!.policy = JSON.stringify({ Version: '2012-10-17', Id: 'kept', Statement: [theirs] });
    const c = connector();
    expect(await c.switchOff(ref)).toMatchObject({ state: 'off' });
    expect(here.policyOf(ref.resourceId)).toEqual({ Version: '2012-10-17', Id: 'kept', Statement: [theirs, switchOffStatement(ref.arn)] });
    // Switching off twice does not add a second statement.
    await c.switchOff(ref);
    expect(here.policyOf(ref.resourceId).Statement).toHaveLength(2);

    expect(await c.switchOn(ref)).toMatchObject({ state: 'on' });
    expect(here.policyOf(ref.resourceId)).toEqual({ Version: '2012-10-17', Id: 'kept', Statement: [theirs] });
    expect(here.commands('DeleteResourcePolicyCommand')).toEqual([]);
  });

  it('reads a policy written with a single statement and no list around it', async () => {
    const theirs = { Sid: 'Only', Effect: 'Allow', Principal: '*', Action: 'bedrock-agentcore:GetAgentCard', Resource: ref.arn };
    here.runtimes[ref.resourceId]!.policy = JSON.stringify({ Version: '2012-10-17', Statement: theirs });
    await connector().switchOff(ref);
    expect(here.policyOf(ref.resourceId).Statement).toEqual([theirs, switchOffStatement(ref.arn)]);
  });

  it('a policy it cannot read is left exactly as it is', async () => {
    here.runtimes[ref.resourceId]!.policy = '{not json';
    await expect(connector().switchOff(ref)).rejects.toMatchObject({ code: 'invalid', message: expect.stringMatching(/nothing was changed/) });
    here.runtimes[ref.resourceId]!.policy = JSON.stringify({ Version: '2012-10-17' });
    await expect(connector().switchOff(ref)).rejects.toMatchObject({ code: 'invalid' });
    expect(here.commands(...WRITES)).toEqual([]);
  });

  it('switching on changes nothing when the statement is not there, and never removes a deny someone else wrote', async () => {
    const theirs = { Sid: 'OwnerDeny', Effect: 'Deny', Principal: '*', Action: 'bedrock-agentcore:InvokeAgentRuntime', Resource: ref.arn };
    here.runtimes[ref.resourceId]!.policy = JSON.stringify({ Version: '2012-10-17', Statement: [theirs] });
    expect(await connector().switchOn(ref)).toMatchObject({ state: 'on' });
    expect(here.commands(...WRITES)).toEqual([]);
    expect(here.policyOf(ref.resourceId).Statement).toEqual([theirs]);
  });

  it('a statement with our name that no longer denies is read as on (someone edited it): drift, not off', async () => {
    here.runtimes[ref.resourceId]!.policy = JSON.stringify({ Version: '2012-10-17', Statement: [{ ...switchOffStatement(ref.arn), Effect: 'Allow' }] });
    expect(await connector().readState(ref)).toMatchObject({ state: 'on' });
  });

  it('AWS refusing the change is reported as refused, with nothing claimed', async () => {
    here.fail.push({ command: 'PutResourcePolicyCommand', error: awsError('AccessDeniedException', 'not authorized to perform bedrock-agentcore:PutResourcePolicy') });
    await expect(connector().switchOff(ref)).rejects.toMatchObject({ code: 'access_denied', message: expect.stringMatching(/^AWS refused \(AccessDeniedException\)/) });
    expect(here.runtimes[ref.resourceId]!.policy).toBeUndefined();
  });

  it('a change that went through but cannot be read back is reported as unknown, never as off', async () => {
    const c = connector();
    let reads = 0;
    here.fail.push({ command: 'GetResourcePolicyCommand', error: awsError('ThrottlingException', 'Rate exceeded'), when: () => ++reads > 1 });
    const result = await c.switchOff(ref);
    expect(result).toMatchObject({ state: 'unknown', restore: { statement: true } });
    expect(result.detail).toMatch(/reading it back failed: ThrottlingException/);
  });

  it('a runtime that no longer exists is "not found", not "on"', async () => {
    delete here.runtimes[ref.resourceId];
    await expect(connector().readState(ref)).rejects.toMatchObject({ code: 'not_found' });
    await expect(connector().switchOff(ref)).rejects.toMatchObject({ code: 'not_found' });
  });
});

describe('switching a Bedrock agent off and on', () => {
  const ref = agentRef('AGENT00001');

  it('sets every accepting alias to refuse, remembers which, and sends back name, description and routing unchanged', async () => {
    const off = await connector().switchOff(ref);
    expect(off).toMatchObject({ state: 'off', detail: '2 of 2 aliases refuse requests.', restore: { aliasIds: ['TSTALIASID', 'LIVE000001'] }, failures: [] });
    const updates = here.commands('UpdateAgentAliasCommand').map((x) => x.input);
    expect(updates).toEqual([
      { agentId: 'AGENT00001', agentAliasId: 'TSTALIASID', agentAliasName: 'AgentTestAlias', aliasInvocationState: 'REJECT_INVOCATIONS' },
      { agentId: 'AGENT00001', agentAliasId: 'LIVE000001', agentAliasName: 'live', description: 'Production', routingConfiguration: [{ agentVersion: '4' }], aliasInvocationState: 'REJECT_INVOCATIONS' },
    ]);
    expect(here.agents.AGENT00001!.aliases.LIVE000001).toMatchObject({ name: 'live', description: 'Production', routing: [{ agentVersion: '4' }], state: 'REJECT_INVOCATIONS' });
  });

  it('restores only the aliases it switched off: one that was already refusing stays refusing', async () => {
    here.agents.AGENT00001!.aliases.OLD0000001 = { name: 'old', state: 'REJECT_INVOCATIONS' };
    const c = connector();
    const off = await c.switchOff(ref);
    expect(off.restore).toEqual({ aliasIds: ['TSTALIASID', 'LIVE000001'] });
    expect(off.state).toBe('off');
    const on = await c.switchOn(ref, off.restore);
    expect(on).toMatchObject({ state: 'partly_off', detail: '1 of 3 aliases refuses requests.', failures: [] });
    expect(Object.fromEntries(Object.entries(here.agents.AGENT00001!.aliases).map(([id, a]) => [id, a.state]))).toEqual({ TSTALIASID: 'ACCEPT_INVOCATIONS', LIVE000001: 'ACCEPT_INVOCATIONS', OLD0000001: 'REJECT_INVOCATIONS' });
  });

  it('switching on with nothing remembered changes nothing', async () => {
    here.agents.AGENT00001!.aliases.LIVE000001!.state = 'REJECT_INVOCATIONS';
    expect(await connector().switchOn(ref)).toMatchObject({ state: 'partly_off' });
    expect(await connector().switchOn(ref, { aliasIds: ['GONE000001'] })).toMatchObject({ state: 'partly_off' });
    expect(here.commands(...WRITES)).toEqual([]);
  });

  it('partial failure: the alias AWS would not change is named, the rest are switched, and the state read back says partly', async () => {
    here.fail.push({ command: 'UpdateAgentAliasCommand', error: awsError('ValidationException', 'TSTALIASID cannot be updated'), when: (i) => i.agentAliasId === 'TSTALIASID' });
    const off = await connector().switchOff(ref);
    expect(off.state).toBe('partly_off');
    expect(off.restore).toEqual({ aliasIds: ['LIVE000001'] });
    expect(off.failures).toEqual(['Alias AgentTestAlias could not be switched off: ValidationException: TSTALIASID cannot be updated.']);
    expect(off.detail).toBe('1 of 2 aliases refuses requests.');
  });

  it('permission denied on every alias: nothing is claimed and nothing is remembered', async () => {
    here.fail.push({ command: 'UpdateAgentAliasCommand', error: awsError('AccessDeniedException', 'no identity-based policy allows the bedrock:UpdateAgentAlias action') });
    const off = await connector().switchOff(ref);
    expect(off).toMatchObject({ state: 'on', restore: {} });
    expect(off.failures).toHaveLength(2);
    expect(off.failures[0]).toMatch(/AWS refused \(AccessDeniedException\)/);
  });

  it('an alias AWS reports no state for counts as accepting; an agent with no aliases cannot be said to be off', async () => {
    here.agents.AGENT00001!.aliases = { LIVE000001: { name: 'live' } };
    expect(await connector().readState(ref)).toMatchObject({ state: 'on' });
    here.agents.AGENT00001!.aliases = {};
    expect(await connector().readState(ref)).toMatchObject({ state: 'unknown', detail: expect.stringMatching(/no aliases/) });
    expect(await connector().switchOff(ref)).toMatchObject({ state: 'unknown', restore: {} });
  });

  it('reads aliases across pages before deciding', async () => {
    here.pageSize = 1;
    here.agents.AGENT00001!.aliases.LIVE000001!.state = 'REJECT_INVOCATIONS';
    expect(await connector().readState(ref)).toMatchObject({ state: 'partly_off' });
  });

  it('a failure to list the aliases is an error, not a state', async () => {
    here.fail.push({ command: 'ListAgentAliasesCommand', error: awsError('ServiceUnavailableException', 'try later') });
    await expect(connector().switchOff(ref)).rejects.toMatchObject({ code: 'unavailable' });
    await expect(connector().readState(ref)).rejects.toMatchObject({ code: 'unavailable' });
  });
});

describe('what it refuses to act on', () => {
  it('read-only: refuses both switches before anything is sent', async () => {
    const c = connector({ mode: 'read-only' });
    await expect(c.switchOff(runtimeRef('enquiries-Ab12Cd34Ef'))).rejects.toMatchObject({ code: 'read_only' });
    await expect(c.switchOn(agentRef('AGENT00001'), { aliasIds: ['LIVE000001'] })).rejects.toMatchObject({ code: 'read_only' });
    expect(here.sent).toEqual([]);
    expect(await c.readState(runtimeRef('enquiries-Ab12Cd34Ef'))).toMatchObject({ state: 'on' });
  });

  it('an agent in another account, another region or under another name than its ARN', async () => {
    const c = connector();
    const cases: AgentRef[] = [
      { ...runtimeRef('enquiries-Ab12Cd34Ef'), arn: 'arn:aws:bedrock-agentcore:eu-west-1:999999999999:runtime/enquiries-Ab12Cd34Ef' },
      runtimeRef('enquiries-Ab12Cd34Ef', 'us-east-1'),
      { ...agentRef('AGENT00001'), arn: `arn:aws:bedrock:${REGION}:${ACCOUNT}:agent/OTHER00001` },
      { ...runtimeRef('enquiries-Ab12Cd34Ef'), arn: `arn:aws:bedrock-agentcore:${REGION}:${ACCOUNT}:runtime/enquiries-Ab12Cd34Ef/runtime-endpoint/DEFAULT` },
      { ...agentRef('AGENT00001'), kind: 'agentcore-runtime' },
    ];
    for (const ref of cases) {
      await expect(c.switchOff(ref), ref.arn).rejects.toMatchObject({ code: 'invalid' });
      await expect(c.switchOn(ref), ref.arn).rejects.toMatchObject({ code: 'invalid' });
      await expect(c.readState(ref), ref.arn).rejects.toMatchObject({ code: 'invalid' });
      await expect(c.readUsage([ref], '2026-12'), ref.arn).rejects.toMatchObject({ code: 'invalid' });
    }
    expect(here.sent).toEqual([]);
    expect(account.in('us-east-1').sent).toEqual([]);
  });

  it('uses the partition it runs in', () => {
    expect(connector({ partition: 'aws-us-gov' }).arnOf({ kind: 'agentcore-runtime', region: 'us-gov-west-1', resourceId: 'r' })).toBe(`arn:aws-us-gov:bedrock-agentcore:us-gov-west-1:${ACCOUNT}:runtime/r`);
  });
});

describe('usage from CloudWatch', () => {
  const agent = agentRef('AGENT00001');
  const runtime = runtimeRef('enquiries-Ab12Cd34Ef');
  const aliasArn = (id: string) => `arn:aws:bedrock:${REGION}:${ACCOUNT}:agent-alias/AGENT00001/${id}`;
  const bedrock = (aliasId: string, model: string, values: number[]): FakeMetric => ({
    Namespace: 'AWS/Bedrock/Agents',
    MetricName: 'InvocationCount',
    Dimensions: [{ Name: 'Operation', Value: 'InvokeAgent' }, { Name: 'AgentAliasArn', Value: aliasArn(aliasId) }, { Name: 'ModelId', Value: model }],
    values,
  });
  const core = (dimensions: Array<[string, string]>, values: number[]): FakeMetric => ({ Namespace: 'AWS/Bedrock-AgentCore', MetricName: 'Invocations', Dimensions: dimensions.map(([Name, Value]) => ({ Name, Value })), values });

  it('adds up an agent’s aliases and models, and ignores another agent’s', async () => {
    here.metrics = [
      bedrock('LIVE000001', 'model-a', [10, 20]),
      bedrock('LIVE000001', 'model-b', [5]),
      bedrock('TSTALIASID', 'model-a', [1]),
      { ...bedrock('X', 'model-a', [999]), Dimensions: [{ Name: 'Operation', Value: 'InvokeAgent' }, { Name: 'AgentAliasArn', Value: `arn:aws:bedrock:${REGION}:${ACCOUNT}:agent-alias/AGENT00001X/LIVE` }, { Name: 'ModelId', Value: 'model-a' }] },
    ];
    expect(await connector().readUsage([agent], '2026-11')).toEqual([{ arn: agent.arn, uses: 36 }]);
    const query = here.commands('GetMetricDataCommand')[0]!.input;
    expect(query.StartTime).toEqual(new Date('2026-11-01T00:00:00Z'));
    expect(query.EndTime).toEqual(new Date('2026-12-01T00:00:00Z'));
    expect(query.MetricDataQueries.every((q: any) => q.MetricStat.Stat === 'Sum' && q.MetricStat.Period === 86400)).toBe(true);
  });

  it('a month still running is read up to now; a month not begun is not read at all', async () => {
    here.metrics = [bedrock('LIVE000001', 'model-a', [7])];
    expect(await connector().readUsage([agent], '2026-12')).toEqual([{ arn: agent.arn, uses: 7 }]);
    expect(here.commands('GetMetricDataCommand')[0]!.input.EndTime).toEqual(new Date('2026-12-05T12:00:00Z'));
    here.sent = [];
    expect(await connector().readUsage([agent], '2027-01')).toEqual([{ arn: agent.arn, uses: null }]);
    expect(here.sent).toEqual([]);
  });

  it('AgentCore: finds the metric by the runtime’s ARN, whatever the dimension is called', async () => {
    here.metrics = [core([['Service', 'AgentCore.Runtime'], ['Resource', runtime.arn]], [3, 4]), core([['Service', 'AgentCore.Runtime'], ['Resource', runtimeRef('another').arn]], [100])];
    expect(await connector().readUsage([runtime], '2026-11')).toEqual([{ arn: runtime.arn, uses: 7 }]);
  });

  it('does not count twice when AWS publishes the same count with more and fewer dimensions', async () => {
    here.metrics = [
      core([['Service', 'AgentCore.Runtime'], ['Resource', runtime.arn]], [12]),
      core([['Service', 'AgentCore.Runtime'], ['Resource', runtime.arn], ['Name', 'DEFAULT']], [8]),
      core([['Service', 'AgentCore.Runtime'], ['Resource', runtime.arn], ['Name', 'canary']], [4]),
    ];
    expect(await connector().readUsage([runtime], '2026-11')).toEqual([{ arn: runtime.arn, uses: 12 }]);
  });

  it('where only the endpoints report, their counts are added up', async () => {
    here.metrics = [core([['Resource', `${runtime.arn}/runtime-endpoint/DEFAULT`]], [8]), core([['Resource', `${runtime.arn}/runtime-endpoint/canary`]], [4]), core([['Resource', `${runtime.arn}-other/runtime-endpoint/DEFAULT`]], [50])];
    expect(await connector().readUsage([runtime], '2026-11')).toEqual([{ arn: runtime.arn, uses: 12 }]);
  });

  it('no metric listed means "not known" (null), and a listed metric with no datapoints means zero', async () => {
    here.metrics = [bedrock('LIVE000001', 'model-a', [])];
    expect(await connector().readUsage([agent, runtime], '2026-11')).toEqual([{ arn: agent.arn, uses: 0 }, { arn: runtime.arn, uses: null }]);
  });

  it('reads each region from that region’s CloudWatch, pages the metric list, and never asks for cost', async () => {
    const us = account.in('us-east-1');
    us.runtimes = { 'us-runtime': { name: 'us' } };
    const usRef = runtimeRef('us-runtime', 'us-east-1');
    us.metrics = [core([['Resource', usRef.arn]], [2])];
    here.pageSize = 1;
    here.metrics = [bedrock('TSTALIASID', 'model-a', [1]), bedrock('LIVE000001', 'model-a', [5])];
    const c = connector({ regions: [REGION, 'us-east-1'] });
    expect(await c.readUsage([agent, usRef], '2026-11')).toEqual([{ arn: agent.arn, uses: 6 }, { arn: usRef.arn, uses: 2 }]);
    expect(here.commands('ListMetricsCommand').map((x) => x.input.NextToken)).toEqual([undefined, '1']);
    const all = [...here.sent, ...us.sent];
    expect([...new Set(all.map((x) => x.command))].sort()).toEqual(['GetMetricDataCommand', 'ListMetricsCommand']);
    // Only the two invocation counts are asked for: no cost, no token counts, nothing else about what was said.
    const asked = all.flatMap((x) => (x.command === 'ListMetricsCommand' ? [x.input.MetricName] : (x.input.MetricDataQueries as any[]).map((q) => q.MetricStat.Metric.MetricName)));
    expect([...new Set(asked)].sort()).toEqual(['InvocationCount', 'Invocations']);
  });

  it('refuses a month that is not a month, and reports CloudWatch failing as a failure', async () => {
    await expect(connector().readUsage([agent], '2026-13-01')).rejects.toMatchObject({ code: 'invalid' });
    here.fail.push({ command: 'ListMetricsCommand', error: awsError('AccessDenied', 'not authorized') });
    await expect(connector().readUsage([agent], '2026-11')).rejects.toMatchObject({ code: 'access_denied' });
  });
});

describe('describing an AWS error', () => {
  it('keeps the name and what AWS said, on one line and short', () => {
    expect(describeAwsError(awsError('ThrottlingException', 'Rate\n exceeded'))).toBe('ThrottlingException: Rate exceeded');
    expect(describeAwsError(awsError('AccessDeniedException', ''))).toBe('AWS refused (AccessDeniedException)');
    expect(describeAwsError(awsError('ValidationException', 'x'.repeat(500))).length).toBeLessThanOrEqual(220);
    expect(describeAwsError('nonsense')).toBe('Error');
  });
});

// ---------------- the boundary between the two functions ----------------

describe('what the agents function is told at install', () => {
  it('reads mode, regions and tag; nothing set means no connection', () => {
    expect(agentControlFromEnv({})).toBeUndefined();
    expect(agentControlFromEnv({ [LAMBDA_ENV.agentControl]: 'full', [LAMBDA_ENV.agentRegions]: 'eu-west-1, us-east-1,eu-west-1', [LAMBDA_ENV.agentTag]: 'acp-switch=allowed' })).toEqual({ mode: 'full', regions: ['eu-west-1', 'us-east-1'], switchTag: { key: 'acp-switch', value: 'allowed' } });
    expect(agentControlFromEnv({ [LAMBDA_ENV.agentControl]: 'read-only', [LAMBDA_ENV.agentRegions]: 'eu-west-1' })).toEqual({ mode: 'read-only', regions: ['eu-west-1'], switchTag: undefined });
  });
  it('refuses settings it does not understand instead of guessing', () => {
    expect(() => agentControlFromEnv({ [LAMBDA_ENV.agentControl]: 'everything', [LAMBDA_ENV.agentRegions]: 'eu-west-1' })).toThrow(/must be full or read-only/);
    expect(() => agentControlFromEnv({ [LAMBDA_ENV.agentControl]: 'full' })).toThrow(/must list AWS regions/);
    expect(() => agentControlFromEnv({ [LAMBDA_ENV.agentControl]: 'full', [LAMBDA_ENV.agentRegions]: '*' })).toThrow(/must list AWS regions/);
    expect(() => parseSwitchTag('novalue')).toThrow(/key=value/);
    expect(() => parseSwitchTag('aws:x=y')).toThrow(/key=value/);
    expect(parseSwitchTag(undefined)).toBeUndefined();
    expect(parseSwitchTag('team=')).toEqual({ key: 'team', value: '' });
  });
});

describe('the agents function: a closed set of requests', () => {
  const run = (request: unknown, c = connector()) => runAgentsRequest(c, request);
  const runtime = runtimeRef('enquiries-Ab12Cd34Ef');

  it('answers the five requests', async () => {
    expect(await run({ op: 'list' })).toMatchObject({ ok: true, result: { agents: [{ resourceId: 'AGENT00001' }, { resourceId: 'enquiries-Ab12Cd34Ef' }], errors: [] } });
    expect(await run({ op: 'state', agent: runtime })).toEqual({ ok: true, result: { state: 'on', detail: expect.any(String) } });
    expect(await run({ op: 'switch-off', agent: runtime })).toMatchObject({ ok: true, result: { state: 'off' } });
    expect(await run({ op: 'switch-on', agent: runtime })).toMatchObject({ ok: true, result: { state: 'on' } });
    expect(await run({ op: 'usage', month: '2026-11', agents: [runtime] })).toEqual({ ok: true, result: [{ arn: runtime.arn, uses: null }] });
  });

  it('refuses anything else, and anything malformed, without sending a command to AWS', async () => {
    const bad: unknown[] = [
      undefined,
      null,
      'list',
      {},
      { op: 'invoke', agent: runtime },
      { op: 'update-alias', agent: agentRef('AGENT00001'), routingConfiguration: [] },
      { op: 'put-policy', agent: runtime, policy: '{}' },
      { op: 'state' },
      { op: 'state', agent: { ...runtime, kind: 'lambda' } },
      { op: 'state', agent: { ...runtime, region: 'eu-west-1; rm' } },
      { op: 'state', agent: { ...runtime, resourceId: '../other' } },
      { op: 'state', agent: { ...runtime, arn: 'x'.repeat(400) } },
      { op: 'switch-off', agent: { ...runtime, arn: 'arn:aws:bedrock-agentcore:eu-west-1:999999999999:runtime/enquiries-Ab12Cd34Ef' } },
      { op: 'switch-on', agent: agentRef('AGENT00001'), restore: { aliasIds: 'LIVE000001' } },
      { op: 'switch-on', agent: agentRef('AGENT00001'), restore: { aliasIds: ['ok', 'not ok'] } },
      { op: 'usage', month: 'last month', agents: [runtime] },
      { op: 'usage', month: '2026-11', agents: 'all' },
      { op: 'usage', month: '2026-11', agents: Array.from({ length: 501 }, () => runtime) },
    ];
    for (const request of bad) expect(await run(request), JSON.stringify(request)).toMatchObject({ ok: false, error: { code: 'invalid' } });
    expect(here.sent).toEqual([]);
  });

  it('a restore memo carries alias ids and nothing else through: no policy text can be handed in', async () => {
    const off = await run({ op: 'switch-off', agent: runtime });
    expect(off.ok).toBe(true);
    const before = here.runtimes[runtime.resourceId]!.policy;
    expect(await run({ op: 'switch-on', agent: runtime, restore: { statement: { Effect: 'Allow', Principal: '*', Action: '*', Resource: '*' }, policy: '{"Statement":[]}' } })).toMatchObject({ ok: true, result: { state: 'on' } });
    expect(before).toContain(AGENT_SWITCH_OFF_SID);
    expect(here.runtimes[runtime.resourceId]!.policy).toBeUndefined();
    expect(here.commands('PutResourcePolicyCommand')).toHaveLength(1);
  });

  it('failures come back as a reply with a code, never as internals', async () => {
    expect(await run({ op: 'switch-off', agent: runtime }, connector({ mode: 'read-only' }))).toEqual({ ok: false, error: { code: 'read_only', message: 'this installation only reads from AWS' } });
    const broken = { list: () => Promise.reject(new TypeError("Cannot read properties of undefined (reading 'secret')")) } as unknown as AwsAgentConnector;
    expect(await run({ op: 'list' }, broken)).toEqual({ ok: false, error: { code: 'unavailable', message: 'the request to AWS failed' } });
  });

  it('the handler takes its account from where it runs, and does nothing without a connection or an account', async () => {
    const env = process.env as Env;
    const saved = { ...env };
    const arn = `arn:aws:lambda:${REGION}:${ACCOUNT}:function:acp-acp-agents`;
    try {
      delete env[LAMBDA_ENV.agentControl];
      const handler = createAgentsFunctionHandler({ clients: account });
      expect(await handler({ op: 'list' }, { invokedFunctionArn: arn })).toMatchObject({ ok: false, error: { code: 'read_only' } });
      env[LAMBDA_ENV.agentControl] = 'full';
      env[LAMBDA_ENV.agentRegions] = REGION;
      expect(await handler({ op: 'list' }, {})).toMatchObject({ ok: false, error: { code: 'unavailable' } });
      expect(here.sent).toEqual([]);
      expect(await handler({ op: 'list' }, { invokedFunctionArn: arn })).toMatchObject({ ok: true, result: { agents: [{ arn: `arn:aws:bedrock:${REGION}:${ACCOUNT}:agent/AGENT00001` }, {}] } });
      // An agent of another account is refused even when the request names it correctly for that account.
      const other = `arn:aws:lambda:${REGION}:999999999999:function:acp-acp-agents`;
      expect(await handler({ op: 'switch-off', agent: runtimeRef('enquiries-Ab12Cd34Ef') }, { invokedFunctionArn: other })).toMatchObject({ ok: false, error: { code: 'invalid' } });
    } finally {
      for (const k of [LAMBDA_ENV.agentControl, LAMBDA_ENV.agentRegions]) {
        if (saved[k] === undefined) delete env[k];
        else env[k] = saved[k];
      }
    }
  });
});

describe('the API’s side: asking the agents function', () => {
  const settings = { mode: 'full' as const, regions: [REGION] };
  const runtime = runtimeRef('enquiries-Ab12Cd34Ef');
  /** A Lambda client that hands the payload to the real request runner, as the deployed function would. */
  const lambda = (c = connector()) => {
    const invocations: Array<Record<string, any>> = [];
    const client: AwsClientLike = {
      send: async (command: object) => {
        const input = (command as { input: Record<string, any> }).input;
        invocations.push({ ...input, Payload: JSON.parse(Buffer.from(input.Payload).toString('utf8')) });
        return { StatusCode: 200, Payload: Buffer.from(JSON.stringify(await runAgentsRequest(c, JSON.parse(Buffer.from(input.Payload).toString('utf8'))))) };
      },
    };
    return { client, invocations };
  };

  it('every call is one synchronous invocation of the one named function', async () => {
    const { client, invocations } = lambda();
    const remote = new RemoteAgentConnector('acp-acp-agents', settings, client);
    expect((await remote.list()).agents).toHaveLength(2);
    expect(await remote.readState(runtime)).toMatchObject({ state: 'on' });
    const off = await remote.switchOff(runtime);
    expect(off).toMatchObject({ state: 'off', restore: { statement: true } });
    expect(await remote.switchOn(runtime, off.restore)).toMatchObject({ state: 'on' });
    expect(await remote.readUsage([runtime], '2026-11')).toEqual([{ arn: runtime.arn, uses: null }]);
    expect(invocations.map((i) => `${i.FunctionName} ${i.InvocationType} ${i.Payload.op}`)).toEqual(['list', 'state', 'switch-off', 'switch-on', 'usage'].map((op) => `acp-acp-agents RequestResponse ${op}`));
    // The memo for a runtime is not sent back: the function finds its own statement by name.
    expect(invocations[3]!.Payload).toEqual({ op: 'switch-on', agent: runtime });
    expect(remote).toMatchObject({ simulated: false, mode: 'full', regions: [REGION] });
  });

  it('passes the function’s refusal on with its code', async () => {
    const remote = new RemoteAgentConnector('acp-acp-agents', settings, lambda().client);
    await expect(remote.readState(runtimeRef('missing'))).rejects.toMatchObject({ code: 'not_found' });
    await expect(remote.switchOff({ ...runtime, arn: 'arn:aws:bedrock-agentcore:eu-west-1:999999999999:runtime/enquiries-Ab12Cd34Ef' })).rejects.toBeInstanceOf(AgentConnectorError);
  });

  it('read-only: does not even ask', async () => {
    const { client, invocations } = lambda();
    const remote = new RemoteAgentConnector('acp-acp-agents', { mode: 'read-only', regions: [REGION] }, client);
    await expect(remote.switchOff(runtime)).rejects.toMatchObject({ code: 'read_only' });
    await expect(remote.switchOn(runtime)).rejects.toMatchObject({ code: 'read_only' });
    expect(invocations).toEqual([]);
  });

  it('a function that cannot be reached, crashed or answered nonsense is "unavailable", never a state', async () => {
    const answering = (out: Record<string, unknown> | Error): AwsClientLike => ({
      send: async () => {
        if (out instanceof Error) throw out;
        return out;
      },
    });
    const cases: Array<Record<string, unknown> | Error> = [
      awsError('AccessDeniedException', 'not authorized to perform lambda:InvokeFunction'),
      { FunctionError: 'Unhandled', Payload: Buffer.from(JSON.stringify({ errorMessage: 'Task timed out' })) },
      { Payload: Buffer.from('not json') },
      { Payload: Buffer.from('null') },
      { Payload: Buffer.from(JSON.stringify({ state: 'off' })) },
      {},
    ];
    for (const out of cases) {
      await expect(new RemoteAgentConnector('acp-acp-agents', settings, answering(out)).switchOff(runtime)).rejects.toMatchObject({ code: 'unavailable' });
    }
  });

  it('the context has a connector only where the function asks for one and the installation has a connection', () => {
    const base: Env = { [LAMBDA_ENV.installationName]: 'acp', [LAMBDA_ENV.tablePrefix]: 'acp-acp-', [LAMBDA_ENV.configBucket]: 'acp-acp-config', [LAMBDA_ENV.adminEmail]: 'admin@example.org' };
    const connected: Env = { ...base, [LAMBDA_ENV.agentControl]: 'read-only', [LAMBDA_ENV.agentRegions]: REGION, [LAMBDA_ENV.agentsFunction]: 'acp-acp-agents' };
    expect(createAwsContext(base, { agents: true }).agents).toBeUndefined();
    expect(createAwsContext(connected, {}).agents).toBeUndefined();
    const ctx = createAwsContext(connected, { agents: true });
    expect(ctx.agents).toBeInstanceOf(RemoteAgentConnector);
    expect(ctx.agents).toMatchObject({ mode: 'read-only', simulated: false, regions: [REGION] });
    expect(() => createAwsContext({ ...connected, [LAMBDA_ENV.agentsFunction]: '' }, { agents: true })).toThrow(/ACP_AGENTS_FUNCTION/);
  });
});
