// SPDX-License-Identifier: Apache-2.0
// The estimate of what an agent cost at AWS: usage from CloudWatch multiplied by AWS's public list prices.
//
// Nothing here reaches AWS. CloudWatch and GetAgentRuntime are answered by a small in-memory account. The price
// list is answered from test/fixtures/aws-price-list.json: trimmed, unchanged copies of entries from AWS's public
// price list (https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/<ServiceCode>/current/<region>/index.json,
// us-east-1 and ap-southeast-1, downloaded 5 December 2026), in the shape pricing:GetProducts returns them. The
// figures in these tests are therefore real list prices of that day, and nothing more: what these tests cannot
// show is that AWS publishes the metrics its documentation describes. See docs/overview.md#status.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it } from 'vitest';
import type { AgentRef } from '@acp/core';
import { AwsAgentConnector, RemoteAgentConnector, modelNameKey, parsePriceItem, runAgentsRequest, runtimePrice, runtimeRateOf, tokenPrice, type AwsAgentClients, type AwsClientLike, type PriceEntry } from '../src/index';

const ACCOUNT = '123456789012';
const REGION = 'us-east-1';
const ITEMS = (JSON.parse(readFileSync(fileURLToPath(new URL('./fixtures/aws-price-list.json', import.meta.url)), 'utf8')) as { items: Array<Record<string, any>> }).items;
const entriesFor = (region: string): PriceEntry[] => ITEMS.filter((i) => i.product.attributes.regionCode === region).map((i) => parsePriceItem(JSON.stringify(i))!);
const awsError = (name: string, message = name) => Object.assign(new Error(message), { name });

interface FakeMetric {
  Namespace: string;
  MetricName: string;
  Dimensions: Array<{ Name: string; Value: string }>;
  /** The daily sums CloudWatch would return, by month. */
  values: Record<string, number[]>;
}

class FakeAws implements AwsAgentClients {
  metrics: FakeMetric[] = [];
  runtimes: Record<string, Record<string, any>> = {};
  sent: Array<{ command: string; region: string; input: Record<string, any> }> = [];
  fail: Array<{ command: string; error: Error }> = [];
  pricePageSize = 100;
  private client(region: string): AwsClientLike {
    return {
      send: async (command: object) => {
        const name = command.constructor.name;
        const input = (command as { input: Record<string, any> }).input;
        this.sent.push({ command: name, region, input: structuredClone(input) });
        const failure = this.fail.find((f) => f.command === name);
        if (failure) throw failure.error;
        switch (name) {
          case 'ListMetricsCommand': {
            const wanted = (input.Dimensions ?? []) as Array<{ Name: string; Value?: string }>;
            return {
              Metrics: this.metrics
                .filter((m) => m.Namespace === input.Namespace && (!input.MetricName || m.MetricName === input.MetricName) && wanted.every((d) => m.Dimensions.some((x) => x.Name === d.Name && (d.Value === undefined || x.Value === d.Value))))
                .map(({ Namespace, MetricName, Dimensions }) => ({ Namespace, MetricName, Dimensions })),
            };
          }
          case 'GetMetricDataCommand': {
            const month = (input.StartTime as Date).toISOString().slice(0, 7);
            return {
              MetricDataResults: (input.MetricDataQueries as Array<Record<string, any>>).map((q) => {
                const dims = JSON.stringify(q.MetricStat.Metric.Dimensions);
                const m = this.metrics.find((x) => x.Namespace === q.MetricStat.Metric.Namespace && x.MetricName === q.MetricStat.Metric.MetricName && JSON.stringify(x.Dimensions) === dims);
                return { Id: q.Id, Values: m?.values[month] ?? [] };
              }),
            };
          }
          case 'GetAgentRuntimeCommand': {
            const r = this.runtimes[input.agentRuntimeId];
            if (!r) throw awsError('ResourceNotFoundException', 'no such runtime');
            return { agentRuntimeId: input.agentRuntimeId, ...r };
          }
          case 'GetProductsCommand': {
            // Like the real API: only products of that service whose attributes equal every filter, a page at a time.
            const all = ITEMS.filter((i) => i.serviceCode === input.ServiceCode && ((input.Filters ?? []) as Array<Record<string, string>>).every((f) => f.Type === 'TERM_MATCH' && i.product.attributes[f.Field!] === f.Value));
            const from = input.NextToken ? Number(input.NextToken) : 0;
            const to = from + Math.min(this.pricePageSize, input.MaxResults ?? 100);
            return { FormatVersion: 'aws_v1', PriceList: all.slice(from, to).map((i) => JSON.stringify(i)), ...(to < all.length ? { NextToken: String(to) } : {}) };
          }
          default:
            throw new Error(`the fake account does not answer ${name}`);
        }
      },
    };
  }
  bedrockAgent = (region: string) => this.client(region);
  agentCore = (region: string) => this.client(region);
  cloudWatch = (region: string) => this.client(region);
  pricing = () => this.client('price-list');
  commands(name: string) {
    return this.sent.filter((s) => s.command === name);
  }
}

const agentRef = (resourceId: string, region = REGION): AgentRef => ({ kind: 'bedrock-agent', region, resourceId, arn: `arn:aws:bedrock:${region}:${ACCOUNT}:agent/${resourceId}` });
const runtimeRef = (resourceId: string, region = REGION): AgentRef => ({ kind: 'agentcore-runtime', region, resourceId, arn: `arn:aws:bedrock-agentcore:${region}:${ACCOUNT}:runtime/${resourceId}` });
const agent = agentRef('AGENT00001');
const runtime = runtimeRef('enquiries-Ab12Cd34Ef');
const NOVA = 'amazon.nova-micro-v1:0';
const LLAMA = 'meta.llama3-3-70b-instruct-v1:0';
const tokens = (metric: string, aliasId: string, model: string, values: Record<string, number[]>, agentId = 'AGENT00001', region = REGION): FakeMetric => ({
  Namespace: 'AWS/Bedrock/Agents',
  MetricName: metric,
  Dimensions: [{ Name: 'Operation', Value: 'InvokeAgent' }, { Name: 'AgentAliasArn', Value: `arn:aws:bedrock:${region}:${ACCOUNT}:agent-alias/${agentId}/${aliasId}` }, { Name: 'ModelId', Value: model }],
  values,
});
const compute = (metric: 'CPUUsed-vCPUHours' | 'MemoryUsed-GBHours', arn: string, values: Record<string, number[]>, extra: Array<[string, string]> = []): FakeMetric => ({
  Namespace: 'AWS/Bedrock-AgentCore',
  MetricName: metric,
  Dimensions: [{ Name: 'Service', Value: 'AgentCore.Runtime' }, { Name: 'Resource', Value: arn }, ...extra.map(([Name, Value]) => ({ Name, Value }))],
  values,
});

let aws: FakeAws;
const connector = (over: Partial<ConstructorParameters<typeof AwsAgentConnector>[0]> = {}) => new AwsAgentConnector({ mode: 'read-only', regions: [REGION, 'ap-southeast-1'], accountId: ACCOUNT, clients: aws, now: () => new Date('2026-12-05T12:00:00Z'), ...over });
beforeEach(() => {
  aws = new FakeAws();
});

describe('reading the price list', () => {
  it('reads one on-demand price from an item, as text or already parsed', () => {
    const item = ITEMS.find((i) => i.product.attributes.usagetype === 'USE1-NovaMicro-input-tokens')!;
    const want = { serviceCode: 'AmazonBedrock', unit: '1K tokens', usd: 0.000035, attributes: expect.objectContaining({ model: 'Nova Micro', regionCode: 'us-east-1', inferenceType: 'Input tokens', feature: 'On-demand Inference' }) };
    expect(parsePriceItem(JSON.stringify(item))).toEqual(want);
    expect(parsePriceItem(item)).toEqual(want);
  });
  it('gives nothing for an item it cannot apply: unreadable, tiered, two offers, no dollar price', () => {
    const item = ITEMS[0]!;
    const [offerKey, offer] = Object.entries(item.terms.OnDemand as Record<string, any>)[0]!;
    const [rateKey, rate] = Object.entries(offer.priceDimensions as Record<string, any>)[0]!;
    const withRate = (r: Record<string, any>) => ({ ...item, terms: { OnDemand: { [offerKey]: { ...offer, priceDimensions: { [rateKey]: r } } } } });
    expect(parsePriceItem('{not json')).toBeUndefined();
    expect(parsePriceItem({})).toBeUndefined();
    expect(parsePriceItem({ ...item, terms: {} })).toBeUndefined();
    expect(parsePriceItem({ ...item, terms: { OnDemand: { a: offer, b: offer } } })).toBeUndefined();
    expect(parsePriceItem(withRate({ ...rate, endRange: '5000' }))).toBeUndefined();
    expect(parsePriceItem(withRate({ ...rate, beginRange: '5000' }))).toBeUndefined();
    expect(parsePriceItem(withRate({ ...rate, pricePerUnit: { CNY: '1' } }))).toBeUndefined();
    expect(parsePriceItem(withRate({ ...rate, pricePerUnit: { USD: 'free' } }))).toBeUndefined();
    expect(parsePriceItem({ ...item, terms: { OnDemand: { [offerKey]: { ...offer, priceDimensions: { a: rate, b: rate } } } } })).toBeUndefined();
    expect(parsePriceItem(withRate(rate))).toBeDefined();
  });
});

describe('which price fits a model', () => {
  it('reduces a model identifier to the name the price list must use', () => {
    const cases: Array<[string, string | undefined, boolean?]> = [
      ['amazon.nova-micro-v1:0', 'novamicro'],
      ['us.amazon.nova-micro-v1:0', 'novamicro'],
      ['apac.amazon.nova-micro-v1:0', 'novamicro'],
      [`arn:aws:bedrock:us-east-1::foundation-model/amazon.nova-micro-v1:0`, 'novamicro'],
      [`arn:aws:bedrock:us-east-1:${ACCOUNT}:inference-profile/us.amazon.nova-micro-v1:0`, 'novamicro'],
      ['anthropic.claude-3-haiku-20240307-v1:0', 'claude3haiku'],
      ['anthropic.claude-3-5-sonnet-20240620-v1:0', 'claude35sonnet'],
      ['anthropic.claude-3-5-sonnet-20241022-v2:0', 'claude35sonnetv2'],
      ['global.anthropic.claude-haiku-4-5-20251001-v1:0', 'claudehaiku45', true],
      ['cohere.command-r-plus-v1:0', 'commandrplus'],
      ['meta.llama3-3-70b-instruct-v1:0', 'llama3370binstruct'],
      // An application inference profile has an opaque id: there is no name in it to look up.
      [`arn:aws:bedrock:us-east-1:${ACCOUNT}:application-inference-profile/abc123def456`, undefined],
      ['model-a', undefined],
      ['', undefined],
    ];
    for (const [id, key, global] of cases) expect(modelNameKey(id), id).toEqual(key === undefined ? undefined : { key, global: global === true });
  });

  const us = entriesFor('us-east-1');
  const price = (id: string, direction: 'input' | 'output', entries = us) => tokenPrice(entries, id, direction);
  it('prices a model whose name the price list carries exactly, at the standard on-demand rate', () => {
    // Nova Micro: $0.000035 and $0.00014 per 1,000 tokens. The batch and customised-model prices beside them are not used.
    expect(price(NOVA, 'input')).toEqual({ usdPerUnit: 3.5e-8, pricedAs: 'Nova Micro' });
    expect(price(NOVA, 'output')).toEqual({ usdPerUnit: 1.4e-7, pricedAs: 'Nova Micro' });
    expect(price('us.amazon.nova-micro-v1:0', 'input')).toEqual({ usdPerUnit: 3.5e-8, pricedAs: 'Nova Micro' });
    // Claude 3 Haiku is in two of AWS's lists, per 1,000 and per 1,000,000 tokens: one model, one price.
    expect(price('anthropic.claude-3-haiku-20240307-v1:0', 'input')).toEqual({ usdPerUnit: 2.5e-7, pricedAs: 'Claude 3 Haiku' });
    expect(price('anthropic.claude-3-haiku-20240307-v1:0', 'output')).toEqual({ usdPerUnit: 1.25e-6, pricedAs: 'Claude 3 Haiku' });
    // "v2" is part of the name; the latency-optimised price of Claude 3.5 Haiku is not the standard one.
    expect(price('anthropic.claude-3-5-sonnet-20240620-v1:0', 'input')).toEqual({ usdPerUnit: 3e-6, pricedAs: 'Claude 3.5 Sonnet' });
    expect(price('anthropic.claude-3-5-sonnet-20241022-v2:0', 'output')).toEqual({ usdPerUnit: 1.5e-5, pricedAs: 'Claude 3.5 Sonnet v2' });
    expect(price('anthropic.claude-3-5-haiku-20241022-v1:0', 'input')).toEqual({ usdPerUnit: 8e-7, pricedAs: 'Claude 3.5 Haiku' });
    expect(price('cohere.command-r-v1:0', 'input')).toEqual({ usdPerUnit: 5e-7, pricedAs: 'Command R' });
  });
  it('a model called through a global inference profile has its own price; within the region, the regional one', () => {
    expect(price('anthropic.claude-haiku-4-5-20251001-v1:0', 'input')).toEqual({ usdPerUnit: 1.1e-6, pricedAs: 'Claude Haiku 4.5' });
    expect(price('us.anthropic.claude-haiku-4-5-20251001-v1:0', 'output')).toEqual({ usdPerUnit: 5.5e-6, pricedAs: 'Claude Haiku 4.5' });
    expect(price('global.anthropic.claude-haiku-4-5-20251001-v1:0', 'input')).toEqual({ usdPerUnit: 1e-6, pricedAs: 'Claude Haiku 4.5' });
    expect(price('global.anthropic.claude-haiku-4-5-20251001-v1:0', 'output')).toEqual({ usdPerUnit: 5e-6, pricedAs: 'Claude Haiku 4.5' });
    // The newer naming of the same thing, with long-context prices beside it that are never used.
    expect(price('anthropic.claude-haiku-5-5-20260801-v1:0', 'input')).toEqual({ usdPerUnit: 1.1e-7, pricedAs: 'Claude Haiku 5.5' });
    expect(price('global.anthropic.claude-haiku-5-5-20260801-v1:0', 'output')).toEqual({ usdPerUnit: 5e-7, pricedAs: 'Claude Haiku 5.5' });
    // In ap-southeast-1 AWS lists only a global price for Claude Haiku 4.5, so a call within the region is not priced.
    const ap = entriesFor('ap-southeast-1');
    expect(price('global.anthropic.claude-haiku-4-5-20251001-v1:0', 'input', ap)).toEqual({ usdPerUnit: 1e-6, pricedAs: 'Claude Haiku 4.5' });
    expect(price('apac.anthropic.claude-haiku-4-5-20251001-v1:0', 'input', ap)).toEqual({ unpriced: expect.stringMatching(/^price not found/) });
    expect(price(NOVA, 'input', ap)).toEqual({ usdPerUnit: 4.7e-8, pricedAs: 'Nova Micro' });
  });
  it('does not guess: a name that is not exactly the price list’s, or that has two prices, is not priced', () => {
    const none = { unpriced: expect.stringMatching(/^price not found: AWS’s price list has no standard on-demand price under this model’s name$/) };
    // The price list says "Llama 3.3 70B", "Nova 2.0 Lite" and "Command R+"; the identifiers say otherwise.
    expect(price(LLAMA, 'input')).toEqual(none);
    expect(price('amazon.nova-2-lite-v1:0', 'input')).toEqual(none);
    expect(price('cohere.command-r-plus-v1:0', 'output')).toEqual(none);
    expect(price('anthropic.claude-v2:1', 'input')).toEqual(none);
    expect(price('amazon.nova-pro-v1:0', 'input')).toEqual(none); // not in this trimmed list at all
    // AWS lists Claude 2.0 twice at different prices: there is no telling which applies.
    expect(price('anthropic.claude-2.0', 'input')).toEqual({ unpriced: expect.stringMatching(/more than one price/) });
    expect(price('model-a', 'input')).toEqual({ unpriced: expect.stringMatching(/^price not found/) });
    // Only standard on-demand prices: with those taken away, the batch and flex prices left are never used.
    const others = us.filter((e) => e.attributes.feature !== 'On-demand Inference' || e.attributes.inferenceType !== 'Input tokens');
    expect(price(NOVA, 'input', others)).toEqual(none);
  });
});

describe('which rate fits an AgentCore runtime', () => {
  it('chooses by platform version and processor type, and refuses what the usage figures cannot price', () => {
    expect(runtimeRateOf({})).toEqual({ rate: '' });
    expect(runtimeRateOf({ platformVersion: 'V1' })).toEqual({ rate: '' });
    expect(runtimeRateOf({ platformVersion: 'V2' })).toEqual({ rate: '-v2' });
    expect(runtimeRateOf({ platformVersion: 'V2', cpuConfigurations: [{ architecture: 'ARM64' }] })).toEqual({ rate: '-v2' });
    expect(runtimeRateOf({ platformVersion: 'V2', cpuConfigurations: [{ architecture: 'X86_64' }] })).toEqual({ rate: '-v2-x86' });
    for (const unknown of [{ platformVersion: 'V3' }, { platformVersion: 'V1', cpuConfigurations: [{ architecture: 'X86_64' }] }, { platformVersion: 'V2', cpuConfigurations: [{ architecture: 'RISCV' }] }, { platformVersion: 'V2', resourceConfigurations: [{ minimumMemoryInMiB: 2048 }] }, { capacityProviderConfiguration: { capacityProviderArn: 'arn:aws:bedrock-agentcore:us-east-1:123456789012:capacity-provider/x' } }])
      expect(runtimeRateOf(unknown), JSON.stringify(unknown)).toEqual({ unpriced: expect.stringMatching(/^price not found/) });
  });
  it('reads the consumption rates, never the reserved ones or another AgentCore service’s', () => {
    const us = entriesFor('us-east-1');
    expect(runtimePrice(us, 'vCPU', '')).toEqual({ usdPerUnit: 0.0895, pricedAs: 'Runtime:Consumption-based:vCPU' });
    expect(runtimePrice(us, 'Memory', '')).toEqual({ usdPerUnit: 0.00945, pricedAs: 'Runtime:Consumption-based:Memory' });
    expect(runtimePrice(us, 'vCPU', '-v2')).toEqual({ usdPerUnit: 0.1276, pricedAs: 'Runtime:Consumption-based:vCPU-v2' });
    expect(runtimePrice(us, 'Memory', '-v2')).toEqual({ usdPerUnit: 0.0169, pricedAs: 'Runtime:Consumption-based:Memory-v2' });
    expect(runtimePrice(us, 'vCPU', '-v2-x86')).toEqual({ usdPerUnit: 0.1505, pricedAs: 'Runtime:Consumption-based:vCPU-v2-x86' });
    expect(runtimePrice(us, 'Memory', '-v2-x86')).toEqual({ usdPerUnit: 0.0199, pricedAs: 'Runtime:Consumption-based:Memory-v2-x86' });
    expect(runtimePrice(entriesFor('ap-southeast-1'), 'vCPU', '-v2')).toEqual({ usdPerUnit: 0.1276, pricedAs: 'Runtime:Consumption-based:vCPU-v2' });
    expect(runtimePrice([], 'vCPU', '')).toEqual({ unpriced: expect.stringMatching(/^price not found/) });
    expect(runtimePrice([...us, { ...us.find((e) => e.attributes.usagetype === 'USE1-Runtime:Consumption-based:vCPU')!, usd: 1 }], 'vCPU', '')).toEqual({ unpriced: expect.stringMatching(/more than one price/) });
  });
});

describe('an estimate for a Bedrock agent: model tokens times the price of a token', () => {
  beforeEach(() => {
    aws.metrics = [
      tokens('InputTokenCount', 'LIVE000001', NOVA, { '2026-11': [600_000, 400_000], '2026-12': [50_000] }),
      tokens('InputTokenCount', 'TSTALIASID', NOVA, { '2026-11': [200_000] }),
      tokens('OutputTokenCount', 'LIVE000001', NOVA, { '2026-11': [300_000], '2026-12': [10_000] }),
      tokens('InputTokenCount', 'LIVE000001', LLAMA, { '2026-11': [5_000] }),
      // Another agent whose id begins the same way, and a count that is not tokens: neither is this agent's cost.
      tokens('InputTokenCount', 'LIVE', NOVA, { '2026-11': [9_000_000] }, 'AGENT00001X'),
      tokens('InvocationCount', 'LIVE000001', NOVA, { '2026-11': [42] }),
    ];
  });

  it('adds up tokens per model across aliases, prices what has a price, and shows the rest as usage', async () => {
    const [reading] = await connector().readCost([agent], ['2026-11', '2026-12']);
    expect(reading).toEqual({
      arn: agent.arn,
      months: [
        {
          month: '2026-11',
          known: true,
          lines: [
            { unit: 'input-tokens', model: NOVA, quantity: 1_200_000, usdMicros: 42_000, pricedAs: 'Nova Micro' },
            { unit: 'input-tokens', model: LLAMA, quantity: 5_000, unpriced: expect.stringMatching(/^price not found/) },
            { unit: 'output-tokens', model: NOVA, quantity: 300_000, usdMicros: 42_000, pricedAs: 'Nova Micro' },
          ],
          usdMicros: 84_000,
          incomplete: true,
        },
        {
          month: '2026-12',
          known: true,
          lines: [
            { unit: 'input-tokens', model: NOVA, quantity: 50_000, usdMicros: 1_750, pricedAs: 'Nova Micro' },
            { unit: 'output-tokens', model: NOVA, quantity: 10_000, usdMicros: 1_400, pricedAs: 'Nova Micro' },
          ],
          usdMicros: 3_150,
          incomplete: false,
        },
      ],
    });
  });

  it('asks CloudWatch for sums over each month, and the price list for this region’s token prices once', async () => {
    aws.pricePageSize = 5;
    await connector().readCost([agent], ['2026-11', '2026-12']);
    expect(aws.commands('ListMetricsCommand').map((c) => c.input)).toEqual([{ Namespace: 'AWS/Bedrock/Agents', Dimensions: [{ Name: 'AgentAliasArn' }] }]);
    const data = aws.commands('GetMetricDataCommand');
    expect(data.map((c) => [c.region, c.input.StartTime, c.input.EndTime])).toEqual([
      [REGION, new Date('2026-11-01T00:00:00Z'), new Date('2026-12-01T00:00:00Z')],
      [REGION, new Date('2026-12-01T00:00:00Z'), new Date('2026-12-05T12:00:00Z')],
    ]);
    expect(data.flatMap((c) => c.input.MetricDataQueries as any[]).every((q) => q.MetricStat.Stat === 'Sum' && q.MetricStat.Period === 86400 && /^(Input|Output)TokenCount$/.test(q.MetricStat.Metric.MetricName))).toBe(true);
    const asked = aws.commands('GetProductsCommand');
    expect(asked.every((c) => c.region === 'price-list' && c.input.FormatVersion === 'aws_v1')).toBe(true);
    // Four lists (two services, tokens in and out), each read to its last page and no further.
    expect([...new Set(asked.map((c) => `${c.input.ServiceCode} ${JSON.stringify(c.input.Filters)}`))].sort()).toEqual(
      ['AmazonBedrock', 'AmazonBedrockFoundationModels'].flatMap((code) => ['Input tokens', 'Output tokens'].map((t) => `${code} ${JSON.stringify([{ Type: 'TERM_MATCH', Field: 'regionCode', Value: REGION }, { Type: 'TERM_MATCH', Field: 'inferenceType', Value: t }])}`)).sort(),
    );
    expect(asked.filter((c) => c.input.NextToken === undefined)).toHaveLength(4);
    expect(asked.length).toBeGreaterThan(4);
    // Nothing else was sent anywhere: no agent, runtime or model was touched, and no billing data was asked for.
    expect([...new Set(aws.sent.map((s) => s.command))].sort()).toEqual(['GetMetricDataCommand', 'GetProductsCommand', 'ListMetricsCommand']);
  });

  it('matches the output metric whichever way AWS spells its first letter, and does not count a metric twice', async () => {
    aws.metrics = [
      tokens('InputTokenCount', 'LIVE000001', NOVA, { '2026-11': [1000] }),
      tokens('outputTokenCount', 'LIVE000001', NOVA, { '2026-11': [2000] }),
      // The same tokens published again with one more dimension must not be added a second time.
      { ...tokens('InputTokenCount', 'LIVE000001', NOVA, { '2026-11': [1000] }), Dimensions: [...tokens('InputTokenCount', 'LIVE000001', NOVA, {}).Dimensions, { Name: 'Extra', Value: 'x' }] },
    ];
    const [reading] = await connector().readCost([agent], ['2026-11']);
    expect(reading!.months[0]!.lines.map((l) => [l.unit, l.quantity])).toEqual([['input-tokens', 1000], ['output-tokens', 2000]]);
  });

  it('says "not known" when CloudWatch lists no token metric, zero when it lists one with nothing in it, and nothing for a month not begun', async () => {
    const other = agentRef('AGENT00002');
    aws.metrics = [tokens('InputTokenCount', 'LIVE000001', NOVA, {})];
    const readings = await connector().readCost([agent, other], ['2026-11', '2027-01']);
    expect(readings).toEqual([
      { arn: agent.arn, months: [{ month: '2026-11', known: true, lines: [], usdMicros: 0, incomplete: false }, { month: '2027-01', known: false, lines: [], incomplete: false }] },
      { arn: other.arn, months: [{ month: '2026-11', known: false, lines: [], incomplete: false }, { month: '2027-01', known: false, lines: [], incomplete: false }] },
    ]);
    // With nothing used there is nothing to price, so the price list is not read at all.
    expect(aws.commands('GetProductsCommand')).toEqual([]);
  });

  it('a price list that cannot be read leaves the usage standing, with that as the reason there is no figure', async () => {
    aws.fail.push({ command: 'GetProductsCommand', error: awsError('AccessDeniedException', 'not authorized to perform pricing:GetProducts') });
    const [reading] = await connector().readCost([agent], ['2026-12']);
    expect(reading!.months[0]).toEqual({
      month: '2026-12',
      known: true,
      lines: [
        { unit: 'input-tokens', model: NOVA, quantity: 50_000, unpriced: expect.stringMatching(/^price not found: AWS’s price list could not be read \(AWS refused/) },
        { unit: 'output-tokens', model: NOVA, quantity: 10_000, unpriced: expect.stringMatching(/could not be read/) },
      ],
      incomplete: true,
    });
    // Outside the standard partition the price list is not asked at all.
    aws.fail = [];
    aws.sent = [];
    const gov = connector({ partition: 'aws-us-gov', regions: ['us-gov-west-1'] });
    const ref = { kind: 'bedrock-agent' as const, region: 'us-gov-west-1', resourceId: 'AGENT00001', arn: `arn:aws-us-gov:bedrock:us-gov-west-1:${ACCOUNT}:agent/AGENT00001` };
    aws.metrics = [{ ...tokens('InputTokenCount', 'LIVE', NOVA, { '2026-12': [10] }), Dimensions: [{ Name: 'AgentAliasArn', Value: `arn:aws-us-gov:bedrock:us-gov-west-1:${ACCOUNT}:agent-alias/AGENT00001/LIVE` }, { Name: 'ModelId', Value: NOVA }] }];
    expect((await gov.readCost([ref], ['2026-12']))[0]!.months[0]!.lines).toEqual([{ unit: 'input-tokens', model: NOVA, quantity: 10, unpriced: expect.stringMatching(/standard AWS partition/) }]);
    expect(aws.commands('GetProductsCommand')).toEqual([]);
  });
});

describe('an estimate for an AgentCore runtime: compute hours times the rate for its platform', () => {
  beforeEach(() => {
    aws.runtimes = { 'enquiries-Ab12Cd34Ef': { platformVersion: 'V2', cpuConfigurations: [{ architecture: 'ARM64' }] } };
    aws.metrics = [
      compute('CPUUsed-vCPUHours', runtime.arn, { '2026-11': [4, 6.5], '2026-12': [1] }),
      compute('MemoryUsed-GBHours', runtime.arn, { '2026-11': [20.25], '2026-12': [2] }),
      // The same hours per endpoint, and another runtime's: neither is added.
      compute('CPUUsed-vCPUHours', runtime.arn, { '2026-11': [10.5] }, [['Name', 'enquiries::DEFAULT']]),
      compute('CPUUsed-vCPUHours', runtimeRef('another-Zz99Yy88Xx').arn, { '2026-11': [1000] }),
    ];
  });

  it('prices vCPU-hours and GB-hours at the consumption rate of the runtime’s platform version and processor', async () => {
    const [reading] = await connector().readCost([runtime], ['2026-11', '2026-12']);
    expect(reading!.months).toEqual([
      {
        month: '2026-11',
        known: true,
        lines: [
          { unit: 'gb-hours', quantity: 20.25, usdMicros: 342_225, pricedAs: 'Runtime:Consumption-based:Memory-v2' },
          { unit: 'vcpu-hours', quantity: 10.5, usdMicros: 1_339_800, pricedAs: 'Runtime:Consumption-based:vCPU-v2' },
        ],
        usdMicros: 1_682_025,
        incomplete: false,
      },
      { month: '2026-12', known: true, lines: [{ unit: 'gb-hours', quantity: 2, usdMicros: 33_800, pricedAs: 'Runtime:Consumption-based:Memory-v2' }, { unit: 'vcpu-hours', quantity: 1, usdMicros: 127_600, pricedAs: 'Runtime:Consumption-based:vCPU-v2' }], usdMicros: 161_400, incomplete: false },
    ]);
    expect(aws.commands('ListMetricsCommand').map((c) => c.input)).toEqual([{ Namespace: 'AWS/Bedrock-AgentCore', MetricName: 'CPUUsed-vCPUHours' }, { Namespace: 'AWS/Bedrock-AgentCore', MetricName: 'MemoryUsed-GBHours' }]);
    expect(aws.commands('GetAgentRuntimeCommand').map((c) => c.input)).toEqual([{ agentRuntimeId: 'enquiries-Ab12Cd34Ef' }]);
    // One page of AgentCore's consumption prices for the region, asked for once for both months.
    expect(aws.commands('GetProductsCommand').map((c) => [c.input.ServiceCode, c.input.Filters])).toEqual([['AmazonBedrockAgentCore', [{ Type: 'TERM_MATCH', Field: 'regionCode', Value: REGION }, { Type: 'TERM_MATCH', Field: 'type', Value: 'Consumption-based' }]]]);
    expect([...new Set(aws.sent.map((s) => s.command))].sort()).toEqual(['GetAgentRuntimeCommand', 'GetMetricDataCommand', 'GetProductsCommand', 'ListMetricsCommand']);
  });

  it('uses the rate with no suffix for platform version V1, and the x86 rate for an x86 runtime', async () => {
    aws.runtimes['enquiries-Ab12Cd34Ef'] = { platformVersion: 'V1' };
    expect((await connector().readCost([runtime], ['2026-12']))[0]!.months[0]).toMatchObject({ usdMicros: 89_500 + 18_900, lines: [{ pricedAs: 'Runtime:Consumption-based:Memory' }, { pricedAs: 'Runtime:Consumption-based:vCPU' }] });
    aws.runtimes['enquiries-Ab12Cd34Ef'] = { platformVersion: 'V2', cpuConfigurations: [{ architecture: 'X86_64' }] };
    expect((await connector().readCost([runtime], ['2026-12']))[0]!.months[0]).toMatchObject({ usdMicros: 150_500 + 39_800, incomplete: false });
  });

  it('shows hours without a figure for a runtime on reserved capacity, or whose settings cannot be read', async () => {
    aws.runtimes['enquiries-Ab12Cd34Ef'] = { platformVersion: 'V2', resourceConfigurations: [{ minimumMemoryInMiB: 4096 }] };
    const reserved = (await connector().readCost([runtime], ['2026-12']))[0]!.months[0]!;
    expect(reserved).toEqual({ month: '2026-12', known: true, lines: [{ unit: 'gb-hours', quantity: 2, unpriced: expect.stringMatching(/reserves a minimum/) }, { unit: 'vcpu-hours', quantity: 1, unpriced: expect.stringMatching(/reserves a minimum/) }], incomplete: true });
    aws.fail.push({ command: 'GetAgentRuntimeCommand', error: awsError('ThrottlingException', 'Rate exceeded') });
    const unread = (await connector().readCost([runtime], ['2026-12']))[0]!.months[0]!;
    expect(unread.usdMicros).toBeUndefined();
    expect(unread.lines.every((l) => /settings could not be read \(ThrottlingException: Rate exceeded\)/.test(l.unpriced ?? ''))).toBe(true);
  });

  it('reads each region from that region’s CloudWatch and that region’s prices', async () => {
    const ap = runtimeRef('enquiries-Ab12Cd34Ef', 'ap-southeast-1');
    const apAgent = agentRef('AGENT00001', 'ap-southeast-1');
    aws.metrics = [compute('CPUUsed-vCPUHours', ap.arn, { '2026-12': [2] }), tokens('InputTokenCount', 'LIVE', NOVA, { '2026-12': [1_000_000] }, 'AGENT00001', 'ap-southeast-1')];
    const readings = await connector().readCost([ap, apAgent], ['2026-12']);
    expect(readings.map((r) => r.months[0]!.lines)).toEqual([[{ unit: 'vcpu-hours', quantity: 2, usdMicros: 255_200, pricedAs: 'Runtime:Consumption-based:vCPU-v2' }], [{ unit: 'input-tokens', model: NOVA, quantity: 1_000_000, usdMicros: 47_000, pricedAs: 'Nova Micro' }]]);
    expect(aws.sent.filter((s) => s.command !== 'GetProductsCommand').every((s) => s.region === 'ap-southeast-1')).toBe(true);
    expect(aws.commands('GetProductsCommand').every((c) => c.input.Filters[0].Value === 'ap-southeast-1')).toBe(true);
  });
});

describe('what it refuses, and the request to the agents function', () => {
  it('refuses an agent outside the account or its regions, a month that is not one, and too many months', async () => {
    const c = connector();
    await expect(c.readCost([{ ...agent, arn: `arn:aws:bedrock:${REGION}:999999999999:agent/AGENT00001` }], ['2026-11'])).rejects.toMatchObject({ code: 'invalid' });
    await expect(c.readCost([agentRef('AGENT00001', 'eu-west-1')], ['2026-11'])).rejects.toMatchObject({ code: 'invalid' });
    for (const months of [[], ['2026-13-01'], ['2026-11', '2026-11'], ['2026-09', '2026-10', '2026-11', '2026-12']]) await expect(c.readCost([agent], months), months.join()).rejects.toMatchObject({ code: 'invalid' });
    expect(aws.sent).toEqual([]);
  });
  it('reports CloudWatch failing as a failure: without usage there is no estimate', async () => {
    aws.fail.push({ command: 'ListMetricsCommand', error: awsError('AccessDenied', 'not authorized') });
    await expect(connector().readCost([agent], ['2026-11'])).rejects.toMatchObject({ code: 'access_denied' });
  });
  it('the agents function answers {"op":"cost"} and nothing looser', async () => {
    aws.metrics = [tokens('InputTokenCount', 'LIVE000001', NOVA, { '2026-12': [1000] })];
    const c = connector();
    expect(await runAgentsRequest(c, { op: 'cost', months: ['2026-12'], agents: [agent] })).toEqual({
      ok: true,
      result: [{ arn: agent.arn, months: [{ month: '2026-12', known: true, lines: [{ unit: 'input-tokens', model: NOVA, quantity: 1000, usdMicros: 35, pricedAs: 'Nova Micro' }], usdMicros: 35, incomplete: false }] }],
    });
    for (const bad of [{ op: 'cost', agents: [agent] }, { op: 'cost', months: [], agents: [agent] }, { op: 'cost', months: ['2026-12', '2026-11', '2026-10', '2026-09'], agents: [agent] }, { op: 'cost', months: ['December'], agents: [agent] }, { op: 'cost', months: ['2026-12'] }, { op: 'cost', months: ['2026-12'], agents: [{ ...agent, kind: 'lambda' }] }])
      expect(await runAgentsRequest(c, bad), JSON.stringify(bad)).toMatchObject({ ok: false, error: { code: 'invalid' } });
  });
  it('the API’s side sends that one request to the function and returns its answer', async () => {
    aws.metrics = [tokens('InputTokenCount', 'LIVE000001', NOVA, { '2026-12': [1000] })];
    const sent: unknown[] = [];
    const lambda: AwsClientLike = {
      send: async (command: object) => {
        const request = JSON.parse(Buffer.from((command as { input: { Payload: Uint8Array } }).input.Payload).toString('utf8'));
        sent.push(request);
        return { Payload: Buffer.from(JSON.stringify(await runAgentsRequest(connector(), request))) };
      },
    };
    const remote = new RemoteAgentConnector('acp-test-agents', { mode: 'read-only', regions: [REGION] }, lambda);
    expect((await remote.readCost([agent], ['2026-11', '2026-12'])).map((r) => r.months.map((m) => [m.month, m.known, m.usdMicros]))).toEqual([[['2026-11', true, 0], ['2026-12', true, 35]]]);
    expect(sent).toEqual([{ op: 'cost', months: ['2026-11', '2026-12'], agents: [agent] }]);
  });
});
