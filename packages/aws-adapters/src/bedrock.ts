// SPDX-License-Identifier: Apache-2.0
/* eslint-disable @typescript-eslint/no-explicit-any -- SDK response shapes are read defensively */
// Amazon Bedrock adapters. The Converse provider is used only by the model gateway
// (the only function holding bedrock:InvokeModel). The inspector uses metadata APIs only.
import { BedrockRuntimeClient, ConverseCommand } from '@aws-sdk/client-bedrock-runtime';
import { BedrockClient, GetFoundationModelCommand, GetInferenceProfileCommand } from '@aws-sdk/client-bedrock';
import { ProviderAmbiguousError, ProviderRejectedError, type ModelCatalogueInspector, type ModelInvocation, type ModelPreflightResult, type ModelProvider, type ModelResult } from '@acp/core';

export interface SendLike {
  send(command: object, options?: { abortSignal?: AbortSignal }): Promise<Record<string, unknown>>;
}

const THROTTLED = new Set(['ThrottlingException', 'ServiceQuotaExceededException', 'TooManyRequestsException']);
const REJECTED = new Set(['ValidationException', 'AccessDeniedException', 'ResourceNotFoundException', 'ModelNotReadyException', 'UnrecognizedClientException', 'ExpiredTokenException']);

/** Classifies an SDK error: definitive rejection (reservation released) vs ambiguous (retained). */
export function classifyBedrockError(e: unknown): ProviderRejectedError | ProviderAmbiguousError {
  const err = e as { name?: string; message?: string; $metadata?: { httpStatusCode?: number } };
  const name = err?.name ?? 'Error';
  if (THROTTLED.has(name)) return new ProviderRejectedError(name, true);
  if (REJECTED.has(name)) return new ProviderRejectedError(name, false);
  const status = err?.$metadata?.httpStatusCode;
  if (typeof status === 'number' && status >= 400 && status < 500 && name !== 'ModelErrorException' && name !== 'ModelTimeoutException') {
    return new ProviderRejectedError(name, status === 429);
  }
  return new ProviderAmbiguousError(name);
}

export class BedrockConverseProvider implements ModelProvider {
  readonly name = 'aws-bedrock' as const;
  private readonly client: SendLike;
  /** API Gateway HTTP API integrations time out at 30s; keep inference below that. */
  constructor(client?: SendLike, private readonly maxTimeoutMs = 25_000) {
    this.client = client ?? (new BedrockRuntimeClient({ maxAttempts: 1 }) as unknown as SendLike);
  }

  async invoke(req: ModelInvocation): Promise<ModelResult> {
    const controller = new AbortController();
    const timeout = Math.min(req.timeoutMs, this.maxTimeoutMs);
    const timer = setTimeout(() => controller.abort(), timeout);
    const started = Date.now();
    let out: Record<string, any>;
    try {
      const inferenceConfig: Record<string, unknown> = { maxTokens: req.maxOutputTokens };
      if (req.temperature !== undefined) inferenceConfig.temperature = req.temperature;
      if (req.topP !== undefined) inferenceConfig.topP = req.topP;
      if (req.stopSequences?.length) inferenceConfig.stopSequences = req.stopSequences;
      out = (await this.client.send(
        new ConverseCommand({
          modelId: req.inferenceProfileArn ?? req.modelId,
          messages: req.messages.map((m) => ({ role: m.role, content: m.content.map((c) => ({ text: c.text })) })),
          ...(req.system?.length ? { system: req.system.map((s) => ({ text: s.text })) } : {}),
          inferenceConfig,
        }),
        { abortSignal: controller.signal },
      )) as Record<string, any>;
    } catch (e) {
      if (controller.signal.aborted) throw new ProviderAmbiguousError(`timeout after ${timeout}ms`);
      throw classifyBedrockError(e);
    } finally {
      clearTimeout(timer);
    }
    const content = (out.output?.message?.content ?? []) as Array<{ text?: string }>;
    const usage = (out.usage ?? {}) as Record<string, number | undefined>;
    const nonneg = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0);
    return {
      outputText: content.map((c) => c.text ?? '').join(''),
      stopReason: String(out.stopReason ?? 'unknown'),
      usage: {
        inputTokens: nonneg(usage.inputTokens),
        outputTokens: nonneg(usage.outputTokens),
        cacheReadTokens: nonneg(usage.cacheReadInputTokens),
        cacheWriteTokens: nonneg(usage.cacheWriteInputTokens),
      },
      latencyMs: nonneg(out.metrics?.latencyMs) || Date.now() - started,
      providerRequestId: out.$metadata?.requestId,
      effectiveModelId: req.inferenceProfileArn ?? req.modelId,
    };
  }
}

const PROFILE_ID = /^(us|eu|apac|us-gov|global|ca|jp|au)\./;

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
