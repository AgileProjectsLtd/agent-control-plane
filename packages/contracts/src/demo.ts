// SPDX-License-Identifier: Apache-2.0
// Interactive demo contract. These routes exist ONLY in an explicitly enabled demo
// installation (separate entry point and stack). They are deliberately NOT in ROUTES, so
// customer installations never create anonymous or role-switching endpoints.

/** The people a visitor can look through the eyes of: one fictional person per role. */
export const DEMO_ROLES = ['ceo', 'cfo', 'cto', 'compliance', 'owner', 'administrator'] as const;
export type DemoRole = (typeof DEMO_ROLES)[number];

export const DEMO_COOKIE = 'acp_demo';
export const DEMO_CSRF_HEADER = 'x-acp-csrf';

/** Configurable defaults. */
export const DEMO_LIMITS = {
  inactivityMinutes: 30,
  absoluteLifetimeMinutes: 120,
  maxActiveWorkspaces: 50,
  newSessionsPerHour: 100,
  requestsPerMinutePerWorkspace: 120,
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
  { method: 'PUT', path: '/demo/v1/session/role', summary: 'Switch the fictional person the visitor acts as (one per role); audited; does not change data', csrf: true },
  { method: 'POST', path: '/demo/v1/session/reset', summary: 'Start fresh: revoke the workspace and create a clean one; body {confirm: true}', csrf: true },
];

export interface DemoSessionView {
  role: DemoRole;
  roleLabel: string;
  actor: { userId: string; displayName: string; title?: string; email?: string };
  workspace: { generation: number; createdAt: string; expiresAt: string; idleExpiresAt: string };
  /** When the fictional figures were generated; monthly history ends in that month. */
  asOf: string;
  csrfToken: string;
  release: { version: string; sourceCommit: string | null };
  banner: string;
}

export const DEMO_BANNER = 'Interactive demo — fictional organisation and figures; nothing here is connected to a real system.';
