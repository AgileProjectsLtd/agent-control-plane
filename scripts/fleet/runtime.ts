// SPDX-License-Identifier: Apache-2.0
// The run window on AWS: EventBridge Scheduler schedules in the FleetStack's group, an immediate asynchronous
// invoke per agent, the kill switch (delete schedules + reserved concurrency 0) and the agents' own log lines.
import { CreateScheduleCommand, DeleteScheduleCommand, ListSchedulesCommand } from '@aws-sdk/client-scheduler';
import { FilterLogEventsCommand } from '@aws-sdk/client-cloudwatch-logs';
import { InvokeCommand, PutFunctionConcurrencyCommand } from '@aws-sdk/client-lambda';
import type { Sendable } from '../lib/aws';
import type { CallLog, RunLog } from './report';
import type { SchedulePlan } from './schedule';

export async function createSchedules(scheduler: Sendable, plan: SchedulePlan, groupName: string, roleArn: string): Promise<string[]> {
  const names: string[] = [];
  for (const s of plan.schedules) {
    await scheduler.send(
      new CreateScheduleCommand({
        Name: s.name,
        GroupName: groupName,
        ScheduleExpression: s.expression,
        StartDate: new Date(plan.startedAt),
        EndDate: new Date(plan.notAfter),
        FlexibleTimeWindow: { Mode: 'OFF' },
        ActionAfterCompletion: 'DELETE',
        State: 'ENABLED',
        Description: `ACP fleet test ${s.agentId}: ${s.input.callsPerRun} call(s) per run until ${plan.notAfter}`,
        Target: { Arn: s.aliasArn, RoleArn: roleArn, Input: JSON.stringify(s.input), RetryPolicy: { MaximumRetryAttempts: 0 } },
      }),
    );
    names.push(s.name);
  }
  return names;
}

/** Starts every agent once now (asynchronous invoke of the alias; the alias drops events older than 2 minutes). */
export async function invokeNow(lambda: Sendable, plan: SchedulePlan): Promise<void> {
  for (const s of plan.schedules) {
    await lambda.send(new InvokeCommand({ FunctionName: s.aliasArn, InvocationType: 'Event', Payload: new TextEncoder().encode(JSON.stringify({ ...s.input, runKey: `fleet-start-${s.agentId}-${plan.startedAt}` })) }));
  }
}

export async function listScheduleNames(scheduler: Sendable, groupName: string): Promise<string[]> {
  const names: string[] = [];
  let NextToken: string | undefined;
  do {
    const r = await scheduler.send(new ListSchedulesCommand({ GroupName: groupName, NextToken, MaxResults: 100 }));
    names.push(...((r.Schedules ?? []) as Array<{ Name: string }>).map((s) => s.Name));
    NextToken = r.NextToken;
  } while (NextToken);
  return names;
}

export async function deleteSchedules(scheduler: Sendable, groupName: string): Promise<string[]> {
  const names = await listScheduleNames(scheduler, groupName);
  for (const Name of names) {
    try {
      await scheduler.send(new DeleteScheduleCommand({ Name, GroupName: groupName }));
    } catch (e) {
      if ((e as Error).name !== 'ResourceNotFoundException') throw e;
    }
  }
  return names;
}

/** Kill switch: reserved concurrency 0 stops new invocations of the function (all versions and aliases). */
export async function freezeFunctions(lambda: Sendable, functionNames: string[]): Promise<void> {
  for (const FunctionName of functionNames) await lambda.send(new PutFunctionConcurrencyCommand({ FunctionName, ReservedConcurrentExecutions: 0 }));
}

/** Parses one CloudWatch Logs message from the agent: text-format Lambda lines prefix the JSON, JSON-format wraps it. */
export function parseFleetLine(message: string): Record<string, unknown> | undefined {
  const i = message.indexOf('{');
  if (i < 0) return undefined;
  let v: unknown;
  try {
    v = JSON.parse(message.slice(i).trim());
  } catch {
    return undefined;
  }
  if (v && typeof v === 'object' && typeof (v as { message?: unknown }).message === 'string') return parseFleetLine((v as { message: string }).message);
  if (v && typeof v === 'object' && (v as { message?: unknown }).message && typeof (v as { message?: unknown }).message === 'object') v = (v as { message: unknown }).message;
  return v && typeof v === 'object' && typeof (v as { fleet?: unknown }).fleet === 'string' ? (v as Record<string, unknown>) : undefined;
}

export interface AgentLogs {
  calls: CallLog[];
  runs: RunLog[];
  skipped: number;
}

export function classifyLines(agentId: string, lines: Array<Record<string, unknown>>): AgentLogs {
  const out: AgentLogs = { calls: [], runs: [], skipped: 0 };
  for (const l of lines) {
    if (l.agentId !== undefined && l.agentId !== agentId) continue;
    if (l.fleet === 'call') {
      out.calls.push({
        agentId,
        runId: (l.runId as string) ?? null,
        permitId: (l.permitId as string) ?? null,
        providerRequestId: (l.providerRequestId as string) ?? null,
        status: l.status as CallLog['status'],
        reason: l.reason as string | undefined,
        inputTokens: Number(l.inputTokens ?? 0),
        outputTokens: Number(l.outputTokens ?? 0),
        at: String(l.at),
      });
    } else if (l.fleet === 'run') out.runs.push({ agentId, runId: (l.runId as string) ?? null, status: l.status as RunLog['status'], calls: Number(l.calls ?? 0), at: String(l.at) });
    else if (l.fleet === 'skipped') out.skipped++;
  }
  return out;
}

export async function fetchAgentLogs(logs: Sendable, agentId: string, startMs: number, endMs: number): Promise<AgentLogs> {
  const lines: Array<Record<string, unknown>> = [];
  let nextToken: string | undefined;
  try {
    do {
      const r = await logs.send(new FilterLogEventsCommand({ logGroupName: `/aws/lambda/${agentId}-prod`, startTime: startMs, endTime: endMs, filterPattern: '"fleet"', nextToken }));
      for (const e of (r.events ?? []) as Array<{ message?: string }>) {
        const l = e.message ? parseFleetLine(e.message) : undefined;
        if (l) lines.push(l);
      }
      nextToken = r.nextToken;
    } while (nextToken);
  } catch (e) {
    if ((e as Error).name !== 'ResourceNotFoundException') throw e;
  }
  return classifyLines(agentId, lines);
}
