// SPDX-License-Identifier: Apache-2.0
import { createContext, useContext } from 'react';
import type { MeResponse, Permission } from '@acp/contracts';

export interface Session {
  me: MeResponse;
  can: (p: Permission) => boolean;
  canAny: (...p: Permission[]) => boolean;
  refresh: () => void;
  local: boolean;
}

export const SessionContext = createContext<Session | null>(null);

export function useSession(): Session {
  const s = useContext(SessionContext);
  if (!s) throw new Error('session not available');
  return s;
}

export function makeSession(me: MeResponse, refresh: () => void, local: boolean): Session {
  const set = new Set(me.permissions);
  return { me, refresh, local, can: (p) => set.has(p), canAny: (...p) => p.some((x) => set.has(x)) };
}
