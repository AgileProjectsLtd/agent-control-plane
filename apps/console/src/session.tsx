// SPDX-License-Identifier: Apache-2.0
// Who is signed in, which workspace they are working in and what their roles allow there.
import { createContext, useContext } from 'react';
import { ROLE_DEFINITIONS, type BuiltinRole, type Currency, type MeResponse, type Permission } from '@acp/contracts';

export type CurrentWorkspace = NonNullable<MeResponse['workspace']>;

export interface Session {
  me: MeResponse;
  workspace: CurrentWorkspace;
  currency: Currency;
  /** Held somewhere in this workspace. A use-case owner holds some permissions only for their own use cases. */
  can: (p: Permission) => boolean;
  canAny: (...p: Permission[]) => boolean;
  /** Held for this use case: across the workspace, or because the person is its named owner. */
  canFor: (p: Permission, useCase: { ownerEmail?: string } | undefined) => boolean;
  /** Held for every use case, not only the person's own. */
  canEverywhere: (p: Permission) => boolean;
  hasRole: (role: BuiltinRole) => boolean;
  /** Reads the person's details again (after their roles, the organisation or the setup checklist changed). */
  refresh: () => void;
  /** The local server: made-up identities, not real sign-in. */
  local: boolean;
  /** The public demo: made-up organisation, temporary session. */
  demo: boolean;
}

export const SessionContext = createContext<Session | null>(null);

export function useSession(): Session {
  const s = useContext(SessionContext);
  if (!s) throw new Error('session not available');
  return s;
}

/** What a set of roles allows, mirroring the server's check (which always has the final word). */
export function permissionCheck(roles: readonly BuiltinRole[], email: string | undefined) {
  const mine = email?.toLowerCase();
  const everywhere = (p: Permission) => roles.some((r) => ROLE_DEFINITIONS[r]?.permissions.includes(p));
  const owned = (p: Permission) => roles.some((r) => ROLE_DEFINITIONS[r]?.ownedPermissions?.includes(p));
  return {
    everywhere,
    forUseCase: (p: Permission, useCase: { ownerEmail?: string } | undefined) => everywhere(p) || (owned(p) && Boolean(mine && useCase?.ownerEmail && useCase.ownerEmail.toLowerCase() === mine)),
  };
}

export function makeSession(me: MeResponse, workspace: CurrentWorkspace, opts: { refresh: () => void; local: boolean; demo: boolean }): Session {
  const set = new Set(workspace.permissions);
  const check = permissionCheck(workspace.roles, me.email);
  return {
    me,
    workspace,
    currency: workspace.currency,
    ...opts,
    can: (p) => set.has(p),
    canAny: (...p) => p.some((x) => set.has(x)),
    canFor: (p, useCase) => set.has(p) && check.forUseCase(p, useCase),
    canEverywhere: (p) => set.has(p) && check.everywhere(p),
    hasRole: (role) => workspace.roles.includes(role),
  };
}
