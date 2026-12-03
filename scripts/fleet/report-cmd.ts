// SPDX-License-Identifier: Apache-2.0
// `pnpm fleet report [--wait]`: collects the agents' own log lines, ACP's view (as the reviewer) and the Bedrock
// log reconciliation record, runs the checks and writes .acp/fleet/<name>-report.{json,md}.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { GetItemCommand } from '@aws-sdk/client-dynamodb';
import { physicalTableName } from '@acp/contracts';
import { CliError } from '../lib/io';
import type { FleetArgs } from './args';
import type { FleetClients } from './aws';
import { collectObservation } from './collect';
import { persist, refreshOutputs, stateFor, type FleetDeps } from './deps';
import { DEFAULT_LIMITS } from './documents';
import { buildReport, reportMarkdown, type FleetObservation, type FleetReport } from './report';
import { fetchAgentLogs } from './runtime';
import { planSchedules } from './schedule';
import { humans } from './session';

const WAIT_LIMIT_MS = 20 * 60_000;

/** INSTALLATION / BEDROCK_LOGS from the registry table (written by each reconciled log batch). */
export async function reconciliationRecord(aws: FleetClients, name: string): Promise<FleetObservation['reconciliation']> {
  const r = await aws.dynamodb.send(new GetItemCommand({ TableName: physicalTableName(name, 'registry'), Key: { pk: { S: 'INSTALLATION' }, sk: { S: 'BEDROCK_LOGS' } }, ConsistentRead: true }));
  const item = r.Item as Record<string, { S?: string; M?: Record<string, { N?: string }> }> | undefined;
  if (!item) return undefined;
  const summary = Object.fromEntries(Object.entries(item.lastSummary?.M ?? {}).map(([k, v]) => [k, Number(v.N ?? 0)]));
  return { lastRecordAt: item.lastRecordAt?.S, lastSummary: summary };
}

export function printReport(deps: FleetDeps, r: FleetReport): void {
  deps.io.log(reportMarkdown(r));
  deps.io.log(`OVERALL: ${r.overall}${r.overall === 'FAIL' ? ` (${r.checks.filter((c) => c.severity === 'fail').map((c) => c.id).join(', ')})` : ''}`);
}

export async function report(deps: FleetDeps, a: FleetArgs): Promise<boolean> {
  const s = stateFor(deps, a);
  if (!s.run) throw new CliError('no run recorded; "pnpm fleet start" first');
  const aws = deps.aws(s.region, a.profile ?? s.profile);
  await refreshOutputs(aws, s);
  const h = humans(aws, s, persist(deps));
  const plan = planSchedules(s.agents.map((x) => ({ agentId: x.agentId, aliasArn: x.aliasArn ?? '' })), new Date(s.run.startedAt), s.run.minutes);
  const began = Date.now();
  for (;;) {
    const now = deps.now();
    const obs = await collectObservation(h.reviewer, {
      installation: s.name,
      startedAt: s.run.startedAt,
      notAfter: s.run.notAfter,
      now,
      agents: plan.schedules.map((x) => ({ agentId: x.agentId, expectedRuns: x.expectedRuns, maxRuns: x.maxRuns })),
      logs: (agentId) => fetchAgentLogs(aws.logs, agentId, Date.parse(s.run!.startedAt) - 60_000, now.getTime()),
      reconciliation: await reconciliationRecord(aws, s.name),
      budget: { perAgentProductionMicroUsd: DEFAULT_LIMITS.productionMonthlyMicroUsd, organisationMicroUsd: DEFAULT_LIMITS.organisationMonthlyMicroUsd },
    });
    const r = buildReport(obs);
    const settled = now.getTime() > Date.parse(s.run.notAfter) + 2 * 60_000;
    if (!a.wait || (settled && r.logCoverage >= 1) || Date.now() - began > WAIT_LIMIT_MS) {
      writeFileSync(join(deps.stateDir, `${s.name}-report.json`), `${JSON.stringify({ report: r, observation: obs }, null, 2)}\n`, { mode: 0o600 });
      writeFileSync(join(deps.stateDir, `${s.name}-report.md`), reportMarkdown(r), { mode: 0o600 });
      printReport(deps, r);
      deps.io.log(`Written: ${join(deps.stateDir, `${s.name}-report.json`)} and .md`);
      if (a.wait && r.logCoverage < 1) deps.io.warn('Bedrock invocation logs had not all been reconciled when waiting stopped; re-run "pnpm fleet report" later.');
      return r.overall === 'PASS';
    }
    deps.io.log(`  waiting: ${settled ? `${Math.round(r.logCoverage * 100)}% of calls matched to Bedrock logs` : 'run window still open'}; next check in 60 s`);
    await deps.sleep(60_000);
  }
}
