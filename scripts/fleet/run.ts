// SPDX-License-Identifier: Apache-2.0
// `pnpm fleet start | status | stop`: the bounded run window and its kill switch.
import { DeleteFunctionConcurrencyCommand } from '@aws-sdk/client-lambda';
import { CliError } from '../lib/io';
import type { FleetArgs } from './args';
import { persist, stateFor, type FleetDeps } from './deps';
import { createSchedules, deleteSchedules, fetchAgentLogs, freezeFunctions, invokeNow, listScheduleNames } from './runtime';
import { planSchedules } from './schedule';
import type { FleetState } from './state';

const functionName = (agentId: string) => `${agentId}-prod`;

function readyAgents(s: FleetState) {
  if (!s.steps.activate || !s.stack) throw new CliError(`fleet "${s.name}" is not ready; finish "pnpm fleet up" first`);
  return s.agents.map((a) => {
    if (!a.aliasArn) throw new CliError(`${a.agentId} has no alias recorded`);
    return { agentId: a.agentId, aliasArn: a.aliasArn };
  });
}

export async function start(deps: FleetDeps, a: FleetArgs): Promise<void> {
  const s = stateFor(deps, a);
  const agents = readyAgents(s);
  const aws = deps.aws(s.region, a.profile ?? s.profile);
  const now = deps.now();
  if (s.run && !s.run.stoppedAt && Date.parse(s.run.notAfter) > now.getTime()) throw new CliError(`a run is in progress until ${s.run.notAfter}; use "pnpm fleet stop" first`);
  const leftover = await listScheduleNames(aws.scheduler, s.stack!.scheduleGroupName);
  if (leftover.length) throw new CliError(`schedule group ${s.stack!.scheduleGroupName} still has ${leftover.length} schedules; run "pnpm fleet stop" first`);
  // Undo a previous "stop" (reserved concurrency 0).
  for (const ag of agents) await aws.lambda.send(new DeleteFunctionConcurrencyCommand({ FunctionName: functionName(ag.agentId) }));
  const plan = planSchedules(agents, now, a.minutes);
  s.run = { startedAt: plan.startedAt, notAfter: plan.notAfter, minutes: plan.minutes, schedules: [] };
  persist(deps)(s);
  s.run.schedules = await createSchedules(aws.scheduler, plan, s.stack!.scheduleGroupName, s.stack!.schedulerRoleArn);
  persist(deps)(s);
  await invokeNow(aws.lambda, plan);
  deps.io.log(`Started ${agents.length} agents at ${plan.startedAt}; nothing runs at or after ${plan.notAfter} (${plan.minutes} min).`);
  for (const x of plan.schedules) deps.io.log(`  ${x.agentId}: ${x.expression}, ${x.input.callsPerRun} call(s)/run, ~${x.expectedRuns} runs`);
  deps.io.log(`Expected ≈ ${plan.expectedRuns} runs and ≈ ${plan.expectedCalls} model calls (at most ${plan.maxCalls}). Scheduler timing is approximate.`);
  deps.io.log(`Then: pnpm fleet report --name ${s.name} --wait`);
}

export async function status(deps: FleetDeps, a: FleetArgs): Promise<void> {
  const s = stateFor(deps, a);
  const aws = deps.aws(s.region, a.profile ?? s.profile);
  const steps = Object.keys(s.steps);
  deps.io.log(`Fleet "${s.name}" in ${s.account ?? '?'} / ${s.region}: ${s.agents.length} agents; steps done: ${steps.join(', ') || 'none'}`);
  if (!s.run) return void deps.io.log('No run started yet.');
  const left = Math.max(0, Date.parse(s.run.notAfter) - deps.now().getTime());
  deps.io.log(`Run ${s.run.startedAt} → ${s.run.notAfter}: ${left ? `${Math.ceil(left / 1000)} s left` : 'finished'}`);
  if (s.stack) deps.io.log(`Schedules present: ${(await listScheduleNames(aws.scheduler, s.stack.scheduleGroupName)).length}`);
  let calls = 0;
  let ok = 0;
  let runs = 0;
  for (const ag of s.agents) {
    const l = await fetchAgentLogs(aws.logs, ag.agentId, Date.parse(s.run.startedAt) - 60_000, deps.now().getTime());
    calls += l.calls.length;
    ok += l.calls.filter((c) => c.status === 'succeeded').length;
    runs += l.runs.length;
  }
  deps.io.log(`Agent logs so far: ${runs} runs, ${calls} calls (${ok} succeeded).`);
}

export async function stop(deps: FleetDeps, a: FleetArgs, s: FleetState = stateFor(deps, a)): Promise<void> {
  const aws = deps.aws(s.region, a.profile ?? s.profile);
  if (s.stack) {
    const deleted = await deleteSchedules(aws.scheduler, s.stack.scheduleGroupName);
    deps.io.log(`Deleted ${deleted.length} schedules from ${s.stack.scheduleGroupName}.`);
  }
  const deployed = s.agents.filter((x) => x.functionArn).map((x) => functionName(x.agentId));
  if (deployed.length) {
    await freezeFunctions(aws.lambda, deployed);
    deps.io.log(`Reserved concurrency 0 on ${deployed.length} functions (no new invocations; "start" removes it).`);
  }
  if (s.run && !s.run.stoppedAt) {
    s.run.stoppedAt = deps.now().toISOString();
    persist(deps)(s);
  }
}
