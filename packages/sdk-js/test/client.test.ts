import { describe, expect, it } from 'vitest';
import { AgentControlPlaneClient, PolicyDeniedError, BudgetExceededError, OutcomeUnknownError, AcpApiError, AcpTransportError, type FetchLike } from '../src/index';

type Call = { url: string; method: string; headers: Record<string, string>; body?: string };
function fakeFetch(responses: Array<{ status: number; body: unknown } | Error>): { fetch: FetchLike; calls: Call[] } {
  const calls: Call[] = [];
  const fetch: FetchLike = async (url, init) => {
    calls.push({ url, method: init.method, headers: init.headers, body: init.body });
    const r = responses.shift();
    if (!r) throw new Error('no more responses');
    if (r instanceof Error) throw r;
    return { status: r.status, text: async () => JSON.stringify(r.body) };
  };
  return { fetch, calls };
}
const creds = { accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY', sessionToken: 'session' };
const mk = (f: FetchLike, extra: Record<string, unknown> = {}) =>
  new AgentControlPlaneClient({ endpoint: 'https://abc123.execute-api.us-east-1.amazonaws.com', region: 'us-east-1', credentials: creds, fetch: f, sleep: async () => undefined, random: () => 0.5, ...extra });
const err = (code: string, retryable = false) => ({ error: { code, message: `m ${code}`, requestId: 'req-1', retryable } });

describe('signing and request shape', () => {
  it('signs requests with SigV4 for execute-api', async () => {
    const { fetch, calls } = fakeFetch([{ status: 201, body: { data: { runId: 'run_x', agentId: 'a', stage: 'sandbox', releaseId: 'rel_x', limits: {} } } }]);
    const run = await mk(fetch).startRun({ idempotencyKey: 'task-1' });
    expect(run.id).toBe('run_x');
    const h = calls[0]!.headers;
    expect(h.authorization).toMatch(/^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE\/\d{8}\/us-east-1\/execute-api\/aws4_request/);
    expect(h['x-amz-date']).toMatch(/^\d{8}T\d{6}Z$/);
    expect(h['x-amz-security-token']).toBe('session');
    expect(h['x-amz-content-sha256'] ?? h.authorization).toBeTruthy();
    expect(calls[0]!.url).toBe('https://abc123.execute-api.us-east-1.amazonaws.com/agent/v1/runs');
  });
  it('requires idempotency keys on mutating calls', async () => {
    const { fetch, calls } = fakeFetch([]);
    const c = mk(fetch);
    await expect(c.startRun({} as never)).rejects.toThrow(/idempotencyKey/);
    await expect(c.requestModelPermit('run_x', { model: 'm', maxInputTokens: 1, maxOutputTokens: 1 } as never)).rejects.toThrow(/idempotencyKey/);
    await expect(c.requestModelPermit('run_x', { model: 'm', maxInputTokens: 0, maxOutputTokens: 1, idempotencyKey: 'k' })).rejects.toThrow(/maxInputTokens/);
    await expect(c.reportModelUsage('run_x', 'act_1', { status: 'done' } as never)).rejects.toThrow(/status/);
    await expect(c.reportModelUsage('run_x', '../act', { status: 'succeeded' })).rejects.toThrow(/invalid permitId/);
    await expect(c.invokeTool('run_x', 't', { input: {} } as never)).rejects.toThrow(/idempotencyKey/);
    expect(calls).toHaveLength(0);
  });
  it('rejects non-HTTPS endpoints and unsafe path segments', async () => {
    expect(() => new AgentControlPlaneClient({ endpoint: 'http://example.org', region: 'us-east-1', credentials: creds, fetch: fakeFetch([]).fetch })).toThrow(/HTTPS/);
    await expect(mk(fakeFetch([]).fetch).getAction('../admin', 'x')).rejects.toThrow(/invalid runId/);
  });
});

describe('retry policy', () => {
  it('retries retryable errors with bounded attempts', async () => {
    const { fetch, calls } = fakeFetch([{ status: 429, body: err('rate_limited', true) }, { status: 503, body: err('dependency_unavailable', true) }, { status: 200, body: { data: { actionId: 'a', status: 'succeeded' } } }]);
    const r = await mk(fetch).invokeTool('run_x', 'fixture', { input: {}, idempotencyKey: 'k' });
    expect(r.status).toBe('succeeded');
    expect(calls).toHaveLength(3);
  });
  it('stops after maxRetries', async () => {
    const { fetch, calls } = fakeFetch([{ status: 503, body: err('dependency_unavailable', true) }, { status: 503, body: err('dependency_unavailable', true) }]);
    await expect(mk(fetch, { maxRetries: 1 }).invokeTool('run_x', 't', { input: {}, idempotencyKey: 'k' })).rejects.toBeInstanceOf(AcpApiError);
    expect(calls).toHaveLength(2);
  });
  it('never retries policy denials, budget refusals or unknown outcomes', async () => {
    for (const [status, code, cls] of [[403, 'policy_denied', PolicyDeniedError], [429, 'budget_exceeded', BudgetExceededError], [502, 'outcome_unknown', OutcomeUnknownError]] as const) {
      const { fetch, calls } = fakeFetch([{ status, body: err(code, code === 'outcome_unknown' ? true : false) }]);
      await expect(mk(fetch).invokeTool('run_x', 't', { input: {}, idempotencyKey: 'k' })).rejects.toBeInstanceOf(cls);
      expect(calls).toHaveLength(1);
    }
  });
  it('does not retry POST transport failures (outcome may be unknown) but retries GETs', async () => {
    const post = fakeFetch([new Error('ECONNRESET')]);
    await expect(mk(post.fetch).invokeTool('run_x', 't', { input: {}, idempotencyKey: 'k' })).rejects.toBeInstanceOf(AcpTransportError);
    expect(post.calls).toHaveLength(1);
    const get = fakeFetch([new Error('ECONNRESET'), { status: 200, body: { data: { actionId: 'a', status: 'succeeded' } } }]);
    expect((await mk(get.fetch).getAction('run_x', 'act_x')).status).toBe('succeeded');
    expect(get.calls).toHaveLength(2);
  });
  it('times out with AbortController', async () => {
    const slow: FetchLike = (_u, init) => new Promise((_r, rej) => init.signal?.addEventListener('abort', () => rej(new Error('aborted'))));
    const e = await mk(slow, { timeoutMs: 10, maxRetries: 0 }).getAction('run_x', 'act_x').catch((x) => x);
    expect(e).toBeInstanceOf(AcpTransportError);
    expect(e.timedOut).toBe(true);
  });
});

describe('errors and approvals', () => {
  it('maps errors without leaking request content', async () => {
    const secretInput = 'TOP-SECRET-TOOL-INPUT';
    const { fetch, calls } = fakeFetch([{ status: 403, body: err('tool_not_granted') }]);
    const e = await mk(fetch).invokeTool('run_x', 't', { input: { note: secretInput }, idempotencyKey: 'k' }).catch((x) => x);
    expect(e).toBeInstanceOf(PolicyDeniedError);
    expect(e.code).toBe('tool_not_granted');
    expect(e.requestId).toBe('req-1');
    expect(calls[0]!.body).toContain(secretInput);
    expect(String(e.message) + String(e.stack) + JSON.stringify(e)).not.toContain(secretInput);
  });
  it('maps model permit denials and budget refusals to typed errors', async () => {
    const { fetch, calls } = fakeFetch([
      { status: 403, body: err('model_not_granted') },
      { status: 403, body: err('model_access_suspended') },
      { status: 429, body: err('budget_exceeded') },
    ]);
    const c = mk(fetch);
    const input = { model: 'm', maxInputTokens: 100, maxOutputTokens: 10, idempotencyKey: 'k' };
    expect(await c.requestModelPermit('run_x', input).catch((x) => x)).toMatchObject({ name: 'PolicyDeniedError', code: 'model_not_granted', status: 403 });
    expect(await c.requestModelPermit('run_x', input).catch((x) => x)).toBeInstanceOf(PolicyDeniedError);
    expect(await c.requestModelPermit('run_x', input).catch((x) => x)).toBeInstanceOf(BudgetExceededError);
    expect(calls).toHaveLength(3);
  });
  it('returns waiting_approval without blocking', async () => {
    const { fetch, calls } = fakeFetch([{ status: 202, body: { data: { actionId: 'act_1', status: 'waiting_approval', approvalId: 'apr_1', reason: 'approval_required' } } }]);
    const r = await mk(fetch).invokeTool('run_x', 'simulated-email', { input: { recipient: 'a@b.co' }, idempotencyKey: 'k' });
    expect(r).toMatchObject({ status: 'waiting_approval', approvalId: 'apr_1' });
    expect(calls).toHaveLength(1);
  });
  it('waitForAction polls until terminal or deadline', async () => {
    const { fetch, calls } = fakeFetch([
      { status: 200, body: { data: { actionId: 'a', status: 'waiting_approval' } } },
      { status: 200, body: { data: { actionId: 'a', status: 'succeeded' } } },
    ]);
    const a = await mk(fetch).waitForAction('run_x', 'act_x', { intervalMs: 300, maxWaitMs: 5000 });
    expect(a.status).toBe('succeeded');
    expect(calls).toHaveLength(2);
  });
  it('marks idempotent permit replays', async () => {
    const { fetch } = fakeFetch([{ status: 200, body: { data: permitBody(), meta: { replayed: true } } }]);
    const r = await mk(fetch).requestModelPermit('run_x', { model: 'm', maxInputTokens: 100, maxOutputTokens: 10, idempotencyKey: 'k' });
    expect(r.replayed).toBe(true);
    expect(r.permitId).toBe('act_p1');
  });
});

const permitBody = () => ({
  permitId: 'act_p1',
  actionId: 'act_p1',
  decision: 'allow',
  model: { ref: 'primary-model', provider: 'aws-bedrock', modelId: 'anthropic.example-v1:0', inferenceProfileArn: null, region: 'us-east-1', synthetic: false },
  invokeModelId: 'anthropic.example-v1:0',
  maxInputTokens: 100,
  maxOutputTokens: 10,
  reservedMicroUsd: 42,
  expiresAt: '2026-01-01T00:15:00.000Z',
  requestMetadata: { acpPermitId: 'act_p1', acpRunId: 'run_x' },
});
const settled = { status: 200, body: { data: { permitId: 'act_p1', status: 'settled' } } };

describe('model permits', () => {
  it('requests a permit and reports usage on the permit routes', async () => {
    const { fetch, calls } = fakeFetch([{ status: 201, body: { data: permitBody() } }, settled]);
    const c = mk(fetch);
    const p = await c.requestModelPermit('run_x', { model: 'primary-model', maxInputTokens: 100, maxOutputTokens: 10, idempotencyKey: 'k' });
    expect(p).toMatchObject({ permitId: 'act_p1', invokeModelId: 'anthropic.example-v1:0', requestMetadata: { acpPermitId: 'act_p1', acpRunId: 'run_x' }, replayed: false });
    expect(calls[0]!.url).toBe('https://abc123.execute-api.us-east-1.amazonaws.com/agent/v1/runs/run_x/model-permits');
    expect(JSON.parse(calls[0]!.body!)).toEqual({ model: 'primary-model', maxInputTokens: 100, maxOutputTokens: 10, idempotencyKey: 'k' });
    const r = await c.reportModelUsage('run_x', p.permitId, { status: 'succeeded', inputTokens: 90, outputTokens: 7, latencyMs: 12, providerRequestId: 'req-b' });
    expect(r.status).toBe('settled');
    expect(calls[1]!.url).toBe('https://abc123.execute-api.us-east-1.amazonaws.com/agent/v1/runs/run_x/model-permits/act_p1/usage');
    expect(JSON.parse(calls[1]!.body!)).toEqual({ status: 'succeeded', inputTokens: 90, outputTokens: 7, latencyMs: 12, providerRequestId: 'req-b' });
  });
  it('retries usage reports (idempotent by contract) on retryable errors', async () => {
    const { fetch, calls } = fakeFetch([{ status: 503, body: err('dependency_unavailable', true) }, settled]);
    expect((await mk(fetch).reportModelUsage('run_x', 'act_p1', { status: 'not_called' })).status).toBe('settled');
    expect(calls).toHaveLength(2);
  });
  it('withModelPermit runs the call with the permit and reports succeeded usage', async () => {
    const { fetch, calls } = fakeFetch([{ status: 201, body: { data: permitBody() } }, settled]);
    let seen: unknown;
    const out = await mk(fetch).withModelPermit('run_x', { model: 'primary-model', maxInputTokens: 100, maxOutputTokens: 10, idempotencyKey: 'k' }, async (permit) => {
      seen = { modelId: permit.invokeModelId, requestMetadata: permit.requestMetadata, maxTokens: permit.maxOutputTokens };
      return { result: 'hello', usage: { inputTokens: 80, outputTokens: 9, cacheReadTokens: 5, providerRequestId: 'req-b' } };
    });
    expect(seen).toEqual({ modelId: 'anthropic.example-v1:0', requestMetadata: { acpPermitId: 'act_p1', acpRunId: 'run_x' }, maxTokens: 10 });
    expect(out.result).toBe('hello');
    expect(out.permit.permitId).toBe('act_p1');
    expect(out.usage).toEqual({ inputTokens: 80, outputTokens: 9, cacheReadTokens: 5, providerRequestId: 'req-b' });
    expect(calls).toHaveLength(2);
    expect(JSON.parse(calls[1]!.body!)).toEqual({ status: 'succeeded', inputTokens: 80, outputTokens: 9, cacheReadTokens: 5, providerRequestId: 'req-b' });
  });
  it('withModelPermit reports failed (no tokens) and rethrows when the call throws, without leaking the prompt', async () => {
    const secretPrompt = 'TOP-SECRET-PROMPT-CONTENT';
    const { fetch, calls } = fakeFetch([{ status: 201, body: { data: permitBody() } }, settled]);
    const boom = new Error('ThrottlingException');
    const bedrockRequests: unknown[] = [];
    const e = await mk(fetch)
      .withModelPermit('run_x', { model: 'primary-model', maxInputTokens: 100, maxOutputTokens: 10, idempotencyKey: 'k' }, async (permit) => {
        bedrockRequests.push({ modelId: permit.invokeModelId, messages: [{ role: 'user', content: [{ text: secretPrompt }] }] });
        throw boom;
      })
      .catch((x) => x);
    expect(e).toBe(boom);
    expect(JSON.stringify(bedrockRequests)).toContain(secretPrompt);
    expect(calls).toHaveLength(2);
    expect(calls[1]!.url).toMatch(/\/model-permits\/act_p1\/usage$/);
    expect(JSON.parse(calls[1]!.body!)).toEqual({ status: 'failed' });
    expect(calls.map((c) => c.body ?? '').join('')).not.toContain(secretPrompt);
  });
  it('withModelPermit rethrows the original error even when the failure report fails', async () => {
    const { fetch, calls } = fakeFetch([{ status: 201, body: { data: permitBody() } }, new Error('ECONNRESET')]);
    const boom = new Error('model failed');
    await expect(mk(fetch).withModelPermit('run_x', { model: 'm', maxInputTokens: 1, maxOutputTokens: 1, idempotencyKey: 'k' }, async () => Promise.reject(boom))).rejects.toBe(boom);
    expect(calls).toHaveLength(2);
  });
  it('withModelPermit does not call the model when the permit is denied', async () => {
    const { fetch, calls } = fakeFetch([{ status: 429, body: err('budget_exceeded') }]);
    let called = false;
    const e = await mk(fetch)
      .withModelPermit('run_x', { model: 'm', maxInputTokens: 1, maxOutputTokens: 1, idempotencyKey: 'k' }, async () => {
        called = true;
        return { result: null, usage: { inputTokens: 0, outputTokens: 0 } };
      })
      .catch((x) => x);
    expect(e).toBeInstanceOf(BudgetExceededError);
    expect(called).toBe(false);
    expect(calls).toHaveLength(1);
  });
  it('withModelPermit treats a malformed call result as a failed call', async () => {
    const { fetch, calls } = fakeFetch([{ status: 201, body: { data: permitBody() } }, settled]);
    await expect(mk(fetch).withModelPermit('run_x', { model: 'm', maxInputTokens: 1, maxOutputTokens: 1, idempotencyKey: 'k' }, async () => ({ result: 1 }) as never)).rejects.toThrow(/result, usage/);
    expect(JSON.parse(calls[1]!.body!)).toEqual({ status: 'failed' });
  });
});
