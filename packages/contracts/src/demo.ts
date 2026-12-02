// SPDX-License-Identifier: Apache-2.0
// Interactive demo contract. These routes exist ONLY in an explicitly enabled demo
// installation (separate entry point and stack). They are deliberately NOT in ROUTES, so
// customer installations never create anonymous or role-switching endpoints.

export const DEMO_ROLES = ['ceo', 'cfo', 'cto', 'compliance'] as const;
export type DemoRole = (typeof DEMO_ROLES)[number];

export const DEMO_SPEEDS = [1, 5, 20] as const;
export type DemoSpeed = (typeof DEMO_SPEEDS)[number];

export const DEMO_COOKIE = 'acp_demo';
export const DEMO_CSRF_HEADER = 'x-acp-csrf';

/** Configurable defaults (spec §4, §9). */
export const DEMO_LIMITS = {
  inactivityMinutes: 30,
  absoluteLifetimeMinutes: 120,
  maxActiveWorkspaces: 50,
  newSessionsPerHour: 100,
  ticksPerMinutePerWorkspace: 6,
  requestsPerMinutePerWorkspace: 120,
  eventsPerTick: 50,
  eventsPerWorkspace: 5000,
  /** Real seconds of elapsed time a single tick may account for (no background catch-up). */
  maxTickCatchUpSeconds: 15,
  defaultSpeed: 5 as DemoSpeed,
} as const;

export interface DemoRouteDef {
  method: 'GET' | 'POST' | 'PUT' | 'DELETE';
  path: string;
  summary: string;
  /** Requires the session CSRF token header (all mutations). */
  csrf: boolean;
}

export const DEMO_ROUTES: DemoRouteDef[] = [
  { method: 'POST', path: '/demo/v1/session', summary: 'Start (or resume) a demo session; body {fresh?: boolean}. Sets an HttpOnly session cookie.', csrf: false },
  { method: 'GET', path: '/demo/v1/session', summary: 'Current session: role, workspace generation, expiry, CSRF token, release version', csrf: false },
  { method: 'DELETE', path: '/demo/v1/session', summary: 'End the session and revoke its workspace', csrf: true },
  { method: 'PUT', path: '/demo/v1/session/role', summary: 'Switch the effective demo role (ceo|cfo|cto|compliance); audited; does not change data', csrf: true },
  { method: 'POST', path: '/demo/v1/session/reset', summary: 'Start fresh: revoke the workspace and create a clean one; body {confirm: true}', csrf: true },
  { method: 'GET', path: '/demo/v1/simulation', summary: 'Simulation state (virtual clock, speed, playing, counters, freshness)', csrf: false },
  { method: 'POST', path: '/demo/v1/simulation/control', summary: 'Play, pause or change speed; body {action: play|pause|speed, speed?: 1|5|20}', csrf: true },
  { method: 'POST', path: '/demo/v1/simulation/tick', summary: 'Advance simulated time by authoritative elapsed time (bounded); returns new events', csrf: true },
  { method: 'POST', path: '/demo/v1/simulation/step', summary: 'Advance simulated time by one fixed step while paused', csrf: true },
  { method: 'GET', path: '/demo/v1/events', summary: 'Live event feed (newest first); query {after?, limit?}', csrf: false },
];

export interface DemoSessionView {
  role: DemoRole;
  roleLabel: string;
  actor: { userId: string; displayName: string };
  workspace: { generation: number; createdAt: string; expiresAt: string; idleExpiresAt: string };
  csrfToken: string;
  release: { version: string; sourceCommit: string | null };
  banner: string;
}

export interface SimulationStateView {
  virtualNow: string;
  playing: boolean;
  speed: DemoSpeed;
  lastTickAt: string | null;
  eventsGenerated: number;
  eventsRemaining: number;
  revision: number;
  /** Seconds of simulated time per real second. */
  timeScale: string;
}

export interface DemoEvent {
  eventId: string;
  virtualAt: string;
  realAt: string;
  agentId: string;
  agentName: string;
  kind: 'run.started' | 'run.completed' | 'run.failed' | 'action.allowed' | 'action.denied' | 'action.waiting_approval' | 'action.approved_dispatch' | 'action.rejected' | 'budget.denied' | 'model.fallback' | 'outcome.success' | 'outcome.failure' | 'role.switched' | 'simulation.control';
  summary: string;
  reason?: string;
  policyRevision?: number;
  runId?: string;
}

export const DEMO_BANNER = 'Interactive demo — fictional company, simulated agents and costs; no real external actions.';
