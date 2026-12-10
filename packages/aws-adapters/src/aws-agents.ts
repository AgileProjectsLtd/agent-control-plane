// SPDX-License-Identifier: Apache-2.0
/* eslint-disable @typescript-eslint/no-explicit-any -- SDK response shapes are read defensively */
// The connection to AI agents in the installation's own AWS account: Amazon Bedrock Agents and Amazon Bedrock
// AgentCore runtimes. It lists them, reads how often they were used from Amazon CloudWatch, estimates what that
// use costs from AWS's public price list, and switches them off and on. It never invokes an agent, a runtime or a model, never creates or deletes one, never reads a prompt or
// an answer, and never touches IAM.
//
// Switching off, as AWS documents it:
// - Bedrock agent: every alias is set to aliasInvocationState REJECT_INVOCATIONS (UpdateAgentAlias). Which
//   aliases were accepting is returned, so that switching on sets only those back to ACCEPT_INVOCATIONS.
// - AgentCore runtime: one statement with a fixed Sid is added to the runtime's resource-based policy, denying
//   every way of invoking it to everyone. AWS evaluates the runtime's policy for every endpoint, and an explicit
//   deny wins, so the endpoints need no statement of their own. Other statements are kept. Switching on removes
//   that one statement, and deletes the policy only when nothing else is in it.
// After every change the state is read back from AWS; the result reports what AWS said, not what was asked.
//
// Estimating cost, and what it is not: usage from CloudWatch (model tokens for a Bedrock agent, vCPU-hours and
// GB-hours for an AgentCore runtime) multiplied by list prices read from the AWS Price List Query API. It is not
// the bill. It reads no billing data, and the rules for which price fits which usage are in aws-prices.ts.
//
// This code has been run against mocked AWS clients only. See docs/overview.md#status.
import { BedrockAgentClient, GetAgentAliasCommand, ListAgentAliasesCommand, ListAgentsCommand, ListTagsForResourceCommand as ListAgentTagsCommand, UpdateAgentAliasCommand } from '@aws-sdk/client-bedrock-agent';
import {
  BedrockAgentCoreControlClient,
  DeleteResourcePolicyCommand,
  GetAgentRuntimeCommand,
  GetResourcePolicyCommand,
  ListAgentRuntimesCommand,
  ListTagsForResourceCommand as ListRuntimeTagsCommand,
  PutResourcePolicyCommand,
} from '@aws-sdk/client-bedrock-agentcore-control';
import { CloudWatchClient, GetMetricDataCommand, ListMetricsCommand } from '@aws-sdk/client-cloudwatch';
import { PricingClient } from '@aws-sdk/client-pricing';
import { AGENT_SWITCH_OFF_SID, MONTH_REGEX, type AgentSwitchState, type AwsAgentKind, type AwsCostEstimate, type AwsCostLine, type AwsCostUnit } from '@acp/contracts';
import { AgentConnectorError, type AgentConnector, type AgentCostReading, type AgentListing, type AgentReading, type AgentRef, type AgentRestore, type AgentSwitchResult, type FoundAgent } from '@acp/core';
import { PRICE_LIST_REGION, PRICE_SERVICE_CODES, fetchPrices, runtimePrice, runtimeRateOf, tokenPrice, type PriceAnswer, type PriceEntry } from './aws-prices';

export interface AwsClientLike {
  send(command: object): Promise<Record<string, any>>;
}
export interface AwsAgentClients {
  bedrockAgent(region: string): AwsClientLike;
  agentCore(region: string): AwsClientLike;
  cloudWatch(region: string): AwsClientLike;
  /** The AWS Price List Query API. One endpoint serves the prices of every region. */
  pricing(): AwsClientLike;
}

export interface AwsAgentConnectorOptions {
  mode: 'full' | 'read-only';
  regions: string[];
  accountId: string;
  partition?: string;
  /** Switching is limited to agents carrying this tag (the function's permission carries the same condition). */
  switchTag?: { key: string; value: string };
  clients?: AwsAgentClients;
  now?: () => Date;
}

/** Every way of invoking an AgentCore runtime that its resource-based policy can deny (AgentCore developer guide, "Resource-based policies"). */
export const AGENTCORE_INVOKE_ACTIONS = [
  'bedrock-agentcore:InvokeAgentRuntime',
  'bedrock-agentcore:InvokeAgentRuntimeForUser',
  'bedrock-agentcore:InvokeAgentRuntimeCommand',
  'bedrock-agentcore:InvokeAgentRuntimeCommandShell',
  'bedrock-agentcore:InvokeAgentRuntimeWithWebSocketStream',
  'bedrock-agentcore:InvokeAgentRuntimeWithWebSocketStreamForUser',
] as const;

/** The one statement ACP adds. The resource must be the runtime's exact ARN: AWS refuses "*". */
export const switchOffStatement = (runtimeArn: string) => ({ Sid: AGENT_SWITCH_OFF_SID, Effect: 'Deny', Principal: '*', Action: [...AGENTCORE_INVOKE_ACTIONS], Resource: runtimeArn });

const MAX_PAGES = 50;
const clip = (s: string, n = 220) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const nameOf = (e: unknown): string => String((e as { name?: unknown })?.name ?? 'Error');
const isNotFound = (e: unknown) => /NotFound/i.test(nameOf(e));
const isDenied = (e: unknown) => /AccessDenied|Unauthorized|Forbidden/i.test(nameOf(e));

/** What went wrong, in words safe to show and keep: the AWS error's name and what AWS said, shortened. */
export function describeAwsError(e: unknown): string {
  const message = String((e as { message?: unknown })?.message ?? '').replace(/\s+/g, ' ').trim();
  if (isDenied(e)) return clip(`AWS refused (${nameOf(e)})${message ? `: ${message}` : ''}`);
  return clip(`${nameOf(e)}${message && message !== nameOf(e) ? `: ${message}` : ''}`);
}
const asConnectorError = (e: unknown): AgentConnectorError => {
  if (e instanceof AgentConnectorError) return e;
  return new AgentConnectorError(isDenied(e) ? 'access_denied' : isNotFound(e) ? 'not_found' : /Validation|Malformed|Invalid/i.test(nameOf(e)) ? 'invalid' : 'unavailable', describeAwsError(e));
};

interface Alias {
  id: string;
  name: string;
  accepting: boolean;
}
interface PolicyDocument {
  Version?: string;
  Statement: Array<Record<string, unknown>>;
  [k: string]: unknown;
}

export class AwsAgentConnector implements AgentConnector {
  readonly simulated = false;
  readonly mode: 'full' | 'read-only';
  readonly regions: readonly string[];
  readonly switchTag?: { key: string; value: string };
  private readonly accountId: string;
  private readonly partition: string;
  private readonly clients: AwsAgentClients;
  private readonly now: () => Date;

  constructor(opts: AwsAgentConnectorOptions) {
    this.mode = opts.mode;
    this.regions = [...new Set(opts.regions)];
    this.switchTag = opts.switchTag;
    this.accountId = opts.accountId;
    this.partition = opts.partition ?? 'aws';
    this.now = opts.now ?? (() => new Date());
    const cache = new Map<string, AwsClientLike>();
    const cached = (key: string, make: () => unknown) => {
      let c = cache.get(key);
      if (!c) cache.set(key, (c = make() as AwsClientLike));
      return c;
    };
    this.clients = opts.clients ?? {
      bedrockAgent: (region) => cached(`agent:${region}`, () => new BedrockAgentClient({ region })),
      agentCore: (region) => cached(`core:${region}`, () => new BedrockAgentCoreControlClient({ region })),
      cloudWatch: (region) => cached(`cw:${region}`, () => new CloudWatchClient({ region })),
      pricing: () => cached('pricing', () => new PricingClient({ region: PRICE_LIST_REGION })),
    };
  }

  // ---------------- names ----------------

  /** The ARN this installation's account gives an agent. A caller cannot make the connector act on any other. */
  arnOf(a: Pick<AgentRef, 'kind' | 'region' | 'resourceId'>): string {
    return a.kind === 'bedrock-agent' ? `arn:${this.partition}:bedrock:${a.region}:${this.accountId}:agent/${a.resourceId}` : `arn:${this.partition}:bedrock-agentcore:${a.region}:${this.accountId}:runtime/${a.resourceId}`;
  }
  private aliasArn(region: string, agentId: string, aliasId: string): string {
    return `arn:${this.partition}:bedrock:${region}:${this.accountId}:agent-alias/${agentId}/${aliasId}`;
  }
  private check(ref: AgentRef): void {
    if (!this.regions.includes(ref.region)) throw new AgentConnectorError('invalid', 'that region is not one this installation looks at');
    if (ref.arn !== this.arnOf(ref)) throw new AgentConnectorError('invalid', 'that is not an agent in this installation’s AWS account');
  }

  // ---------------- finding ----------------

  private async pages<T>(client: AwsClientLike, command: (nextToken?: string) => object, items: (out: Record<string, any>) => T[] | undefined, token: 'nextToken' | 'NextToken' = 'nextToken'): Promise<T[]> {
    const all: T[] = [];
    let next: string | undefined;
    for (let page = 0; page < MAX_PAGES; page++) {
      const out = await client.send(command(next));
      all.push(...(items(out) ?? []));
      next = out[token] as string | undefined;
      if (!next) return all;
    }
    throw new AgentConnectorError('unavailable', 'AWS returned more pages than this installation reads; the list would be incomplete');
  }

  private async aliases(region: string, agentId: string): Promise<Alias[]> {
    const found = await this.pages<Record<string, any>>(this.clients.bedrockAgent(region), (nextToken) => new ListAgentAliasesCommand({ agentId, nextToken }), (out) => out.agentAliasSummaries);
    // An alias accepts requests unless AWS says it rejects them.
    return found.filter((a) => typeof a.agentAliasId === 'string').map((a) => ({ id: a.agentAliasId as string, name: String(a.agentAliasName ?? a.agentAliasId), accepting: a.aliasInvocationState !== 'REJECT_INVOCATIONS' }));
  }

  private hasTag(tags: Record<string, string> | undefined): boolean {
    return this.switchTag !== undefined && tags?.[this.switchTag.key] === this.switchTag.value;
  }

  /** Whether the installation may switch this agent: always in full mode, unless switching is limited to a tag. */
  private async canSwitch(kind: AwsAgentKind, region: string, resourceId: string, arn: string): Promise<boolean> {
    if (this.mode !== 'full') return false;
    if (!this.switchTag) return true;
    try {
      if (kind === 'agentcore-runtime') return this.hasTag((await this.clients.agentCore(region).send(new ListRuntimeTagsCommand({ resourceArn: arn }))).tags);
      // The permission to change an alias is conditioned on the alias's own tags, so every alias must carry the tag.
      const aliases = await this.aliases(region, resourceId);
      if (aliases.length === 0) return false;
      for (const alias of aliases) {
        if (!this.hasTag((await this.clients.bedrockAgent(region).send(new ListAgentTagsCommand({ resourceArn: this.aliasArn(region, resourceId, alias.id) }))).tags)) return false;
      }
      return true;
    } catch {
      return false; // could not be confirmed, so it is not claimed
    }
  }

  async list(): Promise<AgentListing> {
    const agents: FoundAgent[] = [];
    const errors: AgentListing['errors'] = [];
    for (const region of this.regions) {
      try {
        const found = await this.pages<Record<string, any>>(this.clients.bedrockAgent(region), (nextToken) => new ListAgentsCommand({ nextToken }), (out) => out.agentSummaries);
        for (const a of found) {
          if (typeof a.agentId !== 'string') continue;
          const ref = { kind: 'bedrock-agent' as const, region, resourceId: a.agentId };
          const arn = this.arnOf(ref);
          agents.push({ ...ref, arn, name: String(a.agentName ?? a.agentId), status: String(a.agentStatus ?? 'UNKNOWN'), canSwitch: await this.canSwitch('bedrock-agent', region, a.agentId, arn) });
        }
      } catch (e) {
        errors.push({ region, kind: 'bedrock-agent', message: describeAwsError(e) });
      }
      try {
        const found = await this.pages<Record<string, any>>(this.clients.agentCore(region), (nextToken) => new ListAgentRuntimesCommand({ nextToken }), (out) => out.agentRuntimes);
        for (const r of found) {
          if (typeof r.agentRuntimeId !== 'string') continue;
          const ref = { kind: 'agentcore-runtime' as const, region, resourceId: r.agentRuntimeId };
          const arn = this.arnOf(ref);
          // AWS's own ARN is not trusted over the one this account and region imply; one that differs is left out.
          if (typeof r.agentRuntimeArn === 'string' && r.agentRuntimeArn !== arn) continue;
          agents.push({ ...ref, arn, name: String(r.agentRuntimeName ?? r.agentRuntimeId), status: String(r.status ?? 'UNKNOWN'), canSwitch: await this.canSwitch('agentcore-runtime', region, r.agentRuntimeId, arn) });
        }
      } catch (e) {
        errors.push({ region, kind: 'agentcore-runtime', message: describeAwsError(e) });
      }
    }
    return { agents, errors };
  }

  // ---------------- usage ----------------

  /**
   * Uses in one UTC month, from CloudWatch. Bedrock agents: `InvocationCount` in AWS/Bedrock/Agents, which AWS
   * publishes per alias and model, added up for the agent's aliases. AgentCore: `Invocations` in
   * AWS/Bedrock-AgentCore; AWS does not document that metric's dimensions, so they are discovered: the metrics
   * that carry the runtime's ARN are used. `null` when CloudWatch lists no such metric. ListMetrics only shows
   * metrics that reported in the last two weeks, so a month is best read while it is current.
   */
  async readUsage(refs: AgentRef[], month: string): Promise<Array<{ arn: string; uses: number | null }>> {
    if (!MONTH_REGEX.test(month)) throw new AgentConnectorError('invalid', 'month must be YYYY-MM');
    refs.forEach((r) => this.check(r));
    const [y, m] = month.split('-').map(Number) as [number, number];
    const start = new Date(Date.UTC(y, m - 1, 1));
    const end = new Date(Math.min(Date.UTC(y, m, 1), this.now().getTime()));
    const out = new Map<string, number | null>(refs.map((r) => [r.arn, null]));
    if (end.getTime() <= start.getTime()) return refs.map((r) => ({ arn: r.arn, uses: null }));
    try {
      for (const region of new Set(refs.map((r) => r.region))) {
        const cw = this.clients.cloudWatch(region);
        const here = refs.filter((r) => r.region === region);
        const wanted: Array<{ arn: string; dimensions: Array<{ Name: string; Value: string }>; namespace: string; metric: string }> = [];
        const listed = async (Namespace: string, MetricName: string) => this.pages<Record<string, any>>(cw, (NextToken) => new ListMetricsCommand({ Namespace, MetricName, NextToken }), (o) => o.Metrics, 'NextToken');
        if (here.some((r) => r.kind === 'bedrock-agent')) {
          const metrics = await listed('AWS/Bedrock/Agents', 'InvocationCount');
          for (const ref of here.filter((r) => r.kind === 'bedrock-agent')) {
            const prefix = this.aliasArn(region, ref.resourceId, '');
            const mine = metrics.filter((x) => (x.Dimensions ?? []).some((d: any) => d.Name === 'AgentAliasArn' && String(d.Value).startsWith(prefix)));
            for (const x of fewestDimensions(mine)) wanted.push({ arn: ref.arn, dimensions: x.Dimensions, namespace: 'AWS/Bedrock/Agents', metric: 'InvocationCount' });
          }
        }
        if (here.some((r) => r.kind === 'agentcore-runtime')) {
          const metrics = await listed('AWS/Bedrock-AgentCore', 'Invocations');
          for (const ref of here.filter((r) => r.kind === 'agentcore-runtime')) {
            const exact = metrics.filter((x) => (x.Dimensions ?? []).some((d: any) => d.Value === ref.arn));
            // Only where nothing carries the runtime's own ARN are its endpoints' metrics added up instead.
            const mine = exact.length > 0 ? exact : metrics.filter((x) => (x.Dimensions ?? []).some((d: any) => String(d.Value).startsWith(`${ref.arn}/`)));
            for (const x of fewestDimensions(mine)) wanted.push({ arn: ref.arn, dimensions: x.Dimensions, namespace: 'AWS/Bedrock-AgentCore', metric: 'Invocations' });
          }
        }
        for (let i = 0; i < wanted.length; i += 400) {
          const chunk = wanted.slice(i, i + 400);
          const queries = chunk.map((w, n) => ({ Id: `m${n}`, ReturnData: true, MetricStat: { Metric: { Namespace: w.namespace, MetricName: w.metric, Dimensions: w.dimensions.map((d) => ({ Name: d.Name, Value: d.Value })) }, Period: 86400, Stat: 'Sum' } }));
          const results = await this.pages<Record<string, any>>(cw, (NextToken) => new GetMetricDataCommand({ MetricDataQueries: queries, StartTime: start, EndTime: end, NextToken }), (o) => o.MetricDataResults, 'NextToken');
          for (const r of results) {
            const n = Number(String(r.Id ?? '').slice(1));
            const w = chunk[n];
            if (!w) continue;
            const sum = ((r.Values as number[] | undefined) ?? []).reduce((a, b) => a + (Number.isFinite(b) ? b : 0), 0);
            out.set(w.arn, (out.get(w.arn) ?? 0) + sum);
          }
        }
        // A listed metric with no datapoints this month is a count of zero, not "unknown".
        for (const w of wanted) if (out.get(w.arn) === null) out.set(w.arn, 0);
      }
    } catch (e) {
      throw asConnectorError(e);
    }
    return refs.map((r) => {
      const uses = out.get(r.arn);
      return { arn: r.arn, uses: typeof uses === 'number' ? Math.round(uses) : null };
    });
  }

  // ---------------- estimated cost ----------------

  /**
   * An estimate for each agent and month: usage from CloudWatch multiplied by AWS's public list prices.
   *
   * Bedrock agents: `InputTokenCount` and `OutputTokenCount` in AWS/Bedrock/Agents, which AWS publishes per alias
   * and model, added up per model for the agent's aliases, times the standard on-demand price of a token of that
   * model. AgentCore runtimes: `CPUUsed-vCPUHours` and `MemoryUsed-GBHours` in AWS/Bedrock-AgentCore for the
   * runtime's ARN, times the consumption rate for its platform version and processor type (GetAgentRuntime).
   *
   * Usage that no price fits is returned as usage with the reason; a failure to read the price list is such a
   * reason, not an error, so the usage is still shown. `known: false` when CloudWatch lists no such metric for
   * the agent (a Bedrock agent publishes them only if its role may; ListMetrics only shows the last two weeks).
   */
  async readCost(refs: AgentRef[], months: string[]): Promise<AgentCostReading[]> {
    if (months.length === 0 || months.length > 3 || new Set(months).size !== months.length || months.some((m) => !MONTH_REGEX.test(m))) throw new AgentConnectorError('invalid', 'months must be one to three different months, each YYYY-MM');
    refs.forEach((r) => this.check(r));
    const now = this.now().getTime();
    const spans = months.map((month) => {
      const [y, m] = month.split('-').map(Number) as [number, number];
      const start = new Date(Date.UTC(y, m - 1, 1));
      return { month, start, end: new Date(Math.min(Date.UTC(y, m, 1), now)) };
    });
    // usage.get(arn).get(month).get(`${unit}|${model}`) = quantity; an agent with no listed metric has no entry.
    const usage = new Map<string, Map<string, Map<string, number>>>();
    try {
      for (const region of new Set(refs.map((r) => r.region))) {
        const cw = this.clients.cloudWatch(region);
        const here = refs.filter((r) => r.region === region);
        const wanted: Array<{ arn: string; unit: AwsCostUnit; model: string; namespace: string; metric: string; dimensions: Array<{ Name: string; Value: string }> }> = [];
        const listed = async (input: Record<string, unknown>) => this.pages<Record<string, any>>(cw, (NextToken) => new ListMetricsCommand({ ...input, NextToken }), (o) => o.Metrics, 'NextToken');
        const dimension = (x: Record<string, any>, name: string): string | undefined => ((x.Dimensions ?? []) as Array<{ Name: string; Value: string }>).find((d) => d.Name === name)?.Value;
        if (here.some((r) => r.kind === 'bedrock-agent')) {
          // Every metric published per alias, in one listing. AWS's documentation spells the output metric with
          // both a capital and a small first letter, so the two names are matched whatever their case.
          const metrics = await listed({ Namespace: 'AWS/Bedrock/Agents', Dimensions: [{ Name: 'AgentAliasArn' }] });
          for (const ref of here.filter((r) => r.kind === 'bedrock-agent')) {
            const prefix = this.aliasArn(region, ref.resourceId, '');
            for (const [unit, name] of [['input-tokens', 'inputtokencount'], ['output-tokens', 'outputtokencount']] as const) {
              const mine = metrics.filter((x) => String(x.MetricName).toLowerCase() === name && String(dimension(x, 'AgentAliasArn') ?? '').startsWith(prefix) && dimension(x, 'ModelId'));
              for (const x of fewestDimensions(mine)) wanted.push({ arn: ref.arn, unit, model: dimension(x, 'ModelId')!, namespace: 'AWS/Bedrock/Agents', metric: x.MetricName, dimensions: x.Dimensions });
            }
          }
        }
        if (here.some((r) => r.kind === 'agentcore-runtime')) {
          for (const [unit, metric] of [['vcpu-hours', 'CPUUsed-vCPUHours'], ['gb-hours', 'MemoryUsed-GBHours']] as const) {
            const metrics = await listed({ Namespace: 'AWS/Bedrock-AgentCore', MetricName: metric });
            for (const ref of here.filter((r) => r.kind === 'agentcore-runtime')) {
              const exact = metrics.filter((x) => (x.Dimensions ?? []).some((d: any) => d.Value === ref.arn));
              const mine = exact.length > 0 ? exact : metrics.filter((x) => (x.Dimensions ?? []).some((d: any) => String(d.Value).startsWith(`${ref.arn}/`)));
              for (const x of fewestDimensions(mine)) wanted.push({ arn: ref.arn, unit, model: '', namespace: 'AWS/Bedrock-AgentCore', metric, dimensions: x.Dimensions });
            }
          }
        }
        for (const span of spans) {
          if (span.end.getTime() <= span.start.getTime()) continue; // a month not begun: nothing is known
          for (const w of wanted) {
            if (!usage.has(w.arn)) usage.set(w.arn, new Map());
            if (!usage.get(w.arn)!.has(span.month)) usage.get(w.arn)!.set(span.month, new Map());
          }
          for (let i = 0; i < wanted.length; i += 400) {
            const chunk = wanted.slice(i, i + 400);
            const queries = chunk.map((w, n) => ({ Id: `m${n}`, ReturnData: true, MetricStat: { Metric: { Namespace: w.namespace, MetricName: w.metric, Dimensions: w.dimensions.map((d) => ({ Name: d.Name, Value: d.Value })) }, Period: 86400, Stat: 'Sum' } }));
            const results = await this.pages<Record<string, any>>(cw, (NextToken) => new GetMetricDataCommand({ MetricDataQueries: queries, StartTime: span.start, EndTime: span.end, NextToken }), (o) => o.MetricDataResults, 'NextToken');
            for (const r of results) {
              const w = chunk[Number(String(r.Id ?? '').slice(1))];
              if (!w) continue;
              const sum = ((r.Values as number[] | undefined) ?? []).reduce((a, b) => a + (Number.isFinite(b) && b > 0 ? b : 0), 0);
              const month = usage.get(w.arn)!.get(span.month)!;
              const key = `${w.unit}|${w.model}`;
              month.set(key, (month.get(key) ?? 0) + sum);
            }
          }
        }
      }
    } catch (e) {
      throw asConnectorError(e);
    }

    // Prices are read once per region, and only where there is usage to price. A price list that cannot be read
    // leaves the usage standing, with that as the reason there is no figure.
    const used = (ref: AgentRef) => [...(usage.get(ref.arn)?.values() ?? [])].some((m) => [...m.values()].some((q) => q > 0));
    const priceLists = new Map<string, Promise<PriceEntry[] | string>>();
    const prices = (kind: AwsAgentKind, region: string): Promise<PriceEntry[] | string> => {
      const key = `${kind}:${region}`;
      let p = priceLists.get(key);
      if (!p) {
        const load = async (): Promise<PriceEntry[]> => {
          if (this.partition !== 'aws') throw new AgentConnectorError('unavailable', 'this installation reads prices only in the standard AWS partition');
          const client = this.clients.pricing();
          if (kind === 'agentcore-runtime') return fetchPrices(client, PRICE_SERVICE_CODES.agentCore, { regionCode: region, type: 'Consumption-based' });
          const lists = await Promise.all(PRICE_SERVICE_CODES.models.flatMap((code) => ['Input tokens', 'Output tokens'].map((inferenceType) => fetchPrices(client, code, { regionCode: region, inferenceType }))));
          return lists.flat();
        };
        priceLists.set(key, (p = load().catch((e) => `price not found: AWS’s price list could not be read (${e instanceof AgentConnectorError ? e.message : describeAwsError(e)})`)));
      }
      return p;
    };
    const runtimes = new Map<string, { rate: '' | '-v2' | '-v2-x86' } | { unpriced: string }>();
    const toRead = refs.filter((r) => r.kind === 'agentcore-runtime' && used(r));
    for (let i = 0; i < toRead.length; i += 4) {
      await Promise.all(
        toRead.slice(i, i + 4).map(async (ref) => {
          try {
            runtimes.set(ref.arn, runtimeRateOf(await this.clients.agentCore(ref.region).send(new GetAgentRuntimeCommand({ agentRuntimeId: ref.resourceId }))));
          } catch (e) {
            runtimes.set(ref.arn, { unpriced: `price not found: the runtime’s settings could not be read (${describeAwsError(e)})` });
          }
        }),
      );
    }

    const out: AgentCostReading[] = [];
    for (const ref of refs) {
      const estimates: AwsCostEstimate[] = [];
      for (const { month } of spans) {
        const read = usage.get(ref.arn)?.get(month);
        if (!read) {
          estimates.push({ month, known: false, lines: [], incomplete: false });
          continue;
        }
        const lines: AwsCostLine[] = [];
        for (const [key, quantity] of [...read.entries()].sort(([a], [b]) => a.localeCompare(b))) {
          if (!(quantity > 0)) continue;
          const [unit, model] = key.split('|') as [AwsCostUnit, string];
          const list = await prices(ref.kind, ref.region);
          let answer: PriceAnswer;
          if (typeof list === 'string') answer = { unpriced: list };
          else if (unit === 'input-tokens' || unit === 'output-tokens') answer = tokenPrice(list, model, unit === 'input-tokens' ? 'input' : 'output');
          else {
            const rate = runtimes.get(ref.arn) ?? { unpriced: 'price not found: the runtime’s settings were not read' };
            answer = 'unpriced' in rate ? rate : runtimePrice(list, unit === 'vcpu-hours' ? 'vCPU' : 'Memory', rate.rate);
          }
          const amount = unit === 'input-tokens' || unit === 'output-tokens' ? Math.round(quantity) : Math.round(quantity * 1e6) / 1e6;
          lines.push({ unit, ...(model ? { model: clip(model, 200) } : {}), quantity: amount, ...('unpriced' in answer ? { unpriced: clip(answer.unpriced, 300) } : { usdMicros: Math.round(amount * answer.usdPerUnit * 1e6), pricedAs: answer.pricedAs }) });
        }
        const priced = lines.filter((l) => l.usdMicros !== undefined);
        estimates.push({ month, known: true, lines, ...(lines.length === 0 || priced.length > 0 ? { usdMicros: priced.reduce((a, l) => a + l.usdMicros!, 0) } : {}), incomplete: priced.length < lines.length });
      }
      out.push({ arn: ref.arn, months: estimates });
    }
    return out;
  }

  // ---------------- state ----------------

  private aliasReading(aliases: Alias[]): AgentReading {
    if (aliases.length === 0) return { state: 'unknown', detail: 'AWS lists no aliases for this agent, so there is nothing to switch.' };
    const refusing = aliases.filter((a) => !a.accepting).length;
    const state: AgentSwitchState = refusing === aliases.length ? 'off' : refusing === 0 ? 'on' : 'partly_off';
    return { state, detail: `${refusing} of ${aliases.length} alias${aliases.length === 1 ? '' : 'es'} refuse${refusing === 1 ? 's' : ''} requests.` };
  }

  /** The runtime's resource-based policy, or undefined when it has none. Confirms the runtime exists first-hand. */
  private async policy(ref: AgentRef): Promise<PolicyDocument | undefined> {
    const client = this.clients.agentCore(ref.region);
    let text: string | undefined;
    try {
      text = (await client.send(new GetResourcePolicyCommand({ resourceArn: ref.arn }))).policy as string | undefined;
    } catch (e) {
      if (!isNotFound(e)) throw e;
      // "Not found" is what AWS says both for a runtime with no policy and for no runtime: ask which.
      await client.send(new GetAgentRuntimeCommand({ agentRuntimeId: ref.resourceId }));
      return undefined;
    }
    if (!text || !text.trim()) return undefined;
    let doc: unknown;
    try {
      doc = JSON.parse(text);
    } catch {
      throw new AgentConnectorError('invalid', 'the runtime’s existing policy could not be read, so nothing was changed');
    }
    const statement = (doc as { Statement?: unknown })?.Statement;
    if (!doc || typeof doc !== 'object' || statement === undefined) throw new AgentConnectorError('invalid', 'the runtime’s existing policy could not be read, so nothing was changed');
    // IAM allows a single statement written without the list around it.
    return { ...(doc as Record<string, unknown>), Statement: Array.isArray(statement) ? statement : [statement] } as PolicyDocument;
  }

  private static ours(s: Record<string, unknown>): boolean {
    return s.Sid === AGENT_SWITCH_OFF_SID;
  }
  private policyReading(doc: PolicyDocument | undefined): AgentReading {
    const mine = doc?.Statement.find(AwsAgentConnector.ours);
    const denies = mine?.Effect === 'Deny' && [mine.Action].flat().includes('bedrock-agentcore:InvokeAgentRuntime');
    return denies ? { state: 'off', detail: 'Its resource-based policy denies every request to it.' } : { state: 'on', detail: 'Its resource-based policy does not hold the switch-off statement.' };
  }

  async readState(ref: AgentRef): Promise<AgentReading> {
    this.check(ref);
    try {
      return ref.kind === 'bedrock-agent' ? this.aliasReading(await this.aliases(ref.region, ref.resourceId)) : this.policyReading(await this.policy(ref));
    } catch (e) {
      throw asConnectorError(e);
    }
  }

  // ---------------- switching ----------------

  private writable(ref: AgentRef): void {
    this.check(ref);
    if (this.mode !== 'full') throw new AgentConnectorError('read_only', 'this installation only reads from AWS');
  }

  /** Sets one alias's invocation state, sending back its name, description and routing unchanged. */
  private async setAlias(ref: AgentRef, aliasId: string, state: 'ACCEPT_INVOCATIONS' | 'REJECT_INVOCATIONS'): Promise<void> {
    const client = this.clients.bedrockAgent(ref.region);
    const current = (await client.send(new GetAgentAliasCommand({ agentId: ref.resourceId, agentAliasId: aliasId }))).agentAlias as Record<string, any> | undefined;
    if (!current?.agentAliasName) throw new AgentConnectorError('not_found', 'AWS no longer lists this alias');
    const routing = (current.routingConfiguration as Array<Record<string, unknown>> | undefined) ?? [];
    await client.send(
      new UpdateAgentAliasCommand({
        agentId: ref.resourceId,
        agentAliasId: aliasId,
        agentAliasName: current.agentAliasName,
        ...(current.description ? { description: current.description } : {}),
        ...(routing.length > 0 ? { routingConfiguration: routing.map((r) => ({ ...(r.agentVersion ? { agentVersion: r.agentVersion as string } : {}), ...(r.provisionedThroughput ? { provisionedThroughput: r.provisionedThroughput as string } : {}) })) } : {}),
        aliasInvocationState: state,
      }),
    );
  }

  async switchOff(ref: AgentRef): Promise<AgentSwitchResult> {
    this.writable(ref);
    const failures: string[] = [];
    const restore: AgentRestore = {};
    try {
      if (ref.kind === 'bedrock-agent') {
        const changed: string[] = [];
        for (const alias of await this.aliases(ref.region, ref.resourceId)) {
          if (!alias.accepting) continue; // already refusing: not ours to remember, and not ours to switch back on
          try {
            await this.setAlias(ref, alias.id, 'REJECT_INVOCATIONS');
            changed.push(alias.id);
          } catch (e) {
            failures.push(`Alias ${alias.name} could not be switched off: ${describeAwsError(e)}.`);
          }
        }
        if (changed.length > 0) restore.aliasIds = changed;
        return { ...this.aliasReading(await this.aliases(ref.region, ref.resourceId)), restore, failures };
      }
      const before = await this.policy(ref);
      const next: PolicyDocument = { ...(before ?? { Version: '2012-10-17' }), Statement: [...(before?.Statement ?? []).filter((s) => !AwsAgentConnector.ours(s)), switchOffStatement(ref.arn)] };
      await this.clients.agentCore(ref.region).send(new PutResourcePolicyCommand({ resourceArn: ref.arn, policy: JSON.stringify(next) }));
      restore.statement = true;
    } catch (e) {
      throw asConnectorError(e);
    }
    // The statement is in place as far as the call went; what is reported is what AWS says when asked again.
    try {
      return { ...this.policyReading(await this.policy(ref)), restore, failures };
    } catch (e) {
      return { state: 'unknown', detail: `The policy was changed, but reading it back failed: ${describeAwsError(e)}.`, restore, failures };
    }
  }

  async switchOn(ref: AgentRef, restore?: AgentRestore): Promise<AgentSwitchResult> {
    this.writable(ref);
    const failures: string[] = [];
    try {
      if (ref.kind === 'bedrock-agent') {
        const present = new Map((await this.aliases(ref.region, ref.resourceId)).map((a) => [a.id, a]));
        for (const id of restore?.aliasIds ?? []) {
          const alias = present.get(id);
          if (!alias || alias.accepting) continue; // deleted at AWS since, or already back on
          try {
            await this.setAlias(ref, id, 'ACCEPT_INVOCATIONS');
          } catch (e) {
            failures.push(`Alias ${alias.name} could not be switched back on: ${describeAwsError(e)}.`);
          }
        }
        return { ...this.aliasReading(await this.aliases(ref.region, ref.resourceId)), failures };
      }
      const before = await this.policy(ref);
      if (before?.Statement.some(AwsAgentConnector.ours)) {
        const rest = before.Statement.filter((s) => !AwsAgentConnector.ours(s));
        const client = this.clients.agentCore(ref.region);
        // The policy is deleted only when the switch-off statement was all it held.
        if (rest.length === 0) await client.send(new DeleteResourcePolicyCommand({ resourceArn: ref.arn }));
        else await client.send(new PutResourcePolicyCommand({ resourceArn: ref.arn, policy: JSON.stringify({ ...before, Statement: rest }) }));
      }
      return { ...this.policyReading(await this.policy(ref)), failures };
    } catch (e) {
      throw asConnectorError(e);
    }
  }
}

/** Of several sets of dimensions a metric is published with, the least detailed one: adding up more than one would count twice. */
function fewestDimensions(metrics: Array<Record<string, any>>): Array<Record<string, any>> {
  if (metrics.length === 0) return [];
  const shape = (x: Record<string, any>) => ((x.Dimensions ?? []) as Array<{ Name: string }>).map((d) => d.Name).sort().join(',');
  const shapes = [...new Set(metrics.map(shape))].sort((a, b) => a.split(',').length - b.split(',').length || a.localeCompare(b));
  return metrics.filter((x) => shape(x) === shapes[0]);
}
