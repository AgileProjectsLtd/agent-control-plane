// SPDX-License-Identifier: Apache-2.0
// The organisation this browser is working in. An installation holds one; its id is remembered here and sent
// with every request (see api.ts). The server decides whether it is allowed.
import type { MeResponse } from '@acp/contracts';

const KEY = 'acp.workspace';
let current: string | null = null;

export const getWorkspaceId = (): string | null => current;

/** The choice remembered from an earlier visit, if any. */
export function rememberedWorkspaceId(): string | null {
  try {
    return window.localStorage.getItem(KEY);
  } catch {
    return null;
  }
}

export function setWorkspaceId(id: string | null): void {
  current = id;
  try {
    if (id) window.localStorage.setItem(KEY, id);
    else window.localStorage.removeItem(KEY);
  } catch {
    // The choice lasts for this page only.
  }
}

/** Works in a workspace for this page without remembering it (the demo, and the first request after a reload). */
export const selectWorkspaceForPage = (id: string | null): void => {
  current = id;
};

export type Entry =
  /** Work in the organisation. */
  | { kind: 'workspace'; workspaceId: string }
  /** The person does not belong to it yet: offer their invitation, or the form to set it up. */
  | { kind: 'welcome' };

/**
 * Where a signed-in person lands. The server's own answer wins (it names the organisation the request ran in);
 * otherwise their membership is entered directly. There is nothing to choose between: an installation holds one
 * organisation. (The local test server can hold several; the remembered one, or else the first, is entered.)
 */
export function entryFor(me: Pick<MeResponse, 'workspace' | 'workspaces'>, remembered: string | null): Entry {
  if (me.workspace) return { kind: 'workspace', workspaceId: me.workspace.workspaceId };
  if (me.workspaces.length === 0) return { kind: 'welcome' };
  const kept = me.workspaces.find((w) => w.workspaceId === remembered);
  return { kind: 'workspace', workspaceId: (kept ?? me.workspaces[0]!).workspaceId };
}
