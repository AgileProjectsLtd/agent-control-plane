// SPDX-License-Identifier: Apache-2.0
// ACP's view of the fleet, read through the human API as the reviewer (CTO): runs, permits (run detail actions),
// circuit breakers and model-usage audit events. Shapes follow packages/core/src/api/handlers.ts.
import type { AcpPermit, AcpRun, AgentObservation, AuditLite, FleetObservation } from './report';
import { expectOk, type Api } from './release';
import type { AgentLogs } from './runtime';

const day = (iso: string) => iso.slice(0, 10);

async function pages<T>(api: Api, path: string, label: string): Promise<T[]> {
  const out: T[] = [];
  let cursor: string | undefined;
  for (let i = 0; i < 100; i++) {
    const r = await api.get(`${path}${path.includes('?') ? '&' : '?'}limit=200${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
    out.push(...((expectOk(r, 200, label) as unknown as T[]) ?? []));
    cursor = (r.body as { meta?: { nextCursor?: string } })?.meta?.nextCursor;
    if (!cursor) break;
  }
  return out;
}

export interface AcpAgentView {
  acpRuns: AcpRun[];
  permits: AcpPermit[];
  breakerTripped: boolean;
  breakerReason?: string;
}

export async function collectAgent(reviewer: Api, agentId: string, sinceIso: string): Promise<AcpAgentView> {
  const since = Date.parse(sinceIso) - 60_000;
  const runs = (await pages<AcpRun>(reviewer, `/api/v1/agents/${agentId}/runs?stage=production`, `${agentId}: runs`)).filter((r) => Date.parse(r.startedAt) >= since);
  const permits: AcpPermit[] = [];
  for (const run of runs) {
    const detail = expectOk(await reviewer.get(`/api/v1/runs/${run.runId}`), 200, `${agentId}: run ${run.runId}`) as { actions?: Array<AcpPermit & { type?: string }> };
    for (const a of detail.actions ?? []) if (a.type === 'model') permits.push({ actionId: a.actionId, runId: a.runId, status: a.status, reason: a.reason, createdAt: a.createdAt, loggedRequestId: a.loggedRequestId, usage: a.usage });
  }
  const breaker = expectOk(await reviewer.get(`/api/v1/agents/${agentId}/model-breaker`), 200, `${agentId}: breaker`) as { production?: { tripped?: boolean; reason?: string } };
  return { acpRuns: runs, permits, breakerTripped: breaker.production?.tripped === true, breakerReason: breaker.production?.reason };
}

/** Model usage violations and breaker trips for the fleet's agents from `sinceIso` to today (UTC days). */
export async function collectAudit(reviewer: Api, agentIds: string[], sinceIso: string, nowIso: string): Promise<AuditLite[]> {
  const ids = new Set(agentIds);
  const out: AuditLite[] = [];
  for (const action of ['model.usage.violation', 'model.breaker.trip']) {
    const events = await pages<AuditLite>(reviewer, `/api/v1/audit?action=${action}&from=${day(sinceIso)}&to=${day(nowIso)}`, `audit ${action}`);
    out.push(...events.filter((e) => !e.agentId || ids.has(e.agentId)).map((e) => ({ action: e.action, agentId: e.agentId, reason: e.reason, at: e.at, details: e.details })));
  }
  return out;
}

export async function collectObservation(
  reviewer: Api,
  input: { installation: string; startedAt: string; notAfter: string; now: Date; agents: Array<{ agentId: string; expectedRuns?: number; maxRuns?: number }>; logs: (agentId: string) => Promise<AgentLogs>; reconciliation?: FleetObservation['reconciliation']; budget: FleetObservation['budget'] },
): Promise<FleetObservation> {
  const agents: AgentObservation[] = [];
  for (const a of input.agents) {
    const [acp, logs] = [await collectAgent(reviewer, a.agentId, input.startedAt), await input.logs(a.agentId)];
    agents.push({ agentId: a.agentId, ...logs, ...acp, expectedRuns: a.expectedRuns, maxRuns: a.maxRuns });
  }
  return {
    installation: input.installation,
    startedAt: input.startedAt,
    notAfter: input.notAfter,
    collectedAt: input.now.toISOString(),
    agents,
    audit: await collectAudit(reviewer, input.agents.map((a) => a.agentId), input.startedAt, input.now.toISOString()),
    reconciliation: input.reconciliation,
    budget: input.budget,
  };
}
