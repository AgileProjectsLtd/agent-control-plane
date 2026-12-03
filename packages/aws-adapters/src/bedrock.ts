// SPDX-License-Identifier: Apache-2.0
/* eslint-disable @typescript-eslint/no-explicit-any -- SDK response shapes are read defensively */
// Amazon Bedrock adapters. ACP never invokes a model: these use metadata APIs only (model preflight and the
// account's model invocation logging configuration).
import { BedrockClient, GetFoundationModelCommand, GetInferenceProfileCommand, GetModelInvocationLoggingConfigurationCommand } from '@aws-sdk/client-bedrock';
import type { BedrockLoggingInspector, BedrockLoggingStatus, ModelCatalogueInspector, ModelPreflightResult } from '@acp/core';

export interface SendLike {
  send(command: object, options?: { abortSignal?: AbortSignal }): Promise<Record<string, unknown>>;
}

/**
 * Reads the region's model invocation logging configuration and checks it delivers metadata-only records to this
 * installation's log bucket (the reconciler's input). Never changes it: enabling logging is an explicit operator
 * step (`pnpm ac bedrock-logging --enable`), because the setting is account-wide.
 */
export class BedrockLoggingConfigInspector implements BedrockLoggingInspector {
  constructor(private readonly logBucket: string, private readonly client: SendLike = new BedrockClient({}) as unknown as SendLike) {}

  async status(): Promise<BedrockLoggingStatus> {
    try {
      const out = (await this.client.send(new GetModelInvocationLoggingConfigurationCommand({}))) as Record<string, any>;
      return evaluateLoggingConfig(out.loggingConfig, this.logBucket);
    } catch (e) {
      return { enabled: false, deliveredToAcp: false, contentDelivery: false, detail: `could not read logging configuration: ${(e as Error).name}`, simulated: false };
    }
  }
}

/** Pure evaluation of a LoggingConfig (exported for tests and the CLI). */
export function evaluateLoggingConfig(cfg: Record<string, any> | undefined, logBucket: string): BedrockLoggingStatus {
  if (!cfg) return { enabled: false, deliveredToAcp: false, contentDelivery: false, detail: 'model invocation logging is not enabled in this region', simulated: false };
  const bucket = cfg.s3Config?.bucketName as string | undefined;
  const deliveredToAcp = bucket === logBucket;
  const contentDelivery = Boolean(cfg.textDataDeliveryEnabled || cfg.imageDataDeliveryEnabled || cfg.embeddingDataDeliveryEnabled || cfg.videoDataDeliveryEnabled);
  const problems = [!deliveredToAcp ? `logs go to ${bucket ? `s3://${bucket}` : 'no S3 bucket'}, not s3://${logBucket}` : '', contentDelivery ? 'prompt or response content is delivered (ACP expects metadata only)' : ''].filter(Boolean);
  return { enabled: true, deliveredToAcp, contentDelivery, detail: problems.length ? problems.join('; ') : `metadata-only logs delivered to s3://${logBucket}`, simulated: false };
}

const PROFILE_ID = /^(us|eu|apac|us-gov|global|ca|jp|au|in)\./;

export class BedrockModelInspector implements ModelCatalogueInspector {
  constructor(private readonly clientFor: (region: string) => SendLike = (region) => new BedrockClient({ region }) as unknown as SendLike, private readonly currentRegion = process.env.AWS_REGION ?? '') {}

  async preflight(modelId: string, region: string, inferenceProfileArn?: string | null): Promise<ModelPreflightResult> {
    const checks: ModelPreflightResult['checks'] = [];
    const client = this.clientFor(region);
    checks.push({ name: 'region', ok: !this.currentRegion || region === this.currentRegion, detail: region === this.currentRegion ? `inference region ${region} matches installation` : `inference region ${region} differs from installation region ${this.currentRegion}` });
    const profileId = inferenceProfileArn ?? (PROFILE_ID.test(modelId) ? modelId : null);
    if (profileId) {
      try {
        const p = (await client.send(new GetInferenceProfileCommand({ inferenceProfileIdentifier: profileId }))) as Record<string, any>;
        checks.push({ name: 'inference-profile', ok: p.status === 'ACTIVE', detail: `profile ${String(p.inferenceProfileId ?? profileId)} status ${String(p.status)}` });
        const regions = ((p.models ?? []) as Array<{ modelArn?: string }>).map((m) => m.modelArn?.split(':')[3]).filter(Boolean);
        checks.push({ name: 'routing', ok: true, detail: `profile may route to: ${[...new Set(regions)].join(', ') || 'unknown'}` });
      } catch (e) {
        checks.push({ name: 'inference-profile', ok: false, detail: `GetInferenceProfile failed: ${(e as Error).name}` });
      }
    }
    if (!PROFILE_ID.test(modelId)) {
      try {
        const out = (await client.send(new GetFoundationModelCommand({ modelIdentifier: modelId }))) as Record<string, any>;
        const d = out.modelDetails ?? {};
        checks.push({ name: 'exists', ok: true, detail: `${String(d.modelId)} by ${String(d.providerName)}` });
        checks.push({ name: 'lifecycle', ok: d.modelLifecycle?.status === 'ACTIVE', detail: `lifecycle ${String(d.modelLifecycle?.status ?? 'unknown')}` });
        const textIn = (d.inputModalities ?? []).includes('TEXT');
        const textOut = (d.outputModalities ?? []).includes('TEXT');
        checks.push({ name: 'modality', ok: textIn && textOut, detail: `input ${(d.inputModalities ?? []).join('/')}, output ${(d.outputModalities ?? []).join('/')}` });
        const types = (d.inferenceTypesSupported ?? []) as string[];
        const invocable = types.includes('ON_DEMAND') || Boolean(profileId);
        checks.push({ name: 'invocation', ok: invocable, detail: `inference types ${types.join(', ') || 'none'}${profileId ? ' (via inference profile)' : ''}` });
        checks.push({ name: 'access', ok: true, detail: 'metadata readable; model access/EULA must be granted in the Bedrock console (not verified without inference)' });
      } catch (e) {
        checks.push({ name: 'exists', ok: false, detail: `GetFoundationModel failed: ${(e as Error).name}` });
      }
    }
    return { ok: checks.every((c) => c.ok), modelId, checks };
  }
}
