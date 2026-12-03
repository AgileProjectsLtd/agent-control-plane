// SPDX-License-Identifier: Apache-2.0
import { useMemo } from 'react';
import type { AgentSummary } from '@acp/contracts';
import { useAsync } from '@acp/ui';
import { api } from '../api';
import { useSession } from '../session';

/**
 * Agent display names by id, for pages whose records only carry the id. Returns an empty map when the
 * signed-in role cannot read agents, so callers fall back to showing the id.
 */
export function useAgentNames(): Map<string, string> {
  const canRead = useSession().can('agents.read');
  const agents = useAsync(async () => (canRead ? api.data<AgentSummary[]>('/api/v1/agents?limit=200') : []), [canRead]);
  return useMemo(() => new Map((agents.data ?? []).map((a) => [a.agentId, a.name])), [agents.data]);
}
