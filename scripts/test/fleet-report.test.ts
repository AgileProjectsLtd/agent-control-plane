// Fleet report checks on synthetic observations: a clean run passes; each failure mode is reported.
import { describe, expect, it } from 'vitest';
import { buildReport, reportMarkdown, type AgentObservation, type FleetObservation } from '../fleet/report';

const T0 = '2026-12-03T10:00:00.000Z';
const END = '2026-12-03T10:10:00.000Z';
const at = (min: number) => new Date(Date.parse(T0) + min * 60_000).toISOString();

function agent(id: string, n = 2): AgentObservation {
  const calls = Array.from({ length: n }, (_, i) => ({ agentId: id, runId: `run_${id}_${i}`, permitId: `act_${id}_${i}`, providerRequestId: `req_${id}_${i}`, status: 'succeeded' as const, inputTokens: 20 + i, outputTokens: 50 + i, at: at(i + 1) }));
  return {
    agentId: id,
    calls,
    runs: calls.map((c) => ({ agentId: id, runId: c.runId, status: 'completed' as const, calls: 1, at: c.at })),
    skipped: 0,
    acpRuns: calls.map((c) => ({ runId: c.runId!, status: 'succeeded', startedAt: c.at, completedAt: c.at, costMicroUsd: 11, modelCalls: 1 })),
    permits: calls.map((c) => ({ actionId: c.permitId!, runId: c.runId!, status: 'succeeded', createdAt: c.at, loggedRequestId: c.providerRequestId!, usage: { inputTokens: c.inputTokens, outputTokens: c.outputTokens, costMicroUsd: 11, tokensSource: 'agent_reported' } })),
    breakerTripped: false,
    maxRuns: 12,
  };
}

function obs(agents: AgentObservation[], extra: Partial<FleetObservation> = {}): FleetObservation {
  return { installation: 'fleet', startedAt: T0, notAfter: END, collectedAt: at(20), agents, audit: [], reconciliation: { lastRecordAt: at(15) }, budget: { perAgentProductionMicroUsd: 5_000_000, organisationMicroUsd: 50_000_000 }, ...extra };
}
const failed = (o: FleetObservation) => buildReport(o).checks.filter((c) => c.severity === 'fail').map((c) => c.id);

describe('fleet report checks', () => {
  it('passes a clean, fully reconciled run', () => {
    const r = buildReport(obs([agent('fleet-01'), agent('fleet-02', 3)]));
    expect(r.overall).toBe('PASS');
    expect(r.totals).toMatchObject({ succeeded: 5, logsReconciled: 5, costMicroUsd: 55 });
    expect(r.logCoverage).toBe(1);
    expect(reportMarkdown(r)).toMatch(/fleet-02 \| 3\/3 \| 3\/0\/0/);
  });

  it('fails a successful call without a permit, and usage that differs from the agent report', () => {
    const a = agent('fleet-01');
    a.calls[0]!.permitId = null;
    a.permits[1]!.usage!.outputTokens = 999;
    expect(failed(obs([a]))).toEqual(['permit-for-every-call', 'usage-reported']);
  });

  it('fails unpermitted calls and breaker trips seen in audit or breaker state', () => {
    const a = agent('fleet-01');
    a.breakerTripped = true;
    a.breakerReason = 'unpermitted_model_call';
    const audit = [{ action: 'model.usage.violation', agentId: 'fleet-01', reason: 'unpermitted_model_call', at: at(3) }, { action: 'model.breaker.trip', agentId: 'fleet-01', reason: 'unpermitted_model_call', at: at(3) }];
    expect(failed(obs([a], { audit }))).toEqual(['no-unpermitted-calls', 'no-breaker-trip']);
  });

  it('fails Bedrock log mismatches (underreported usage, different request id)', () => {
    const a = agent('fleet-01');
    a.permits[0]!.loggedRequestId = 'other-request';
    const audit = [{ action: 'model.usage.violation', agentId: 'fleet-01', reason: 'usage_underreported', at: at(4), details: { detail: `permit ${a.permits[1]!.actionId}: 90 tokens logged by Bedrock, 71 reported` } }];
    const r = buildReport(obs([a], { audit }));
    expect(r.checks.find((c) => c.id === 'bedrock-log-tokens')).toMatchObject({ severity: 'fail' });
    expect(r.checks.find((c) => c.id === 'bedrock-log-tokens')!.detail).toMatch(/other-request.*|underreported/);
  });

  it('fails anything at or after notAfter, over-budget spend and too many runs', () => {
    const a = agent('fleet-01');
    a.calls.push({ ...a.calls[0]!, permitId: a.permits[0]!.actionId, at: END });
    a.acpRuns[0]!.costMicroUsd = 6_000_000;
    a.maxRuns = 1;
    expect(failed(obs([a]))).toEqual(['within-budget', 'nothing-after-deadline', 'run-count']);
  });

  it('warns (does not fail) for denials, model errors, open runs and logs not yet reconciled', () => {
    const a = agent('fleet-01');
    a.calls.push({ agentId: 'fleet-01', runId: 'run_x', permitId: null, providerRequestId: null, status: 'denied', reason: 'budget_exceeded', inputTokens: 0, outputTokens: 0, at: at(5) });
    a.calls.push({ agentId: 'fleet-01', runId: 'run_y', permitId: 'act_y', providerRequestId: null, status: 'failed', reason: 'ThrottlingException', inputTokens: 0, outputTokens: 0, at: at(5) });
    a.acpRuns[0]!.status = 'running';
    a.permits[0]!.loggedRequestId = undefined;
    const r = buildReport(obs([a]));
    expect(r.overall).toBe('PASS');
    expect(r.checks.filter((c) => c.severity === 'warn').map((c) => c.id)).toEqual(['runs-closed', 'no-denials', 'no-model-errors', 'log-reconciliation']);
    expect(r.logCoverage).toBe(0.5);
  });

  it('fails when nothing happened at all', () => {
    expect(failed(obs([{ ...agent('fleet-01', 0) }]))).toEqual(['activity']);
  });
});
