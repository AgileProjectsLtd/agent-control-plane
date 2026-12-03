// SPDX-License-Identifier: Apache-2.0
import { afterEach, describe, expect, it, vi } from 'vitest';
import { api, forgetInFlight } from '../src/api';

/** A fetch whose responses are released by the test, so that requests can be made to overlap. */
function heldFetch() {
  const pending: Array<{ url: string; method: string; release: (body: unknown, status?: number) => void }> = [];
  const fn = vi.fn((url: string, init?: { method?: string }) => {
    return new Promise<Response>((resolve) => {
      pending.push({ url, method: init?.method ?? 'GET', release: (body, status = 200) => resolve(new Response(JSON.stringify(body), { status })) });
    });
  });
  vi.stubGlobal('fetch', fn);
  return { fn, pending };
}

afterEach(() => {
  forgetInFlight();
  vi.unstubAllGlobals();
});

describe('reads asked for at the same moment', () => {
  it('share one request, and each caller gets the answer', async () => {
    const { fn, pending } = heldFetch();
    const a = api.data<number[]>('/api/v1/approvals?state=pending&limit=200');
    const b = api.data<number[]>('/api/v1/approvals?state=pending&limit=200');
    const other = api.data<number[]>('/api/v1/approvals?state=approved&limit=200');
    expect(fn).toHaveBeenCalledTimes(2);
    pending[0]!.release({ data: [1, 2] });
    pending[1]!.release({ data: [3] });
    expect(await a).toEqual([1, 2]);
    expect(await b).toEqual([1, 2]);
    expect(await other).toEqual([3]);
  });

  it('are not kept: the next read asks again', async () => {
    const { fn, pending } = heldFetch();
    const first = api.data<number[]>('/api/v1/agents');
    pending[0]!.release({ data: [1] });
    await first;
    const second = api.data<number[]>('/api/v1/agents');
    expect(fn).toHaveBeenCalledTimes(2);
    pending[1]!.release({ data: [1, 2] });
    expect(await second).toEqual([1, 2]);
  });

  it('share a failure too, and then ask again', async () => {
    const { fn, pending } = heldFetch();
    const a = api.data('/api/v1/agents');
    const b = api.data('/api/v1/agents');
    pending[0]!.release({ error: { code: 'rate_limited', message: 'Too many requests; slow down.' } }, 429);
    await expect(a).rejects.toMatchObject({ status: 429, code: 'rate_limited' });
    await expect(b).rejects.toMatchObject({ status: 429 });
    void api.data('/api/v1/agents').catch(() => undefined);
    expect(fn).toHaveBeenCalledTimes(2);
    pending[1]!.release({ data: [] });
  });

  it('never answer a read made after a change with a request that began before it', async () => {
    const { fn, pending } = heldFetch();
    const before = api.data<string[]>('/api/v1/approvals?state=pending');
    const change = api.post('/api/v1/approvals/ap-1/decision', { decision: 'approve' });
    const duringChange = api.data<string[]>('/api/v1/approvals?state=pending');
    expect(fn).toHaveBeenCalledTimes(3);
    pending[1]!.release({ data: { state: 'approved' } });
    await change;
    const after = api.data<string[]>('/api/v1/approvals?state=pending');
    expect(fn).toHaveBeenCalledTimes(4);
    pending[0]!.release({ data: ['ap-1'] });
    pending[2]!.release({ data: ['ap-1'] });
    pending[3]!.release({ data: [] });
    expect(await before).toEqual(['ap-1']);
    expect(await duringChange).toEqual(['ap-1']);
    expect(await after).toEqual([]);
  });
});
