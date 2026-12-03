// SPDX-License-Identifier: Apache-2.0
// Local fleet state: `.acp/fleet/<name>.json` (mode 0600, git-ignored). Holds step completion for resumable
// `up`, the resolved model, test users (including their passwords and TOTP secrets: nowhere else), deployer roles,
// agents and the current run window.
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { REPO_ROOT } from '../lib/context';
import type { ResolvedModel } from './models';

export const FLEET_DIR = join(REPO_ROOT, '.acp', 'fleet');

export type UserRole = 'owner' | 'reviewer' | 'admin';

export interface FleetUser {
  role: UserRole;
  email: string;
  /** Cognito username (a UUID) = ACP userId. */
  userId: string;
  password: string;
  totpSecret?: string;
  groups: string[];
}

export interface FleetAgent {
  agentId: string;
  businessUnitId: string;
  sbxDeployerArn?: string;
  prodDeployerArn?: string;
  prodRoleArn?: string;
  sandboxRoleArn?: string;
  released?: boolean;
  functionArn?: string;
  functionVersion?: string;
  aliasArn?: string;
  activated?: boolean;
}

export interface FleetState {
  name: string;
  region: string;
  profile?: string;
  account?: string;
  partition?: string;
  callerArn?: string;
  /** Principal allowed to assume the deployer roles (role ARN for assumed-role sessions). */
  trustedPrincipalArn?: string;
  adminEmail?: string;
  agentsCount: number;
  steps: Record<string, string>;
  model?: ResolvedModel & { pricing: { inputMicroUsdPerMillionTokens: number; outputMicroUsdPerMillionTokens: number; sourceUrl: string | null; effectiveDate: string } };
  outputs?: Record<string, string>;
  users: Partial<Record<UserRole, FleetUser>>;
  agents: FleetAgent[];
  artifact?: { file: string; artifactDigest: string; codeSha256: string };
  stack?: { stackName: string; schedulerRoleArn: string; scheduleGroupName: string };
  loggingReplaced?: boolean;
  run?: { startedAt: string; notAfter: string; minutes: number; schedules: string[]; stoppedAt?: string };
}

export const statePath = (name: string, dir = FLEET_DIR) => join(dir, `${name}.json`);

export function newState(name: string, region: string, profile?: string): FleetState {
  return { name, region, profile, agentsCount: 0, steps: {}, users: {}, agents: [] };
}

export function loadState(name: string, dir = FLEET_DIR): FleetState | undefined {
  const p = statePath(name, dir);
  if (!existsSync(p)) return undefined;
  return JSON.parse(readFileSync(p, 'utf8')) as FleetState;
}

/** Writes atomically with mode 0600 (the file holds test-user passwords and TOTP secrets). */
export function saveState(s: FleetState, dir = FLEET_DIR): void {
  const p = statePath(s.name, dir);
  mkdirSync(dirname(p), { recursive: true, mode: 0o700 });
  const tmp = `${p}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(s, null, 2)}\n`, { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, p);
}

export function removeState(name: string, dir = FLEET_DIR): void {
  for (const f of [statePath(name, dir), join(dir, `${name}-fleet-config.json`), join(dir, `${name}-fleet-outputs.json`)]) rmSync(f, { force: true });
}

/** Runs a resumable step once: skipped when already recorded, recorded (and saved) on success. */
export async function step(s: FleetState, id: string, log: (m: string) => void, fn: () => Promise<void>, save: (s: FleetState) => void = saveState): Promise<void> {
  if (s.steps[id]) {
    log(`- ${id}: done ${s.steps[id]} (skipped)`);
    return;
  }
  log(`- ${id}…`);
  await fn();
  s.steps[id] = new Date().toISOString();
  save(s);
}
