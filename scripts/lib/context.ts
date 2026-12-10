// SPDX-License-Identifier: Apache-2.0
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AwsClients } from './aws';
import type { Io } from './io';

export const REPO_ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..', '..');
export const stateDir = (installation: string) => join(REPO_ROOT, '.acp', installation);

/** Dependencies injected into every command (real in the CLI, fakes in tests). */
export interface Deps {
  io: Io;
  aws: (region: string, profile?: string) => AwsClients;
  now: () => Date;
  repoRoot: string;
  nodeVersion: string;
  /** Environment variables (the region AWS CloudShell is in comes from here). Defaults to the process's own. */
  env?: Record<string, string | undefined>;
  /** Waits between checks of a stack being deleted. Tests replace it. */
  sleep?: (ms: number) => Promise<void>;
}
