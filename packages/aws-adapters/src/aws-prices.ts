// SPDX-License-Identifier: Apache-2.0
/* eslint-disable @typescript-eslint/no-explicit-any -- price list items are read defensively */
// AWS's public price list, read at run time with the AWS Price List Query API (pricing:GetProducts), and the
// rules that decide which entry prices which usage. No price is written in this file or anywhere in the product.
//
// The price list is "for informational purposes only" in AWS's own words, and it names models by a display name
// ("Nova Micro") while CloudWatch reports a model identifier ("amazon.nova-micro-v1:0"). AWS publishes no table
// that ties one to the other, so the rules below are deliberately narrow: a usage line is priced only when exactly
// one list price fits it, and is otherwise returned as usage with the reason there is no figure. Nothing is
// guessed, rounded to "the nearest model" or filled in from a default.
//
// This code has been run against trimmed copies of the real price list only. See docs/overview.md#status.
import { GetProductsCommand } from '@aws-sdk/client-pricing';
import type { AwsClientLike } from './aws-agents';

/** The one endpoint of the Price List Query API this product uses. It serves prices for every region. */
export const PRICE_LIST_REGION = 'us-east-1';
export const PRICE_SERVICE_CODES = { models: ['AmazonBedrock', 'AmazonBedrockFoundationModels'], agentCore: 'AmazonBedrockAgentCore' } as const;

/** One on-demand list price: a product's attributes and what one unit costs in US dollars. */
export interface PriceEntry {
  serviceCode: string;
  attributes: Record<string, string>;
  /** The unit as the price list writes it, e.g. "1K tokens" or "vCPU-Hours". */
  unit: string;
  usd: number;
}
export type PriceAnswer = { usdPerUnit: number; pricedAs: string } | { unpriced: string };

/**
 * The on-demand price in one item of a GetProducts answer (a JSON text, or the same thing already parsed). A
 * product with tiers, with more than one offer, with no US dollar price, or that cannot be read gives nothing:
 * such a price is not one this code can apply.
 */
export function parsePriceItem(item: unknown): PriceEntry | undefined {
  let v: any = item;
  if (typeof v === 'string') {
    try {
      v = JSON.parse(v);
    } catch {
      return undefined;
    }
  }
  const attributes = v?.product?.attributes;
  if (!attributes || typeof attributes !== 'object') return undefined;
  const offers = Object.values((v?.terms?.OnDemand ?? {}) as Record<string, any>);
  if (offers.length !== 1) return undefined;
  const dimensions = Object.values((offers[0]?.priceDimensions ?? {}) as Record<string, any>);
  if (dimensions.length !== 1) return undefined;
  const d = dimensions[0];
  if (String(d?.beginRange ?? '0') !== '0' || String(d?.endRange ?? 'Inf') !== 'Inf') return undefined;
  const text = d?.pricePerUnit?.USD;
  const usd = typeof text === 'string' && text.trim() !== '' ? Number(text) : NaN;
  if (!Number.isFinite(usd) || usd < 0 || typeof d?.unit !== 'string') return undefined;
  const plain: Record<string, string> = {};
  for (const [k, value] of Object.entries(attributes)) if (typeof value === 'string') plain[k] = value;
  return { serviceCode: String(v.serviceCode ?? plain.servicecode ?? ''), attributes: plain, unit: d.unit, usd };
}

/** Every product of one service that matches the filters exactly, all pages. */
export async function fetchPrices(client: AwsClientLike, serviceCode: string, filters: Record<string, string>): Promise<PriceEntry[]> {
  const out: PriceEntry[] = [];
  let next: string | undefined;
  for (let page = 0; page < 40; page++) {
    const answer = await client.send(
      new GetProductsCommand({ ServiceCode: serviceCode, FormatVersion: 'aws_v1', MaxResults: 100, NextToken: next, Filters: Object.entries(filters).map(([Field, Value]) => ({ Type: 'TERM_MATCH' as const, Field, Value })) }),
    );
    for (const item of (answer.PriceList as unknown[] | undefined) ?? []) {
      const entry = parsePriceItem(item);
      if (entry) out.push({ ...entry, serviceCode: entry.serviceCode || serviceCode });
    }
    next = answer.NextToken as string | undefined;
    if (!next) return out;
  }
  throw new Error('the price list returned more pages than this installation reads');
}

// ---------------- models ----------------

/** How many tokens, or hours, one priced unit is. Undefined: not a unit this code prices. */
const TOKENS_PER_UNIT: Record<string, number> = { '1k tokens': 1000, '1m tokens': 1_000_000 };
const letters = (s: string) => s.toLowerCase().replace(/[\s._-]/g, '');
/** The prefixes AWS puts before a model identifier for an inference profile that spans one geography. */
const GEOGRAPHIES = new Set(['us', 'us-gov', 'eu', 'apac', 'jp', 'au']);

/**
 * The name a model identifier from CloudWatch must have in the price list, reduced to letters and digits, and
 * whether it was called through a global inference profile (which has its own price).
 *
 * The rule: take the identifier (or the last part of its ARN); drop a geography or `global.` prefix; drop the
 * provider (everything up to the first dot); drop the trailing `:0`, a trailing `-v1` and an eight-digit date;
 * then compare what is left with the price list's model name, both in lower case with spaces, dots, hyphens and
 * underscores removed. `amazon.nova-micro-v1:0` gives `novamicro`, which is "Nova Micro".
 * `anthropic.claude-3-5-sonnet-20241022-v2:0` gives `claude35sonnetv2`, which is "Claude 3.5 Sonnet v2". A name
 * that does not come out equal is not priced.
 */
export function modelNameKey(modelId: string): { key: string; global: boolean } | undefined {
  let id = modelId.trim();
  if (id.startsWith('arn:')) id = id.slice(id.lastIndexOf('/') + 1);
  const first = id.split('.', 1)[0] ?? '';
  const global = first === 'global';
  if (global || GEOGRAPHIES.has(first)) id = id.slice(first.length + 1);
  const dot = id.indexOf('.');
  if (dot < 1 || dot === id.length - 1) return undefined;
  const name = id
    .slice(dot + 1)
    .toLowerCase()
    .replace(/:\d+$/, '')
    .replace(/-v1$/, '')
    .replace(/-\d{8}(?=-|$)/, '');
  const key = letters(name);
  return key && /^[a-z0-9+]+$/.test(key) ? { key, global } : undefined;
}

/** Whether a price entry is the standard on-demand price for tokens in or out, in the region or through a global profile. */
function isStandardTokenPrice(e: PriceEntry, direction: 'input' | 'output', global: boolean): boolean {
  const a = e.attributes;
  if (a.inferenceType !== (direction === 'input' ? 'Input tokens' : 'Output tokens')) return false;
  if (TOKENS_PER_UNIT[e.unit.toLowerCase()] === undefined) return false;
  const usage = a.usagetype ?? '';
  if (e.serviceCode === 'AmazonBedrock') {
    if (global) return usage.endsWith(`-${direction}-tokens-cross-region-global`);
    return a.feature === 'On-demand Inference' && a.service_tier === undefined && usage.endsWith(`-${direction}-tokens`);
  }
  if (e.serviceCode === 'AmazonBedrockFoundationModels') {
    if (a.feature !== 'On-demand Inference') return false;
    const [old, recent] = direction === 'input' ? ['InputTokenCount', 'input_tokens'] : ['OutputTokenCount', 'output_tokens'];
    return global ? usage.endsWith(`_${old}_Global-Units`) || usage.endsWith(`_${recent}_global_standard-Units`) : usage.endsWith(`_${old}-Units`) || usage.endsWith(`_${recent}_standard-Units`);
  }
  return false;
}

/**
 * The standard on-demand price of one token of a model, or why there is none. Priced only when the entries that
 * fit carry one model name and one price. Batch, flex, priority, latency-optimised, long-context, provisioned and
 * cache prices are never used: CloudWatch does not say which of them an agent's tokens were charged at.
 */
export function tokenPrice(entries: PriceEntry[], modelId: string, direction: 'input' | 'output'): PriceAnswer {
  const wanted = modelNameKey(modelId);
  if (!wanted) return { unpriced: 'price not found: the model’s identifier is not one a price can be looked up for' };
  const fits = entries.filter((e) => typeof e.attributes.model === 'string' && letters(e.attributes.model) === wanted.key && isStandardTokenPrice(e, direction, wanted.global));
  if (fits.length === 0) return { unpriced: 'price not found: AWS’s price list has no standard on-demand price under this model’s name' };
  const names = [...new Set(fits.map((e) => e.attributes.model as string))];
  const prices = [...new Set(fits.map((e) => (e.usd / TOKENS_PER_UNIT[e.unit.toLowerCase()]!).toPrecision(12)))];
  if (names.length > 1 || prices.length > 1) return { unpriced: 'price not found: AWS’s price list holds more than one price that could be this model’s' };
  return { usdPerUnit: Number(prices[0]), pricedAs: names[0]! };
}

// ---------------- AgentCore runtimes ----------------

export type RuntimeRate = '' | '-v2' | '-v2-x86';

/**
 * Which consumption rate a runtime is charged at, from what GetAgentRuntime says about it, or why none applies.
 * The price list names three: one with no suffix, `-v2` and `-v2-x86`. Platform version V2 on ARM is `-v2`, on
 * x86 `-v2-x86`; a runtime on platform version V1 (or with none reported: V1 is the default) is priced at the
 * rate with no suffix. A runtime on reserved capacity is not priced: it is charged by what is reserved, which the
 * usage figures do not show.
 */
export function runtimeRateOf(runtime: Record<string, any>): { rate: RuntimeRate } | { unpriced: string } {
  if (runtime.capacityProviderConfiguration) return { unpriced: 'price not found: this runtime runs on instances from a capacity provider, which AWS charges by the hour of each instance, not by the usage read here' };
  if (Array.isArray(runtime.resourceConfigurations) && runtime.resourceConfigurations.length > 0)
    return { unpriced: 'price not found: this runtime reserves a minimum amount of memory, which AWS charges whether or not it is used; the usage read here cannot be split between the two rates' };
  const version = runtime.platformVersion === undefined || runtime.platformVersion === null ? 'V1' : String(runtime.platformVersion).toUpperCase();
  const architectures = [...new Set(((runtime.cpuConfigurations as Array<{ architecture?: unknown }> | undefined) ?? []).map((c) => String(c?.architecture ?? '').toUpperCase()))];
  if (architectures.length > 1 || (architectures.length === 1 && architectures[0] !== 'ARM64' && architectures[0] !== 'X86_64')) return { unpriced: 'price not found: the runtime’s processor type is not one this installation knows a rate for' };
  const x86 = architectures[0] === 'X86_64';
  if (version === 'V2') return { rate: x86 ? '-v2-x86' : '-v2' };
  if (version === 'V1' && !x86) return { rate: '' };
  return { unpriced: 'price not found: the runtime’s platform version is not one this installation knows a rate for' };
}

/** The consumption price of one vCPU-hour or GB-hour of AgentCore Runtime at a rate, or why there is none. */
export function runtimePrice(entries: PriceEntry[], what: 'vCPU' | 'Memory', rate: RuntimeRate): PriceAnswer {
  const name = `Runtime:Consumption-based:${what}${rate}`;
  const unit = what === 'vCPU' ? 'vcpu-hours' : 'gb-hours';
  // The price list puts a region's short code before the name ("USE1-"); nothing else may differ.
  const fits = entries.filter((e) => e.serviceCode === PRICE_SERVICE_CODES.agentCore && e.unit.toLowerCase() === unit && ((e.attributes.usagetype ?? '') === name || (e.attributes.usagetype ?? '').endsWith(`-${name}`)));
  const prices = [...new Set(fits.map((e) => e.usd))];
  if (prices.length !== 1) return { unpriced: fits.length === 0 ? 'price not found: AWS’s price list has no such rate for this region' : 'price not found: AWS’s price list holds more than one price for this rate' };
  return { usdPerUnit: prices[0]!, pricedAs: name };
}
