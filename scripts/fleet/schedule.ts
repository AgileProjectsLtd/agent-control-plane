// SPDX-License-Identifier: Apache-2.0
// Pure run-window plan: one EventBridge Scheduler schedule per agent, staggered rates (1-5 minutes) and
// 1-3 calls per run, all ending at `notAfter`. Agents also refuse to start a run or call at/after `notAfter`.

export const MAX_MINUTES = 10;

export interface PlannedSchedule {
  name: string;
  agentId: string;
  aliasArn: string;
  rateMinutes: number;
  expression: string;
  input: { notAfter: string; callsPerRun: number };
  /** Runs expected: one immediate invocation plus one per elapsed interval (scheduler timing is approximate). */
  expectedRuns: number;
  /** Upper bound used by the report (an extra run for timing jitter at either edge). */
  maxRuns: number;
}

export interface SchedulePlan {
  startedAt: string;
  notAfter: string;
  minutes: number;
  schedules: PlannedSchedule[];
  expectedRuns: number;
  expectedCalls: number;
  maxCalls: number;
}

export const rateExpression = (minutes: number) => `rate(${minutes} ${minutes === 1 ? 'minute' : 'minutes'})`;

export function validateMinutes(minutes: number): number {
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > MAX_MINUTES) throw new RangeError(`--minutes must be an integer from 1 to ${MAX_MINUTES}`);
  return minutes;
}

export function planSchedules(agents: Array<{ agentId: string; aliasArn: string }>, now: Date, minutes: number): SchedulePlan {
  validateMinutes(minutes);
  const notAfter = new Date(now.getTime() + minutes * 60_000).toISOString();
  const schedules = agents.map((a, i): PlannedSchedule => {
    const rateMinutes = (i % 5) + 1;
    const callsPerRun = (i % 3) + 1;
    return {
      name: a.agentId,
      agentId: a.agentId,
      aliasArn: a.aliasArn,
      rateMinutes,
      expression: rateExpression(rateMinutes),
      input: { notAfter, callsPerRun },
      expectedRuns: 1 + Math.floor(minutes / rateMinutes),
      maxRuns: 2 + Math.ceil(minutes / rateMinutes),
    };
  });
  return {
    startedAt: now.toISOString(),
    notAfter,
    minutes,
    schedules,
    expectedRuns: schedules.reduce((n, s) => n + s.expectedRuns, 0),
    expectedCalls: schedules.reduce((n, s) => n + s.expectedRuns * s.input.callsPerRun, 0),
    maxCalls: schedules.reduce((n, s) => n + s.maxRuns * s.input.callsPerRun, 0),
  };
}
