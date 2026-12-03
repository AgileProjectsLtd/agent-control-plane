// SPDX-License-Identifier: Apache-2.0
// Pure report checks: what the agents say they did (their own JSON log lines) against what ACP recorded
// (runs, permits, usage, breaker, audit) and what Bedrock's invocation logs confirmed (permit loggedRequestId,
// tokensSource invocation_log, model.usage.violation audit events).

export interface CallLog {
  agentId: string;
  runId: string | null;
  permitId: string | null;
  providerRequestId: string | null;
  status: 'succeeded' | 'failed' | 'denied';
  reason?: string;
  inputTokens: number;
  outputTokens: number;
  at: string;
}
export interface RunLog {
  agentId: string;
  runId: string | null;
  status: 'completed' | 'failed';
  calls: number;
  at: string;
}
export interface AcpPermit {
  actionId: string;
  runId: string;
  status: string;
  reason?: string;
  createdAt?: string;
  loggedRequestId?: string;
  usage?: { inputTokens: number; outputTokens: number; costMicroUsd: number; tokensSource: string };
}
export interface AcpRun {
  runId: string;
  status: string;
  startedAt: string;
  completedAt?: string;
  costMicroUsd: number;
  modelCalls: number;
}
export interface AuditLite {
  action: string;
  agentId?: string;
  reason?: string;
  at: string;
  details?: Record<string, unknown>;
}
export interface AgentObservation {
  agentId: string;
  calls: CallLog[];
  runs: RunLog[];
  skipped: number;
  acpRuns: AcpRun[];
  permits: AcpPermit[];
  breakerTripped: boolean;
  breakerReason?: string;
  expectedRuns?: number;
  maxRuns?: number;
}
export interface FleetObservation {
  installation: string;
  startedAt: string;
  notAfter: string;
  collectedAt: string;
  agents: AgentObservation[];
  audit: AuditLite[];
  reconciliation?: { lastRecordAt?: string; lastSummary?: Record<string, number> };
  budget: { perAgentProductionMicroUsd: number; organisationMicroUsd: number };
}

export type Severity = 'pass' | 'warn' | 'fail';
export interface Check {
  id: string;
  severity: Severity;
  detail: string;
}
export interface AgentRow {
  agentId: string;
  runs: number;
  acpRuns: number;
  calls: number;
  succeeded: number;
  denied: number;
  failed: number;
  inputTokens: number;
  outputTokens: number;
  costMicroUsd: number;
  logsReconciled: number;
  breaker: string;
}
export interface FleetReport {
  installation: string;
  window: { startedAt: string; notAfter: string };
  collectedAt: string;
  overall: 'PASS' | 'FAIL';
  checks: Check[];
  rows: AgentRow[];
  totals: { runs: number; calls: number; succeeded: number; inputTokens: number; outputTokens: number; costMicroUsd: number; logsReconciled: number };
  logCoverage: number;
}

const sum = <T>(xs: T[], f: (x: T) => number) => xs.reduce((n, x) => n + f(x), 0);
const list = (xs: string[], max = 8) => (xs.length > max ? `${xs.slice(0, max).join('; ')} … (+${xs.length - max})` : xs.join('; '));

function check(id: string, problems: string[], ok: string, severity: Severity = 'fail'): Check {
  return problems.length ? { id, severity, detail: list(problems) } : { id, severity: 'pass', detail: ok };
}

/** Bedrock log has been matched to a permit (or settled it). */
export const logArrived = (p: AcpPermit | undefined) => Boolean(p && (p.loggedRequestId || p.usage?.tokensSource === 'invocation_log'));

export function buildReport(o: FleetObservation): FleetReport {
  const notAfter = Date.parse(o.notAfter);
  const startedAt = Date.parse(o.startedAt);
  const permitIndex = new Map(o.agents.flatMap((a) => a.permits.map((p) => [`${a.agentId}/${p.actionId}`, p] as const)));
  const violationsByPermit = new Set(o.audit.filter((e) => e.action === 'model.usage.violation').map((e) => String(e.details?.detail ?? '')));
  const missingPermit: string[] = [];
  const tokenMismatch: string[] = [];
  const logMismatch: string[] = [];
  const afterDeadline: string[] = [];
  const overBudget: string[] = [];
  const unfinished: string[] = [];
  const denied: string[] = [];
  const failed: string[] = [];
  const tooMany: string[] = [];
  let reconciled = 0;
  let succeededCalls = 0;

  for (const a of o.agents) {
    for (const c of a.calls) {
      const t = Date.parse(c.at);
      if (t >= notAfter && c.status !== 'denied') afterDeadline.push(`${a.agentId} call at ${c.at}`);
      if (c.status === 'denied') denied.push(`${a.agentId}: ${c.reason ?? 'denied'}`);
      if (c.status === 'failed') failed.push(`${a.agentId}: ${c.reason ?? 'failed'}`);
      if (c.status !== 'succeeded') continue;
      succeededCalls++;
      const p = c.permitId ? permitIndex.get(`${a.agentId}/${c.permitId}`) : undefined;
      if (!p) {
        missingPermit.push(`${a.agentId}: call at ${c.at} (permit ${c.permitId ?? 'none'})`);
        continue;
      }
      if (!p.usage || p.usage.inputTokens !== c.inputTokens || p.usage.outputTokens !== c.outputTokens) {
        tokenMismatch.push(`${a.agentId}/${p.actionId}: agent ${c.inputTokens}/${c.outputTokens}, ACP ${p.usage?.inputTokens ?? '-'}/${p.usage?.outputTokens ?? '-'} (${p.usage?.tokensSource ?? 'no usage'})`);
      }
      if (logArrived(p)) {
        reconciled++;
        if ([...violationsByPermit].some((d) => d.includes(p.actionId))) logMismatch.push(`${a.agentId}/${p.actionId}: Bedrock log tokens differ from the report`);
        if (p.loggedRequestId && c.providerRequestId && p.loggedRequestId !== c.providerRequestId) logMismatch.push(`${a.agentId}/${p.actionId}: logged request ${p.loggedRequestId} ≠ agent's ${c.providerRequestId}`);
      }
    }
    for (const r of a.acpRuns) {
      const t = Date.parse(r.startedAt);
      if (t >= notAfter || t < startedAt - 60_000) afterDeadline.push(`${a.agentId} ACP run ${r.runId} started ${r.startedAt}`);
      if (r.status === 'running' || r.status === 'unknown') unfinished.push(`${a.agentId}/${r.runId} ${r.status}`);
    }
    for (const p of a.permits) if (p.createdAt && Date.parse(p.createdAt) >= notAfter) afterDeadline.push(`${a.agentId} permit ${p.actionId} at ${p.createdAt}`);
    const cost = sum(a.acpRuns, (r) => r.costMicroUsd);
    if (cost > o.budget.perAgentProductionMicroUsd) overBudget.push(`${a.agentId}: ${cost} > ${o.budget.perAgentProductionMicroUsd} micro-USD`);
    if (a.maxRuns !== undefined && a.acpRuns.length > a.maxRuns) tooMany.push(`${a.agentId}: ${a.acpRuns.length} runs > ${a.maxRuns}`);
  }
  const totalCost = sum(o.agents, (a) => sum(a.acpRuns, (r) => r.costMicroUsd));
  if (totalCost > o.budget.organisationMicroUsd) overBudget.push(`fleet total ${totalCost} > organisation ${o.budget.organisationMicroUsd} micro-USD`);
  const unpermitted = o.audit.filter((e) => e.action === 'model.usage.violation' && e.reason === 'unpermitted_model_call').map((e) => `${e.agentId ?? '?'} at ${e.at}`);
  const trips = [...o.agents.filter((a) => a.breakerTripped).map((a) => `${a.agentId}: ${a.breakerReason ?? 'tripped'}`), ...o.audit.filter((e) => e.action === 'model.breaker.trip').map((e) => `audit ${e.agentId ?? '?'} ${e.reason ?? ''} at ${e.at}`)];
  const otherViolations = o.audit.filter((e) => e.action === 'model.usage.violation' && e.reason !== 'unpermitted_model_call').map((e) => `${e.agentId ?? '?'}: ${e.reason ?? ''}`);
  const coverage = succeededCalls ? reconciled / succeededCalls : 1;

  const checks: Check[] = [
    { id: 'activity', severity: succeededCalls > 0 ? 'pass' : 'fail', detail: `${succeededCalls} successful model calls reported by agents` },
    check('permit-for-every-call', missingPermit, 'every successful agent call has an ACP permit'),
    check('usage-reported', tokenMismatch, 'ACP usage equals the tokens each agent reported'),
    check('bedrock-log-tokens', [...logMismatch, ...otherViolations], 'no difference between Bedrock invocation logs and agent reports'),
    check('no-unpermitted-calls', unpermitted, 'no Bedrock call without a valid permit'),
    check('no-breaker-trip', trips, 'no model circuit breaker tripped'),
    check('within-budget', overBudget, `spend ${totalCost} micro-USD within budgets`),
    check('nothing-after-deadline', afterDeadline, `no run or call at or after ${o.notAfter}`),
    check('run-count', tooMany, 'run counts within the schedule plan'),
    check('runs-closed', unfinished, 'every ACP run is closed', 'warn'),
    check('no-denials', denied, 'no permit denied', 'warn'),
    check('no-model-errors', failed, 'no Bedrock call failed', 'warn'),
    { id: 'log-reconciliation', severity: coverage >= 1 ? 'pass' : 'warn', detail: `${reconciled}/${succeededCalls} calls matched to Bedrock invocation logs${o.reconciliation?.lastRecordAt ? `; last log batch ${o.reconciliation.lastRecordAt}` : '; no log batch processed yet'}` },
  ];
  const rows: AgentRow[] = o.agents.map((a) => ({
    agentId: a.agentId,
    runs: a.runs.length,
    acpRuns: a.acpRuns.length,
    calls: a.calls.length,
    succeeded: a.calls.filter((c) => c.status === 'succeeded').length,
    denied: a.calls.filter((c) => c.status === 'denied').length,
    failed: a.calls.filter((c) => c.status === 'failed').length,
    inputTokens: sum(a.calls, (c) => c.inputTokens),
    outputTokens: sum(a.calls, (c) => c.outputTokens),
    costMicroUsd: sum(a.acpRuns, (r) => r.costMicroUsd),
    logsReconciled: a.permits.filter(logArrived).length,
    breaker: a.breakerTripped ? `TRIPPED (${a.breakerReason ?? '?'})` : 'ok',
  }));
  return {
    installation: o.installation,
    window: { startedAt: o.startedAt, notAfter: o.notAfter },
    collectedAt: o.collectedAt,
    overall: checks.some((c) => c.severity === 'fail') ? 'FAIL' : 'PASS',
    checks,
    rows,
    totals: { runs: sum(rows, (r) => r.acpRuns), calls: sum(rows, (r) => r.calls), succeeded: succeededCalls, inputTokens: sum(rows, (r) => r.inputTokens), outputTokens: sum(rows, (r) => r.outputTokens), costMicroUsd: totalCost, logsReconciled: reconciled },
    logCoverage: coverage,
  };
}

export function reportMarkdown(r: FleetReport): string {
  const usd = (micro: number) => `$${(micro / 1e6).toFixed(6)}`;
  return [
    `# Fleet report: ${r.installation} — ${r.overall}`,
    '',
    `Window ${r.window.startedAt} → ${r.window.notAfter}; collected ${r.collectedAt}.`,
    '',
    '| Check | Result | Detail |',
    '|---|---|---|',
    ...r.checks.map((c) => `| ${c.id} | ${c.severity.toUpperCase()} | ${c.detail.replace(/\|/g, '\\|')} |`),
    '',
    '| Agent | Runs (agent/ACP) | Calls ok/denied/failed | Tokens in/out | Cost | Logs matched | Breaker |',
    '|---|---|---|---|---|---|---|',
    ...r.rows.map((x) => `| ${x.agentId} | ${x.runs}/${x.acpRuns} | ${x.succeeded}/${x.denied}/${x.failed} | ${x.inputTokens}/${x.outputTokens} | ${usd(x.costMicroUsd)} | ${x.logsReconciled} | ${x.breaker} |`),
    '',
    `Totals: ${r.totals.runs} runs, ${r.totals.succeeded}/${r.totals.calls} successful calls, ${r.totals.inputTokens}/${r.totals.outputTokens} tokens, ${usd(r.totals.costMicroUsd)} (ACP-computed from configured prices; AWS bills separately), ${Math.round(r.logCoverage * 100)}% matched to Bedrock logs.`,
    '',
  ].join('\n');
}
