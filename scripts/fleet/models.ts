// SPDX-License-Identifier: Apache-2.0
// Resolves the fleet model: a preset or a Bedrock model ID → in-Region on-demand, or a SYSTEM_DEFINED inference
// profile (cross-Region inference, which needs --allow-cross-region and discloses its destination Regions).
// Uses Bedrock control-plane metadata only; never invokes a model, accepts terms or subscribes to offers.
import { GetFoundationModelCommand, GetInferenceProfileCommand, ListInferenceProfilesCommand } from '@aws-sdk/client-bedrock';
import type { Sendable } from '../lib/aws';
import { CliError } from '../lib/io';

export interface ModelPreset {
  modelId: string;
  displayName: string;
  /** `model` attribute in the AWS Price List, when the model is listed there. */
  priceListModel?: string;
  developer: string;
  originJurisdiction: string;
}

export const MODEL_PRESETS: Record<string, ModelPreset> = {
  'nova-micro': { modelId: 'amazon.nova-micro-v1:0', displayName: 'Amazon Nova Micro', priceListModel: 'Nova Micro', developer: 'Amazon', originJurisdiction: 'US' },
  'nova-lite': { modelId: 'amazon.nova-lite-v1:0', displayName: 'Amazon Nova Lite', priceListModel: 'Nova Lite', developer: 'Amazon', originJurisdiction: 'US' },
  'haiku-4.5': { modelId: 'anthropic.claude-haiku-4-5-20251001-v1:0', displayName: 'Anthropic Claude Haiku 4.5', developer: 'Anthropic', originJurisdiction: 'US' },
};

export const GEOGRAPHY_PREFIXES = ['us.', 'eu.', 'apac.', 'au.', 'jp.', 'ca.', 'in.'];

export interface ResolvedModel {
  modelId: string;
  displayName: string;
  provider: string;
  thirdParty: boolean;
  priceListModel?: string;
  developer: string;
  originJurisdiction: string;
  inferenceRegion: string;
  /** Inference profile id (e.g. us.amazon.nova-micro-v1:0) when cross-Region inference is used. */
  inferenceProfileId: string | null;
  inferenceProfileArn: string | null;
  crossRegionInference: boolean;
  crossRegionDestinations: string[];
  notes: string[];
}

export function presetFor(model: string): ModelPreset {
  return MODEL_PRESETS[model] ?? { modelId: model, displayName: model, developer: model.split('.')[0] ?? 'unknown', originJurisdiction: 'unknown' };
}

export const regionOfArn = (arn: string): string | undefined => /^arn:[a-z-]+:bedrock:([a-z0-9-]+):/.exec(arn)?.[1];

/** Destination Regions from an inference profile's foundation-model ARNs. */
export function destinationsFromModelArns(arns: string[]): string[] {
  return [...new Set(arns.map(regionOfArn).filter((r): r is string => Boolean(r)))].sort();
}

/** Picks a SYSTEM_DEFINED profile for the model: a geography profile first, then global. */
export function pickProfile(summaries: Array<{ inferenceProfileId?: string; inferenceProfileArn?: string; type?: string; status?: string; models?: Array<{ modelArn?: string }> }>, modelId: string) {
  const candidates = summaries.filter((s) => s.type !== 'APPLICATION' && s.status !== 'INACTIVE' && (s.models ?? []).some((m) => (m.modelArn ?? '').endsWith(`/${modelId}`)));
  const geo = candidates.find((s) => GEOGRAPHY_PREFIXES.some((p) => s.inferenceProfileId?.startsWith(p)));
  return geo ?? candidates.find((s) => s.inferenceProfileId?.startsWith('global.'));
}

export function thirdPartyNotes(modelId: string): string[] {
  if (modelId.startsWith('amazon.')) return [];
  const notes = [
    'Third-party model: the account must complete the provider\'s first-use steps before agents can call it.',
    'The first invocation of a Marketplace-backed model needs AWS Marketplace subscribe permissions, which agent roles do not have: invoke the model once yourself in the Bedrock console playground (same Region) before starting the fleet.',
    'This driver never accepts model terms and never subscribes to offers.',
  ];
  if (modelId.startsWith('anthropic.') && !/claude-opus-4-[7-9]|claude-opus-[5-9]/.test(modelId)) {
    notes.unshift('Anthropic models earlier than Claude Opus 4.7 need the one-time Anthropic first-time-use form (Bedrock console → Model catalog).');
  }
  return notes;
}

type ProfileSummary = Parameters<typeof pickProfile>[0][number];

async function listProfiles(bedrock: Sendable): Promise<ProfileSummary[]> {
  const out: ProfileSummary[] = [];
  let nextToken: string | undefined;
  do {
    const r = await bedrock.send(new ListInferenceProfilesCommand({ typeEquals: 'SYSTEM_DEFINED', maxResults: 100, nextToken }));
    out.push(...(r.inferenceProfileSummaries ?? []));
    nextToken = r.nextToken;
  } while (nextToken);
  return out;
}

export async function resolveModel(bedrock: Sendable, input: { model: string; region: string; account: string; partition: string; allowCrossRegion: boolean }): Promise<ResolvedModel> {
  const preset = presetFor(input.model);
  let fm;
  try {
    fm = (await bedrock.send(new GetFoundationModelCommand({ modelIdentifier: preset.modelId }))).modelDetails;
  } catch (e) {
    throw new CliError(`model ${preset.modelId} is not available in ${input.region}: ${(e as Error).name}`);
  }
  const base = {
    modelId: preset.modelId,
    displayName: preset.displayName,
    provider: fm?.providerName ?? preset.developer,
    thirdParty: !preset.modelId.startsWith('amazon.'),
    priceListModel: preset.priceListModel,
    developer: preset.developer,
    originJurisdiction: preset.originJurisdiction,
    inferenceRegion: input.region,
    notes: thirdPartyNotes(preset.modelId),
  };
  if ((fm?.inferenceTypesSupported ?? []).includes('ON_DEMAND')) {
    return { ...base, inferenceProfileId: null, inferenceProfileArn: null, crossRegionInference: false, crossRegionDestinations: [] };
  }
  const profile = pickProfile(await listProfiles(bedrock), preset.modelId);
  if (!profile?.inferenceProfileId) throw new CliError(`model ${preset.modelId} supports neither on-demand inference nor a system-defined inference profile in ${input.region}`);
  const detail = await bedrock.send(new GetInferenceProfileCommand({ inferenceProfileIdentifier: profile.inferenceProfileId }));
  const destinations = destinationsFromModelArns(((detail.models ?? []) as Array<{ modelArn?: string }>).map((m) => m.modelArn ?? ''));
  if (!input.allowCrossRegion) {
    throw new CliError(
      `model ${preset.modelId} is only available in ${input.region} through the cross-Region inference profile ${profile.inferenceProfileId}, ` +
        `which may route requests to: ${destinations.join(', ') || 'undisclosed Regions'}. Re-run with --allow-cross-region to accept this routing.`,
    );
  }
  return {
    ...base,
    inferenceProfileId: profile.inferenceProfileId,
    inferenceProfileArn: `arn:${input.partition}:bedrock:${input.region}:${input.account}:inference-profile/${profile.inferenceProfileId}`,
    crossRegionInference: true,
    crossRegionDestinations: destinations,
  };
}

/** Hosting jurisdictions from Regions (only well-known prefixes; anything else is unknown). */
export function jurisdictionsFor(regions: string[]): string[] {
  const map: Record<string, string> = { us: 'US', ca: 'CA', eu: 'EU', ap: 'unknown', sa: 'BR', me: 'unknown', af: 'ZA', il: 'IL', mx: 'MX' };
  const special: Record<string, string> = { 'ap-southeast-1': 'SG', 'ap-southeast-2': 'AU', 'ap-northeast-1': 'JP', 'ap-northeast-2': 'KR', 'ap-south-1': 'IN', 'ap-east-1': 'HK', 'eu-west-2': 'GB', 'eu-central-2': 'CH', 'eu-north-1': 'EU' };
  return [...new Set(regions.map((r) => special[r] ?? map[r.split('-')[0]!] ?? 'unknown'))].sort();
}
