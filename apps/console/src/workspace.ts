// SPDX-License-Identifier: Apache-2.0
// Which organisation's workspace this browser is working in. A person can belong to several; the choice is
// remembered here and sent with every request (see api.ts). The server decides whether it is allowed.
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
  /** Work in this workspace. */
  | { kind: 'workspace'; workspaceId: string }
  /** The person belongs to several workspaces and has to choose. */
  | { kind: 'choose' }
  /** The person belongs to none: offer their invitations and the form to set one up. */
  | { kind: 'welcome' };

/**
 * Where a signed-in person lands. The server's own answer wins (it names the workspace the request ran in);
 * otherwise a single membership is entered directly, and a remembered choice is used only while the person
 * still belongs to that workspace.
 */
export function entryFor(me: Pick<MeResponse, 'workspace' | 'workspaces'>, remembered: string | null): Entry {
  if (me.workspace) return { kind: 'workspace', workspaceId: me.workspace.workspaceId };
  if (me.workspaces.length === 0) return { kind: 'welcome' };
  if (me.workspaces.length === 1) return { kind: 'workspace', workspaceId: me.workspaces[0]!.workspaceId };
  const kept = me.workspaces.find((w) => w.workspaceId === remembered);
  return kept ? { kind: 'workspace', workspaceId: kept.workspaceId } : { kind: 'choose' };
}
