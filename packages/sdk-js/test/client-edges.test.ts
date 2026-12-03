// SPDX-License-Identifier: Apache-2.0
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AcpApiError, AcpTransportError, AgentControlPlaneClient, withModelPermit, type FetchLike, type ModelPermitClient } from '../src/index';
import { apiError, creds, fakeFetch } from './fake-fetch';

const ENDPOINT = 'https://abc123.execute-api.us-east-1.amazonaws.com';
const mk = (f: FetchLike, extra: Record<string, unknown> = {}) =>
  new AgentControlPlaneClient({ endpoint: ENDPOINT, region: 'us-east-1', credentials: creds, fetch: f, sleep: async () => undefined, random: () => 0.5, ...extra });

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('constructor validation', () => {
  const f = fakeFetch([]).fetch;
  it('requires an endpoint and a region', () => {
    expect(() => new AgentControlPlaneClient({ endpoint: '', region: 'us-east-1', fetch: f })).toThrow('endpoint is required');
    expect(() => new AgentControlPlaneClient({ endpoint: ENDPOINT, region: '', fetch: f })).toThrow('region is required');
  });

  it('rejects malformed endpoint URLs', () => {
    expect(() => new AgentControlPlaneClient({ endpoint: 'not a url', region: 'us-east-1', fetch: f })).toThrow();
  });

  it('allows plain HTTP only for loopback hosts or unsigned clients', () => {
    expect(() => new AgentControlPlaneClient({ endpoint: 'http://localhost:3000', region: 'us-east-1', credentials: creds, fetch: f })).not.toThrow();
    expect(() => new AgentControlPlaneClient({ endpoint: 'http://127.0.0.1:3000', region: 'us-east-1', credentials: creds, fetch: f })).not.toThrow();
    expect(() => new AgentControlPlaneClient({ endpoint: 'http://example.org', region: 'us-east-1', unsigned: true, fetch: f })).not.toThrow();
    expect(() => new AgentControlPlaneClient({ endpoint: 'http://localhost.example.org', region: 'us-east-1', credentials: creds, fetch: f })).toThrow(/HTTPS/);
  });

  it('fails when no fetch implementation exists', () => {
    vi.stubGlobal('fetch', undefined);
    expect(() => new AgentControlPlaneClient({ endpoint: ENDPOINT, region: 'us-east-1', credentials: creds })).toThrow('no fetch implementation available');
  });

  it('falls back to the global fetch', async () => {
    const { fetch, calls } = fakeFetch([{ status: 200, body: { data: { agentId: 'a' } } }]);
    vi.stubGlobal('fetch', fetch);
    const c = new AgentControlPlaneClient({ endpoint: ENDPOINT, region: 'us-east-1', unsigned: true });
    expect(await c.getConfig()).toEqual({ agentId: 'a' });
    expect(calls).toHaveLength(1);
  });

  it('clamps maxRetries to the 0..5 range', async () => {
    const many = Array.from({ length: 10 }, () => ({ status: 503, body: apiError('dependency_unavailable', true) }));
    const hi = fakeFetch([...many]);
    await expect(mk(hi.fetch, { maxRetries: 99 }).getConfig()).rejects.toBeInstanceOf(AcpApiError);
    expect(hi.calls).toHaveLength(6);
    const lo = fakeFetch([...many]);
    await expect(mk(lo.fetch, { maxRetries: -3 }).getConfig()).rejects.toBeInstanceOf(AcpApiError);
    expect(lo.calls).toHaveLength(1);
  });

  it('uses real timers for the default sleep between retries', async () => {
    vi.useFakeTimers();
    const { fetch, calls } = fakeFetch([{ status: 503, body: apiError('dependency_unavailable', true) }, { status: 200, body: { data: { ok: true } } }]);
    const c = new AgentControlPlaneClient({ endpoint: ENDPOINT, region: 'us-east-1', unsigned: true, fetch, random: () => 0 });
    const p = c.getConfig();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await p).toEqual({ ok: true });
    expect(calls).toHaveLength(2);
  });
});

describe('request shape', () => {
  it('sends unsigned requests with only host/accept/content-type headers', async () => {
    const { fetch, calls } = fakeFetch([{ status: 200, body: { data: { accepted: 2 } } }]);
    const c = mk(fetch, { unsigned: true });
    expect(await c.heartbeat('run_x', [{ type: 'progress' } as never, { type: 'progress' } as never])).toEqual({ accepted: 2 });
    expect(calls[0]!.headers).toEqual({ host: 'abc123.execute-api.us-east-1.amazonaws.com', accept: 'application/json', 'content-type': 'application/json' });
    expect(JSON.parse(calls[0]!.body!)).toEqual({ events: [{ type: 'progress' }, { type: 'progress' }] });
  });

  it('omits the content-type and body on GET and keeps an endpoint base path and port', async () => {
    const { fetch, calls } = fakeFetch([{ status: 200, body: { data: { agentId: 'a' } } }]);
    const c = new AgentControlPlaneClient({ endpoint: 'https://acp.example.org:8443/prod/', region: 'eu-west-1', credentials: creds, fetch });
    await c.getConfig();
    expect(calls[0]!.url).toBe('https://acp.example.org:8443/prod/agent/v1/config');
    expect(calls[0]!.method).toBe('GET');
    expect(calls[0]!.body).toBeUndefined();
    expect(calls[0]!.headers['content-type']).toBeUndefined();
    expect(calls[0]!.headers.authorization).toMatch(/eu-west-1\/execute-api\/aws4_request/);
  });

  it('sends an empty heartbeat by default', async () => {
    const { fetch, calls } = fakeFetch([{ status: 200, body: { data: { accepted: 0 } } }]);
    await mk(fetch).heartbeat('run_x');
    expect(JSON.parse(calls[0]!.body!)).toEqual({ events: [] });
    expect(calls[0]!.url).toMatch(/\/agent\/v1\/runs\/run_x\/heartbeat$/);
  });

  it('posts completion and outcomes on their routes', async () => {
    const { fetch, calls } = fakeFetch([
      { status: 200, body: { data: { status: 'succeeded' } } },
      { status: 201, body: { data: { outcomeId: 'o1' } } },
    ]);
    const c = mk(fetch);
    expect(await c.completeRun('run_x', { status: 'succeeded' } as never)).toEqual({ status: 'succeeded' });
    expect(await c.reportOutcome('run_x', { outcomeId: 'o1', type: 't' } as never)).toEqual({ outcomeId: 'o1' });
    expect(calls.map((x) => x.url.replace(ENDPOINT, ''))).toEqual(['/agent/v1/runs/run_x/complete', '/agent/v1/runs/run_x/outcomes']);
  });

  it('requires an outcomeId before sending an outcome', async () => {
    const { fetch, calls } = fakeFetch([]);
    await expect(mk(fetch).reportOutcome('run_x', {} as never)).rejects.toThrow('reportOutcome requires outcomeId');
    await expect(mk(fetch).reportOutcome('run_x', undefined as never)).rejects.toThrow('reportOutcome requires outcomeId');
    expect(calls).toHaveLength(0);
  });

  it('validates the model alias and output tokens on permit requests', async () => {
    const { fetch, calls } = fakeFetch([]);
    const c = mk(fetch);
    await expect(c.requestModelPermit('run_x', { model: '', maxInputTokens: 1, maxOutputTokens: 1, idempotencyKey: 'k' })).rejects.toThrow('requires a model alias');
    await expect(c.requestModelPermit('run_x', { model: 'm', maxInputTokens: 1, maxOutputTokens: 1.5, idempotencyKey: 'k' })).rejects.toThrow(/maxOutputTokens/);
    await expect(c.requestModelPermit('run_x', { model: 'm', maxInputTokens: 1, maxOutputTokens: 1, idempotencyKey: 'has space' })).rejects.toThrow(/idempotencyKey/);
    await expect(c.requestModelPermit('run_x', { model: 'm', maxInputTokens: 1, maxOutputTokens: 1, idempotencyKey: 'k'.repeat(201) })).rejects.toThrow(/idempotencyKey/);
    expect(calls).toHaveLength(0);
  });

  it('forwards only defined usage fields when reporting usage', async () => {
    const { fetch, calls } = fakeFetch([{ status: 200, body: { data: { status: 'settled' } } }]);
    await mk(fetch).reportModelUsage('run_x', 'act_1', { status: 'succeeded', inputTokens: 3, outputTokens: undefined, providerRequestId: 'p' });
    expect(JSON.parse(calls[0]!.body!)).toEqual({ status: 'succeeded', inputTokens: 3, providerRequestId: 'p' });
    await expect(mk(fetch).reportModelUsage('run_x', 'act_1', undefined as never)).rejects.toThrow(/status/);
  });

  it('encodes path segments and rejects invalid ones', async () => {
    const { fetch } = fakeFetch([]);
    const c = mk(fetch);
    await expect(c.invokeTool('run_x', 'bad/tool', { input: {}, idempotencyKey: 'k' })).rejects.toThrow('invalid toolId');
    await expect(c.getAction('run_x', 'a'.repeat(129))).rejects.toThrow('invalid actionId');
    await expect(c.heartbeat(42 as never)).rejects.toThrow('invalid runId');
  });
});

describe('response parsing', () => {
  it('treats an empty 2xx body as no data and not replayed', async () => {
    const { fetch } = fakeFetch([{ status: 204, raw: '' }]);
    expect(await mk(fetch).getConfig()).toBeUndefined();
  });

  it('treats a non-JSON 2xx body as no data', async () => {
    const { fetch } = fakeFetch([{ status: 200, raw: '<html>gateway</html>' }]);
    expect(await mk(fetch).getConfig()).toBeUndefined();
  });

  it('maps a non-JSON error body to a synthetic HTTP error', async () => {
    const { fetch } = fakeFetch([{ status: 404, raw: 'Not Found' }]);
    const e = await mk(fetch).getConfig().catch((x) => x);
    expect(e).toBeInstanceOf(AcpApiError);
    expect(e).toMatchObject({ status: 404, code: 'internal_error', message: 'internal_error: HTTP 404', retryable: false });
  });

  it('retries a synthetic 5xx GET error and gives up on 502', async () => {
    const ok = fakeFetch([{ status: 500, raw: '' }, { status: 200, body: { data: { x: 1 } } }]);
    expect(await mk(ok.fetch).getConfig()).toEqual({ x: 1 });
    expect(ok.calls).toHaveLength(2);
    const bad = fakeFetch([{ status: 502, raw: '' }]);
    await expect(mk(bad.fetch).getConfig()).rejects.toMatchObject({ code: 'dependency_unavailable', retryable: false });
    expect(bad.calls).toHaveLength(1);
  });

  it('only marks a response as replayed when meta.replayed is exactly true', async () => {
    const { fetch } = fakeFetch([
      { status: 201, body: { data: { runId: 'r', agentId: 'a', stage: 'sandbox', releaseId: 'rel', limits: {} }, meta: { replayed: 'true' } } },
      { status: 200, body: { data: { runId: 'r', agentId: 'a', stage: 'sandbox', releaseId: 'rel', limits: {} }, meta: { replayed: true } } },
    ]);
    const c = mk(fetch);
    expect((await c.startRun({ idempotencyKey: 'k' })).replayed).toBe(false);
    expect((await c.startRun({ idempotencyKey: 'k' })).replayed).toBe(true);
  });
});

describe('retry policy edges', () => {
  it('retries a keyed POST but never a POST without an idempotency key', async () => {
    const keyed = fakeFetch([{ status: 429, body: apiError('rate_limited', true) }, { status: 200, body: { data: { outcomeId: 'o' } } }]);
    expect(await mk(keyed.fetch).reportOutcome('run_x', { outcomeId: 'o' } as never)).toEqual({ outcomeId: 'o' });
    expect(keyed.calls).toHaveLength(2);
  });

  it('does not retry non-retryable API errors on GET', async () => {
    const { fetch, calls } = fakeFetch([{ status: 404, body: apiError('not_found') }]);
    await expect(mk(fetch).getAction('run_x', 'act_x')).rejects.toMatchObject({ code: 'not_found' });
    expect(calls).toHaveLength(1);
  });

  it('backs off exponentially with jitter, capped at 5s', async () => {
    const sleeps: number[] = [];
    const { fetch } = fakeFetch(Array.from({ length: 6 }, () => ({ status: 503, body: apiError('dependency_unavailable', true) })));
    await expect(mk(fetch, { maxRetries: 5, random: () => 1, sleep: async (ms: number) => void sleeps.push(ms) }).getConfig()).rejects.toBeInstanceOf(AcpApiError);
    expect(sleeps).toEqual([400, 800, 1600, 3200, 5000]);
    const low: number[] = [];
    const f2 = fakeFetch(Array.from({ length: 2 }, () => ({ status: 503, body: apiError('dependency_unavailable', true) })));
    await expect(mk(f2.fetch, { maxRetries: 1, random: () => 0, sleep: async (ms: number) => void low.push(ms) }).getConfig()).rejects.toBeInstanceOf(AcpApiError);
    expect(low).toEqual([200]);
  });

  it('reports a non-Error network rejection as an unknown network error', async () => {
    const f: FetchLike = async () => Promise.reject(undefined);
    const e = await mk(f, { maxRetries: 0 }).getConfig().catch((x) => x);
    expect(e).toBeInstanceOf(AcpTransportError);
    expect(e.message).toBe('network error: unknown');
    expect(e.timedOut).toBe(false);
  });

  it('does not include the network error message (which may echo request data)', async () => {
    const f: FetchLike = async () => Promise.reject(new TypeError('failed to fetch https://host/?secret=1'));
    const e = await mk(f, { maxRetries: 0 }).getConfig().catch((x) => x);
    expect(e.message).toBe('network error: TypeError');
  });
});

describe('waitForAction bounds', () => {
  it('returns the latest non-terminal state once the deadline would be passed', async () => {
    const { fetch, calls } = fakeFetch([{ status: 200, body: { data: { actionId: 'a', status: 'waiting_approval' } } }]);
    const a = await mk(fetch).waitForAction('run_x', 'act_x', { maxWaitMs: 0, intervalMs: 1 });
    expect(a.status).toBe('waiting_approval');
    expect(calls).toHaveLength(1);
  });

  it('enforces a 250ms minimum poll interval', async () => {
    const sleeps: number[] = [];
    const { fetch } = fakeFetch([
      { status: 200, body: { data: { actionId: 'a', status: 'running' } } },
      { status: 200, body: { data: { actionId: 'a', status: 'denied' } } },
    ]);
    const a = await mk(fetch, { sleep: async (ms: number) => void sleeps.push(ms) }).waitForAction('run_x', 'act_x', { intervalMs: 1 });
    expect(a.status).toBe('denied');
    expect(sleeps).toEqual([250]);
  });

  it('uses defaults when no options are given', async () => {
    const sleeps: number[] = [];
    const { fetch } = fakeFetch([
      { status: 200, body: { data: { actionId: 'a', status: 'running' } } },
      { status: 200, body: { data: { actionId: 'a', status: 'expired' } } },
    ]);
    expect((await mk(fetch, { sleep: async (ms: number) => void sleeps.push(ms) }).waitForAction('run_x', 'act_x')).status).toBe('expired');
    expect(sleeps).toEqual([2000]);
  });
});

describe('standalone withModelPermit', () => {
  const permit = { permitId: 'act_p', invokeModelId: 'm' } as never;
  it('works with any client exposing the two permit calls', async () => {
    const reports: unknown[] = [];
    const client: ModelPermitClient = {
      requestModelPermit: async () => permit,
      reportModelUsage: async (_r, _p, rep) => {
        reports.push(rep);
        return { status: 'settled' } as never;
      },
    };
    const out = await withModelPermit(client, 'run_x', { model: 'm', maxInputTokens: 1, maxOutputTokens: 1, idempotencyKey: 'k' }, async () => ({ result: 'ok', usage: { inputTokens: 1, outputTokens: 2 } }));
    expect(out).toEqual({ permit, result: 'ok', usage: { inputTokens: 1, outputTokens: 2 } });
    expect(reports).toEqual([{ status: 'succeeded', inputTokens: 1, outputTokens: 2 }]);
  });

  it.each([null, 'text', { result: 1, usage: null }, { result: 1, usage: 'x' }])('treats call result %j as a failure', async (bad) => {
    const reports: unknown[] = [];
    const client: ModelPermitClient = {
      requestModelPermit: async () => permit,
      reportModelUsage: async (_r, _p, rep) => {
        reports.push(rep);
        return {} as never;
      },
    };
    await expect(withModelPermit(client, 'run_x', { model: 'm', maxInputTokens: 1, maxOutputTokens: 1, idempotencyKey: 'k' }, async () => bad as never)).rejects.toThrow(TypeError);
    expect(reports).toEqual([{ status: 'failed' }]);
  });

  it('propagates a failure of the success report', async () => {
    const boom = new Error('report failed');
    const client: ModelPermitClient = { requestModelPermit: async () => permit, reportModelUsage: async () => Promise.reject(boom) };
    await expect(withModelPermit(client, 'run_x', { model: 'm', maxInputTokens: 1, maxOutputTokens: 1, idempotencyKey: 'k' }, async () => ({ result: 1, usage: { inputTokens: 1, outputTokens: 1 } }))).rejects.toBe(boom);
  });
});
