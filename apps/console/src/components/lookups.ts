// SPDX-License-Identifier: Apache-2.0
// Names for the things records refer to by reference: use cases, business units and people.
import { useMemo } from 'react';
import type { Member, UseCaseSummary, WorkspaceView } from '@acp/contracts';
import { useAsync } from '@acp/ui';
import { api } from '../api';

/** Every use case in the workspace, for lists that need names or choices. */
export function useAllUseCases(): { useCases: UseCaseSummary[]; loading: boolean; reload: () => void } {
  const r = useAsync(async () => (await api.all<UseCaseSummary>('/api/v1/use-cases?limit=200')).data, []);
  return { useCases: r.data ?? EMPTY, loading: r.loading && !r.data, reload: r.reload };
}
const EMPTY: UseCaseSummary[] = [];

export function useWorkspaceView() {
  return useAsync(() => api.data<WorkspaceView>('/api/v1/workspace'), []);
}

/** Business unit names by reference. A unit that has since been removed is shown by its reference. */
export function useBusinessUnits(): { units: Array<{ id: string; name: string }>; unitName: (id: string | undefined) => string } {
  const { data } = useWorkspaceView();
  return useMemo(() => {
    const units = data?.organisation.businessUnits ?? [];
    const names = new Map(units.map((u) => [u.id, u.name]));
    return { units, unitName: (id: string | undefined) => (id ? (names.get(id) ?? id) : '—') };
  }, [data]);
}

/** How to name the people in this workspace. Someone who has left is "a former member". */
export function usePeople(): { members: Member[]; personName: (userId: string | undefined) => string; reload: () => void } {
  const { data, reload } = useAsync(() => api.data<Member[]>('/api/v1/members'), []);
  return useMemo(() => {
    const members = data ?? [];
    const names = new Map(members.map((m) => [m.userId, m.displayName || m.email]));
    return { members, reload, personName: (userId: string | undefined) => (!userId ? '—' : userId === 'system' ? 'Agent Control Plane' : (names.get(userId) ?? 'A former member')) };
  }, [data, reload]);
}
