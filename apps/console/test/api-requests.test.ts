// SPDX-License-Identifier: Apache-2.0
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WORKSPACE_HEADER } from '@acp/contracts';
import { api, forgetInFlight, requestHeaders, whenWorkspaceLost, workspaceLost } from '../src/api';
import { selectWorkspaceForPage } from '../src/workspace';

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
    const a = api.data<number[]>('/api/v1/use-cases?state=live&limit=200');
    const b = api.data<number[]>('/api/v1/use-cases?state=live&limit=200');
    const other = api.data<number[]>('/api/v1/use-cases?state=idea&limit=200');
    expect(fn).toHaveBeenCalledTimes(2);
    pending[0]!.release({ data: [1, 2] });
    pending[1]!.release({ data: [3] });
    expect(await a).toEqual([1, 2]);
    expect(await b).toEqual([1, 2]);
    expect(await other).toEqual([3]);
  });

  it('are not kept: the next read asks again', async () => {
    const { fn, pending } = heldFetch();
    const first = api.data<number[]>('/api/v1/use-cases');
    pending[0]!.release({ data: [1] });
    await first;
    const second = api.data<number[]>('/api/v1/use-cases');
    expect(fn).toHaveBeenCalledTimes(2);
    pending[1]!.release({ data: [1, 2] });
    expect(await second).toEqual([1, 2]);
  });

  it('share a failure too, and then ask again', async () => {
    const { fn, pending } = heldFetch();
    const a = api.data('/api/v1/use-cases');
    const b = api.data('/api/v1/use-cases');
    pending[0]!.release({ error: { code: 'rate_limited', message: 'Too many requests; slow down.' } }, 429);
    await expect(a).rejects.toMatchObject({ status: 429, code: 'rate_limited' });
    await expect(b).rejects.toMatchObject({ status: 429 });
    void api.data('/api/v1/use-cases').catch(() => undefined);
    expect(fn).toHaveBeenCalledTimes(2);
    pending[1]!.release({ data: [] });
  });

  it('never answer a read made after a change with a request that began before it', async () => {
    const { fn, pending } = heldFetch();
    const before = api.data<string[]>('/api/v1/use-cases?state=live');
    const change = api.post('/api/v1/use-cases/a-1/pause', { reason: 'under review' });
    const duringChange = api.data<string[]>('/api/v1/use-cases?state=live');
    expect(fn).toHaveBeenCalledTimes(3);
    pending[1]!.release({ data: { notice: 'recorded' } });
    await change;
    const after = api.data<string[]>('/api/v1/use-cases?state=live');
    expect(fn).toHaveBeenCalledTimes(4);
    pending[0]!.release({ data: ['a-1'] });
    pending[2]!.release({ data: ['a-1'] });
    pending[3]!.release({ data: [] });
    expect(await before).toEqual(['a-1']);
    expect(await duringChange).toEqual(['a-1']);
    expect(await after).toEqual([]);
  });
});

describe('the workspace a request is for', () => {
  const headersOf = (call: unknown[]) => (call[1] as { headers: Record<string, string> }).headers;
  const WS_A = 'aaaaaaaaaaaaaaaaaaaaaaaa';
  const WS_B = 'bbbbbbbbbbbbbbbbbbbbbbbb';

  afterEach(() => selectWorkspaceForPage(null));

  it('is named in a header on every read, change and download once one is chosen', async () => {
    const { fn, pending } = heldFetch();
    selectWorkspaceForPage(WS_A);
    const read = api.data('/api/v1/use-cases');
    pending[0]!.release({ data: [] });
    await read;
    const change = api.put('/api/v1/rules', { rules: [] });
    pending[1]!.release({ data: {} });
    await change;
    const removal = api.del('/api/v1/workspace', { confirmName: 'Riverside' });
    pending[2]!.release({ data: {} });
    await removal;
    for (const call of fn.mock.calls) expect(headersOf(call)[WORKSPACE_HEADER]).toBe(WS_A);
    expect(requestHeaders()[WORKSPACE_HEADER]).toBe(WS_A);
    expect((fn.mock.calls[2]![1] as { body: string }).body).toBe(JSON.stringify({ confirmName: 'Riverside' }));
  });

  it('is left out before one is chosen, so the server can say which ones the person has', async () => {
    const { fn, pending } = heldFetch();
    const me = api.data('/api/v1/me');
    pending[0]!.release({ data: { workspaces: [] } });
    await me;
    expect(WORKSPACE_HEADER in headersOf(fn.mock.calls[0]!)).toBe(false);
  });

  it('keeps reads for different workspaces apart', async () => {
    const { fn, pending } = heldFetch();
    selectWorkspaceForPage(WS_A);
    const a = api.data<string[]>('/api/v1/use-cases');
    selectWorkspaceForPage(WS_B);
    const b = api.data<string[]>('/api/v1/use-cases');
    expect(fn).toHaveBeenCalledTimes(2);
    pending[0]!.release({ data: ['from a'] });
    pending[1]!.release({ data: ['from b'] });
    expect(await a).toEqual(['from a']);
    expect(await b).toEqual(['from b']);
  });

  it('tells the console when the workspace has gone, but not for an ordinary missing record', async () => {
    const { pending } = heldFetch();
    const lost = vi.fn();
    const stop = whenWorkspaceLost(lost);
    selectWorkspaceForPage(WS_A);
    const missing = api.data('/api/v1/use-cases/nope').catch((e: unknown) => e);
    pending[0]!.release({ error: { code: 'not_found', message: 'use case not found' } }, 404);
    expect(workspaceLost(await missing)).toBe(false);
    expect(lost).not.toHaveBeenCalled();
    const gone = api.data('/api/v1/use-cases').catch((e: unknown) => e);
    pending[1]!.release({ error: { code: 'not_found', message: 'workspace not found' } }, 404);
    expect(workspaceLost(await gone)).toBe(true);
    const unnamed = api.data('/api/v1/rules').catch((e: unknown) => e);
    pending[2]!.release({ error: { code: 'workspace_required', message: 'choose a workspace' } }, 400);
    expect(workspaceLost(await unnamed)).toBe(true);
    expect(lost).toHaveBeenCalledTimes(2);
    stop();
    const later = api.data('/api/v1/rules').catch((e: unknown) => e);
    pending[3]!.release({ error: { code: 'workspace_required', message: 'choose a workspace' } }, 400);
    await later;
    expect(lost).toHaveBeenCalledTimes(2);
  });
});
