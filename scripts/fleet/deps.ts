// SPDX-License-Identifier: Apache-2.0
// Dependencies of the fleet commands (real in the CLI, fakes in tests) and helpers shared by them.
import { OUTPUTS } from '@acp/contracts';
import { installationStacks, invokeOps, mergedOutputs } from '../lib/aws';
import { CliError, type Io } from '../lib/io';
import type { FleetArgs } from './args';
import type { FleetClients } from './aws';
import type { JsonFetch } from './pricing';
import type { ConfigOps } from './release';
import { FLEET_DIR, loadState, saveState, type FleetState } from './state';

export interface FleetDeps {
  io: Io;
  aws: (region: string, profile?: string) => FleetClients;
  now: () => Date;
  repoRoot: string;
  nodeVersion: string;
  stateDir: string;
  fetchJson: JsonFetch;
  sleep: (ms: number) => Promise<void>;
}

export const ACTOR = 'fleet-driver';

export function stateFor(deps: FleetDeps, a: FleetArgs): FleetState {
  const s = loadState(a.name, deps.stateDir);
  if (!s) throw new CliError(`no fleet state for "${a.name}" in ${deps.stateDir}; run "pnpm fleet up" first`);
  if (a.region && a.region !== s.region) throw new CliError(`installation "${a.name}" is in ${s.region}, not ${a.region}`);
  return s;
}

export const persist = (deps: FleetDeps) => (s: FleetState) => saveState(s, deps.stateDir);

/** `pnpm ac <args>` as a child process with the same profile; fails on a non-zero exit. */
export async function ac(deps: FleetDeps, args: string[], profile: string | undefined, label: string): Promise<void> {
  const full = ['ac', ...args, ...(profile ? ['--profile', profile] : [])];
  deps.io.log(`  $ pnpm ${full.join(' ')}`);
  const r = await deps.io.exec('pnpm', full, { cwd: deps.repoRoot });
  if (r.code !== 0) throw new CliError(`${label} failed (pnpm ${full.slice(0, 2).join(' ')} exited ${r.code}); fix the error and re-run (completed steps are skipped)`);
}

export async function refreshOutputs(aws: FleetClients, s: FleetState): Promise<Record<string, string>> {
  s.outputs = mergedOutputs(await installationStacks(aws, s.name));
  return s.outputs;
}

export function output(s: FleetState, key: keyof typeof OUTPUTS): string {
  const v = s.outputs?.[OUTPUTS[key]];
  if (!v) throw new CliError(`installation output ${OUTPUTS[key]} not found${key === 'automationClientId' ? ' (was the installation created with --automation-client?)' : ''}`);
  return v;
}

export function opsConfig(aws: FleetClients, name: string): ConfigOps {
  return {
    exportConfig: async () => (await invokeOps<{ documents: Array<{ docId: string; markdown: string }> }>(aws, name, { action: 'export-config' })).documents ?? [],
    importConfig: (documents, activate) => invokeOps(aws, name, { action: 'import-config', documents, activate, actor: ACTOR }),
  };
}

export const defaultStateDir = FLEET_DIR;
