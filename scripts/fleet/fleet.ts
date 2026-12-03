// SPDX-License-Identifier: Apache-2.0
// `pnpm fleet <command>`: disposable fleet test of Agent Control Plane with real Amazon Bedrock calls.
// account → up → start → status/report → stop → down. See `pnpm fleet help`.
import { UsageError } from '../lib/args';
import { REPO_ROOT } from '../lib/context';
import { CliError, consoleIo } from '../lib/io';
import { account } from './account';
import { FLEET_HELP, parseFleetArgs, type FleetArgs } from './args';
import { createFleetClients, sleep } from './aws';
import { defaultStateDir, type FleetDeps } from './deps';
import { down } from './down';
import { httpsJson } from './pricing';
import { report } from './report-cmd';
import { start, status, stop } from './run';
import { up } from './up';

export function defaultFleetDeps(): FleetDeps {
  return { io: consoleIo, aws: createFleetClients, now: () => new Date(), repoRoot: REPO_ROOT, nodeVersion: process.version, stateDir: defaultStateDir, fetchJson: httpsJson, sleep };
}

async function dispatch(deps: FleetDeps, a: FleetArgs): Promise<number> {
  switch (a.command) {
    case 'account':
      await account(deps, a);
      return 0;
    case 'up':
      await up(deps, a);
      return 0;
    case 'start':
      await start(deps, a);
      return 0;
    case 'status':
      await status(deps, a);
      return 0;
    case 'report':
      return (await report(deps, a)) ? 0 : 1;
    case 'stop':
      await stop(deps, a);
      return 0;
    case 'down':
      await down(deps, a);
      return 0;
    default:
      deps.io.log(FLEET_HELP);
      return 0;
  }
}

export async function fleetMain(argv: string[], deps: FleetDeps = defaultFleetDeps()): Promise<number> {
  let a: FleetArgs;
  try {
    a = parseFleetArgs(argv);
  } catch (e) {
    if (e instanceof UsageError) {
      deps.io.warn(e.message);
      return 64;
    }
    throw e;
  }
  if (argv.includes('--help') || argv.includes('-h')) a = { ...a, command: 'help' };
  try {
    return await dispatch(deps, a);
  } catch (e) {
    if (e instanceof CliError) {
      deps.io.warn(e.message);
      return e.exitCode;
    }
    const name = (e as Error)?.name ?? 'Error';
    if (/CredentialsProviderError|ExpiredToken|UnrecognizedClient/i.test(name + String((e as Error)?.message))) {
      deps.io.warn(`AWS credentials unavailable or expired (${name}). Run "aws sso login --profile <profile>" and pass --profile.`);
      return 1;
    }
    throw e;
  }
}

if (process.argv[1] && /fleet[\\/]fleet\.ts$/.test(process.argv[1])) {
  fleetMain(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (e) => {
      console.error(e instanceof Error ? `${e.name}: ${e.message}` : e);
      process.exit(1);
    },
  );
}
