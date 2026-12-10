// SPDX-License-Identifier: Apache-2.0
// Getting in: which workspace a signed-in person is taken to, and what happens when the one they were in has gone.
import { afterEach, describe, expect, it } from 'vitest';
import type { BuiltinRole, MeResponse, Permission } from '@acp/contracts';
import { ApiError } from '../src/api';
import { loadAccount } from '../src/App';
import { getWorkspaceId, selectWorkspaceForPage, setWorkspaceId } from '../src/workspace';

const A = 'a'.repeat(24);
const B = 'b'.repeat(24);
const summary = (workspaceId: string, name: string) => ({ workspaceId, name, roles: ['owner'] as BuiltinRole[] });

/** A stand-in for GET /me: answers for the workspace named in the request, like the server. */
function server(memberOf: Array<{ workspaceId: string; name: string }>, opts: { single?: boolean } = {}) {
  const asked: Array<string | null> = [];
  const fetchMe = async (): Promise<MeResponse> => {
    const named = getWorkspaceId();
    asked.push(named);
    if (named && !memberOf.some((w) => w.workspaceId === named)) throw new ApiError(404, 'not_found', 'workspace not found');
    const mine = memberOf.map((w) => summary(w.workspaceId, w.name));
    const chosen = named ? mine.find((w) => w.workspaceId === named) : mine.length === 1 || opts.single ? mine[0] : undefined;
    return { userId: 'u1', email: 'pat@example.org', workspaces: mine, invitations: [], service: { name: 'register', version: '1.0.0', demo: false }, ...(chosen ? { workspace: { ...chosen, permissions: ['usecases.read'] as Permission[], currency: 'AUD' as const, setupComplete: false } } : {}) };
  };
  return { fetchMe, asked };
}

afterEach(() => setWorkspaceId(null));

describe('entering a workspace after sign-in', () => {
  it('shows the welcome page to someone who belongs to none', async () => {
    const s = server([]);
    const me = await loadAccount(s.fetchMe, { remember: true });
    expect(me.workspace).toBeUndefined();
    expect(me.workspaces).toEqual([]);
    expect(getWorkspaceId()).toBeNull();
  });

  it('takes someone with exactly one straight in', async () => {
    const s = server([{ workspaceId: A, name: 'Riverside' }]);
    const me = await loadAccount(s.fetchMe, { remember: true });
    expect(me.workspace?.workspaceId).toBe(A);
    expect(getWorkspaceId()).toBe(A);
    expect(s.asked).toEqual([null]);
  });

  it('never asks someone to choose: where the test server holds several, the first is entered and a remembered one is kept', async () => {
    const s = server([{ workspaceId: A, name: 'Riverside' }, { workspaceId: B, name: 'Hillview' }]);
    const first = await loadAccount(s.fetchMe, { remember: true });
    expect(first.workspace?.name).toBe('Riverside');
    expect(getWorkspaceId()).toBe(A);
    setWorkspaceId(B);
    const again = await loadAccount(s.fetchMe, { remember: true });
    expect(again.workspace?.name).toBe('Hillview');
    expect(getWorkspaceId()).toBe(B);
  });

  it('returns a removed member to their own list instead of failing', async () => {
    // They were working in B and have been removed from it; A is still theirs.
    selectWorkspaceForPage(B);
    const s = server([{ workspaceId: A, name: 'Riverside' }]);
    const me = await loadAccount(s.fetchMe, { remember: true });
    expect(s.asked).toEqual([B, null]);
    expect(me.workspace?.workspaceId).toBe(A);
    expect(getWorkspaceId()).toBe(A);
  });

  it('returns someone whose only workspace was deleted to the welcome page', async () => {
    selectWorkspaceForPage(B);
    const me = await loadAccount(server([]).fetchMe, { remember: true });
    expect(me.workspace).toBeUndefined();
    expect(getWorkspaceId()).toBeNull();
  });

  it('does not hide a failure that is not about the workspace', async () => {
    selectWorkspaceForPage(A);
    const failing = async (): Promise<MeResponse> => {
      throw new ApiError(401, 'unauthenticated', 'authentication required');
    };
    await expect(loadAccount(failing, { remember: true })).rejects.toMatchObject({ status: 401 });
  });

  it('never names a workspace in the demo, whose session already is one', async () => {
    selectWorkspaceForPage(A);
    const s = server([{ workspaceId: B, name: 'Demo organisation' }], { single: true });
    const me = await loadAccount(s.fetchMe, { remember: false });
    expect(s.asked).toEqual([null]);
    expect(me.workspace?.workspaceId).toBe(B);
    expect(getWorkspaceId()).toBeNull();
  });
});
