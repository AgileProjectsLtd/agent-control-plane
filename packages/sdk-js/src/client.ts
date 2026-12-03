// SPDX-License-Identifier: Apache-2.0
// SigV4-signed client for the IAM-authenticated agent action plane (/agent/v1).
// The SDK never bypasses permission or budget checks: every request is authorised by ACP.
import { Sha256 } from '@aws-crypto/sha256-js';
import { HttpRequest } from '@smithy/protocol-http';
import { SignatureV4 } from '@smithy/signature-v4';
import type { AwsCredentialIdentity, AwsCredentialIdentityProvider } from '@smithy/types';
import { AcpApiError, AcpTransportError, toApiError } from './errors';
import {
  TERMINAL_ACTION_STATES,
  type ActionRecord,
  type AgentConfig,
  type ApprovalPendingResult,
  type CompleteRunInput,
  type InvokeToolInput,
  type ModelCallOutcome,
  type ModelPermit,
  type ModelPermitCallResult,
  type ModelPermitInput,
  type ModelUsageReport,
  type ModelUsageResult,
  type OutcomeInput,
  type Run,
  type TelemetryEvent,
  type ToolResult,
} from './types';

export type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<{
  status: number;
  headers?: { get(name: string): string | null } | Headers;
  text(): Promise<string>;
}>;

export interface ClientOptions {
  /** Base URL of the ACP agent API, e.g. https://abc123.execute-api.us-east-1.amazonaws.com */
  endpoint: string;
  region: string;
  /** Defaults to the AWS default credential provider chain. Never pass long-lived static keys. */
  credentials?: AwsCredentialIdentity | AwsCredentialIdentityProvider;
  fetch?: FetchLike;
  /** Per-attempt timeout (default 30s). */
  timeoutMs?: number;
  /** Retries for retryable errors (default 2, max 5). */
  maxRetries?: number;
  /** Disable SigV4 signing (only for in-process tests and the local demo harness). */
  unsigned?: boolean;
  /** Override sleep (tests). */
  sleep?: (ms: number) => Promise<void>;
  /** Random source for jitter (tests). */
  random?: () => number;
}

const KEY_RE = /^[\x21-\x7e]{1,200}$/;

function requireKey(key: unknown, op: string): string {
  if (typeof key !== 'string' || !KEY_RE.test(key)) {
    throw new TypeError(`${op} requires an idempotencyKey of 1-200 printable ASCII characters`);
  }
  return key;
}
const seg = (v: string, name: string) => {
  if (typeof v !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(v)) throw new TypeError(`invalid ${name}`);
  return encodeURIComponent(v);
};

export class AgentControlPlaneClient {
  private readonly endpoint: URL;
  private readonly fetchImpl: FetchLike;
  private readonly signer?: SignatureV4;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly random: () => number;

  constructor(protected readonly opts: ClientOptions) {
    if (!opts.endpoint) throw new TypeError('endpoint is required');
    if (!opts.region) throw new TypeError('region is required');
    this.endpoint = new URL(opts.endpoint);
    if (this.endpoint.protocol !== 'https:' && !opts.unsigned && !/^(localhost|127\.0\.0\.1)$/.test(this.endpoint.hostname)) {
      throw new TypeError('endpoint must use HTTPS');
    }
    const f = opts.fetch ?? (globalThis.fetch as unknown as FetchLike | undefined);
    if (!f) throw new TypeError('no fetch implementation available');
    this.fetchImpl = f;
    this.timeoutMs = opts.timeoutMs ?? 30_000;
    this.maxRetries = Math.max(0, Math.min(opts.maxRetries ?? 2, 5));
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.random = opts.random ?? Math.random;
    if (!opts.unsigned) {
      const credentials = opts.credentials ?? lazyDefaultProvider();
      this.signer = new SignatureV4({ credentials, region: opts.region, service: 'execute-api', sha256: Sha256 });
    }
  }

  /** Registers a reported run under the caller's verified binding. Does not start an agent. */
  async startRun(input: { idempotencyKey: string; externalRef?: string }): Promise<Run> {
    requireKey(input?.idempotencyKey, 'startRun');
    const r = await this.request<{ runId: string; agentId: string; stage: Run['stage']; releaseId: string; limits: Run['limits'] }>('POST', '/agent/v1/runs', input);
    return { id: r.data.runId, agentId: r.data.agentId, stage: r.data.stage, releaseId: r.data.releaseId, limits: r.data.limits, replayed: r.replayed };
  }

  /**
   * Asks ACP for permission to make ONE model call. ACP checks policy, the model grant and the budget and
   * reserves the worst-case cost; it never calls the model. On success, call Amazon Bedrock yourself with
   * `permit.invokeModelId`, `requestMetadata: permit.requestMetadata` and at most `permit.maxOutputTokens`
   * output tokens, then call `reportModelUsage` (or use `withModelPermit`, which does both).
   * Denials throw `PolicyDeniedError` (403) or `BudgetExceededError` (429).
   */
  async requestModelPermit(runId: string, input: ModelPermitInput): Promise<ModelPermit> {
    requireKey(input?.idempotencyKey, 'requestModelPermit');
    if (typeof input.model !== 'string' || !input.model) throw new TypeError('requestModelPermit requires a model alias');
    for (const k of ['maxInputTokens', 'maxOutputTokens'] as const) {
      if (!Number.isSafeInteger(input[k]) || input[k] < 1) throw new TypeError(`requestModelPermit requires a positive integer ${k}`);
    }
    const body = { model: input.model, maxInputTokens: input.maxInputTokens, maxOutputTokens: input.maxOutputTokens, idempotencyKey: input.idempotencyKey };
    const r = await this.request<Omit<ModelPermit, 'replayed'>>('POST', `/agent/v1/runs/${seg(runId, 'runId')}/model-permits`, body);
    return { ...r.data, replayed: r.replayed };
  }

  /**
   * Reports what happened to a permitted model call and settles its reservation at the actual cost.
   * Idempotent: reporting a permit again returns `already_settled`. Unreported permits are charged at the
   * full reserved amount when they expire. Reporting more tokens than the permit allowed trips the agent's
   * model circuit breaker.
   */
  async reportModelUsage(runId: string, permitId: string, report: ModelUsageReport): Promise<ModelUsageResult> {
    if (!report || !['succeeded', 'failed', 'not_called'].includes(report.status)) throw new TypeError('reportModelUsage requires status succeeded, failed or not_called');
    const body: Record<string, unknown> = { status: report.status };
    for (const k of ['inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens', 'latencyMs', 'providerRequestId'] as const) {
      if (report[k] !== undefined) body[k] = report[k];
    }
    const r = await this.request<ModelUsageResult>('POST', `/agent/v1/runs/${seg(runId, 'runId')}/model-permits/${seg(permitId, 'permitId')}/usage`, body, undefined, true);
    return r.data;
  }

  /**
   * Requests a permit, runs `call(permit)` (which invokes the model and returns its result plus the
   * provider-reported usage), reports `succeeded` with that usage and returns `{ permit, result, usage }`.
   * If `call` throws, reports `failed` (no tokens) and rethrows the original error.
   * If the usage report itself fails, its error is thrown; retry with the same idempotency key to replay the
   * permit and report again (an unreported permit is charged in full at expiry).
   */
  async withModelPermit<T>(runId: string, input: ModelPermitInput, call: (permit: ModelPermit) => Promise<ModelCallOutcome<T>>): Promise<ModelPermitCallResult<T>> {
    return withModelPermit(this, runId, input, call);
  }

  /**
   * Controlled tool request. When approval is required this returns
   * `{ status: 'waiting_approval', actionId, approvalId }` immediately; it never blocks
   * waiting for a human. Persist runId/actionId and resume later (see waitForAction).
   */
  async invokeTool(runId: string, toolId: string, input: InvokeToolInput): Promise<ToolResult | ApprovalPendingResult> {
    requireKey(input?.idempotencyKey, 'invokeTool');
    const r = await this.request<Omit<ToolResult, 'replayed'>>('POST', `/agent/v1/runs/${seg(runId, 'runId')}/tools/${seg(toolId, 'toolId')}`, input);
    return { ...r.data, replayed: r.replayed };
  }

  async getAction(runId: string, actionId: string): Promise<ActionRecord> {
    const r = await this.request<ActionRecord>('GET', `/agent/v1/runs/${seg(runId, 'runId')}/actions/${seg(actionId, 'actionId')}`);
    return r.data;
  }

  /**
   * Short bounded poll until an action reaches a terminal state or `maxWaitMs` elapses.
   * Not a substitute for durable resume: human approvals can take hours, so production
   * agents should persist runId/actionId, return, and call getAction from a later invocation.
   */
  async waitForAction(runId: string, actionId: string, opts: { maxWaitMs?: number; intervalMs?: number } = {}): Promise<ActionRecord> {
    const maxWait = Math.min(opts.maxWaitMs ?? 30_000, 15 * 60_000);
    const interval = Math.max(opts.intervalMs ?? 2_000, 250);
    const deadline = Date.now() + maxWait;
    for (;;) {
      const a = await this.getAction(runId, actionId);
      if (TERMINAL_ACTION_STATES.has(a.status) || Date.now() + interval > deadline) return a;
      await this.sleep(interval);
    }
  }

  async heartbeat(runId: string, events: TelemetryEvent[] = []): Promise<{ accepted: number }> {
    const r = await this.request<{ accepted: number }>('POST', `/agent/v1/runs/${seg(runId, 'runId')}/heartbeat`, { events }, undefined, true);
    return r.data;
  }

  /** Self-reported technical/functional completion. Idempotent for the same status. */
  async completeRun(runId: string, input: CompleteRunInput): Promise<Record<string, unknown>> {
    const r = await this.request<Record<string, unknown>>('POST', `/agent/v1/runs/${seg(runId, 'runId')}/complete`, input, undefined, true);
    return r.data;
  }

  /** Self-reported business outcome, idempotent on outcomeId. */
  async reportOutcome(runId: string, input: OutcomeInput): Promise<Record<string, unknown>> {
    if (typeof input?.outcomeId !== 'string') throw new TypeError('reportOutcome requires outcomeId');
    const r = await this.request<Record<string, unknown>>('POST', `/agent/v1/runs/${seg(runId, 'runId')}/outcomes`, input, undefined, true);
    return r.data;
  }

  async getConfig(): Promise<AgentConfig> {
    return (await this.request<AgentConfig>('GET', '/agent/v1/config')).data;
  }

  // ---------------- transport ----------------

  /** @internal Signed request with retry policy. */
  protected async request<T>(method: 'GET' | 'POST', path: string, body?: unknown, timeoutMs?: number, idempotentPost = false): Promise<{ data: T; replayed: boolean; status: number }> {
    // GETs are safe; POSTs are retried only when they carry an idempotency key or are idempotent by contract.
    const retryable = method === 'GET' || idempotentPost || (body !== null && typeof body === 'object' && 'idempotencyKey' in (body as object));
    const payload = body === undefined ? undefined : JSON.stringify(body);
    let attempt = 0;
    for (;;) {
      try {
        return await this.once<T>(method, path, payload, timeoutMs ?? this.timeoutMs);
      } catch (e) {
        const canRetry =
          retryable &&
          attempt < this.maxRetries &&
          ((e instanceof AcpApiError && e.retryable && e.code !== 'outcome_unknown') || (e instanceof AcpTransportError && method === 'GET'));
        if (!canRetry) throw e;
        attempt++;
        const base = Math.min(200 * 2 ** attempt, 5_000);
        await this.sleep(Math.round(base / 2 + this.random() * (base / 2)));
      }
    }
  }

  private async once<T>(method: string, path: string, payload: string | undefined, timeoutMs: number): Promise<{ data: T; replayed: boolean; status: number }> {
    const basePath = this.endpoint.pathname.replace(/\/$/, '');
    const fullPath = `${basePath}${path}`;
    const headers: Record<string, string> = { host: this.endpoint.host, accept: 'application/json' };
    if (payload !== undefined) headers['content-type'] = 'application/json';
    let signedHeaders = headers;
    if (this.signer) {
      const req = new HttpRequest({ method, protocol: this.endpoint.protocol, hostname: this.endpoint.hostname, port: this.endpoint.port ? Number(this.endpoint.port) : undefined, path: fullPath, headers, body: payload });
      const signed = await this.signer.sign(req);
      signedHeaders = signed.headers as Record<string, string>;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let res;
    try {
      res = await this.fetchImpl(`${this.endpoint.origin}${fullPath}`, { method, headers: signedHeaders, body: payload, signal: controller.signal });
    } catch (e) {
      const timedOut = controller.signal.aborted;
      throw new AcpTransportError(timedOut ? `request timed out after ${timeoutMs}ms` : `network error: ${(e as Error)?.name ?? 'unknown'}`, timedOut);
    } finally {
      clearTimeout(timer);
    }
    const text = await res.text();
    let parsed: unknown;
    try {
      parsed = text ? JSON.parse(text) : {};
    } catch {
      parsed = undefined;
    }
    if (res.status >= 400) throw toApiError(res.status, parsed);
    const env = (parsed ?? {}) as { data?: T; meta?: { replayed?: boolean } };
    return { data: env.data as T, replayed: env.meta?.replayed === true, status: res.status };
  }
}

/** The two client calls `withModelPermit` needs (lets agents test with a fake client). */
export type ModelPermitClient = Pick<AgentControlPlaneClient, 'requestModelPermit' | 'reportModelUsage'>;

/** Standalone form of `AgentControlPlaneClient.withModelPermit` for any client exposing the two permit calls. */
export async function withModelPermit<T>(client: ModelPermitClient, runId: string, input: ModelPermitInput, call: (permit: ModelPermit) => Promise<ModelCallOutcome<T>>): Promise<ModelPermitCallResult<T>> {
  const permit = await client.requestModelPermit(runId, input);
  let outcome: ModelCallOutcome<T>;
  try {
    outcome = await call(permit);
    if (!outcome || typeof outcome !== 'object' || !outcome.usage || typeof outcome.usage !== 'object') {
      throw new TypeError('withModelPermit: call must return { result, usage }');
    }
  } catch (e) {
    await client.reportModelUsage(runId, permit.permitId, { status: 'failed' }).catch(() => undefined);
    throw e;
  }
  const { usage } = outcome;
  await client.reportModelUsage(runId, permit.permitId, { status: 'succeeded', ...usage });
  return { permit, result: outcome.result, usage };
}

function lazyDefaultProvider(): AwsCredentialIdentityProvider {
  let provider: AwsCredentialIdentityProvider | undefined;
  return async () => {
    if (!provider) {
      const mod = await import('@aws-sdk/credential-provider-node');
      provider = mod.defaultProvider();
    }
    return provider();
  };
}
