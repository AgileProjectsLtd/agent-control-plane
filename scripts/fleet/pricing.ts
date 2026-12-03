// SPDX-License-Identifier: Apache-2.0
// On-demand token prices from the public AWS Price List (AmazonBedrock offer). Parsing is pure; fetching takes an
// injectable fetch. Prices are converted from USD per 1K tokens to integer micro-USD per million tokens.
import { CliError } from '../lib/io';

export const PRICE_LIST_HOST = 'https://pricing.us-east-1.amazonaws.com';
export const PRICE_LIST_INDEX_URL = `${PRICE_LIST_HOST}/offers/v1.0/aws/AmazonBedrock/current/region_index.json`;

export interface TokenPrices {
  inputMicroUsdPerMillionTokens: number;
  outputMicroUsdPerMillionTokens: number;
  sourceUrl: string;
}

interface PriceListProduct {
  sku: string;
  attributes?: Record<string, string | undefined>;
}
interface PriceDimension {
  unit?: string;
  pricePerUnit?: Record<string, string>;
}
export interface PriceListOffer {
  products?: Record<string, PriceListProduct>;
  terms?: { OnDemand?: Record<string, Record<string, { priceDimensions?: Record<string, PriceDimension> }>> };
}

const EXCLUDED = /custom-model|batch|cache|flex|priority/i;

/** USD per 1K tokens (decimal string) → integer micro-USD per million tokens, without floating-point drift. */
export function usdPer1kToMicroUsdPerMillion(usd: string): number {
  if (!/^\d+(\.\d+)?$/.test(usd)) throw new CliError(`unexpected price format "${usd}"`);
  const [whole, frac = ''] = usd.split('.');
  // micro-USD per 1M tokens = USD per 1K × 1e3 (tokens) × 1e6 (micro) = USD × 1e9.
  const digits = `${whole}${frac.padEnd(9, '0').slice(0, 9)}`;
  if (frac.length > 9 && /[1-9]/.test(frac.slice(9))) throw new CliError(`price ${usd} is finer than 1 micro-USD per million tokens`);
  return Number(BigInt(digits));
}

function onDemandUsd(offer: PriceListOffer, sku: string): string | undefined {
  for (const term of Object.values(offer.terms?.OnDemand?.[sku] ?? {})) {
    for (const d of Object.values(term.priceDimensions ?? {})) {
      if (d.unit === '1K tokens' && d.pricePerUnit?.USD !== undefined) return d.pricePerUnit.USD;
    }
  }
  return undefined;
}

/** Finds the standard on-demand input/output token prices for a price-list model name (e.g. "Nova Micro"). */
export function findTokenPrices(offer: PriceListOffer, priceListModel: string, sourceUrl: string): TokenPrices | null {
  const found: { input?: string; output?: string } = {};
  for (const p of Object.values(offer.products ?? {})) {
    const a = p.attributes ?? {};
    if (a.model !== priceListModel) continue;
    const usage = a.usagetype ?? '';
    if (EXCLUDED.test(usage)) continue;
    const kind = usage.endsWith('-input-tokens') ? 'input' : usage.endsWith('-output-tokens') ? 'output' : undefined;
    if (!kind) continue;
    const usd = onDemandUsd(offer, p.sku);
    if (usd === undefined) continue;
    if (found[kind] !== undefined && found[kind] !== usd) throw new CliError(`ambiguous ${kind} price for "${priceListModel}" in the price list (${found[kind]} and ${usd})`);
    found[kind] = usd;
  }
  if (found.input === undefined || found.output === undefined) return null;
  return { inputMicroUsdPerMillionTokens: usdPer1kToMicroUsdPerMillion(found.input), outputMicroUsdPerMillionTokens: usdPer1kToMicroUsdPerMillion(found.output), sourceUrl };
}

export type JsonFetch = (url: string) => Promise<unknown>;

export const httpsJson: JsonFetch = async (url) => {
  const r = await fetch(url);
  if (!r.ok) throw new CliError(`price list request failed: ${r.status} ${url}`);
  return r.json();
};

/** Reads the region's current AmazonBedrock offer and returns the token prices, or null when not listed. */
export async function fetchTokenPrices(region: string, priceListModel: string, get: JsonFetch = httpsJson): Promise<TokenPrices | null> {
  const index = (await get(PRICE_LIST_INDEX_URL)) as { regions?: Record<string, { currentVersionUrl?: string }> };
  const path = index.regions?.[region]?.currentVersionUrl;
  if (!path || !path.startsWith('/offers/')) return null;
  const url = `${PRICE_LIST_HOST}${path}`;
  return findTokenPrices((await get(url)) as PriceListOffer, priceListModel, url);
}
