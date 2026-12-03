// SPDX-License-Identifier: Apache-2.0
// Agent Control Plane operator CLI entry point: `pnpm ac <command>`.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { HELP, parseCommand, UsageError, type ParsedCommand } from './lib/args';
import { createAwsClients } from './lib/aws';
import { CliError, consoleIo } from './lib/io';
import { REPO_ROOT, type Deps } from './lib/context';
import { runInstall } from './install';
import { runUpgrade } from './upgrade';
import { runDoctor } from './doctor';
import { runBedrockLogging } from './bedrock-logging';
import { runBackup } from './backup';
import { runRestore } from './restore';
import { runUninstall } from './uninstall';
import { runRelease, runVerifyRelease } from './release';
import { runExport, runImport, runValidate } from './lib/config-commands';

export function defaultDeps(): Deps {
  return { io: consoleIo, aws: createAwsClients, now: () => new Date(), repoRoot: REPO_ROOT, nodeVersion: process.version };
}

export async function main(argv: string[], deps: Deps = defaultDeps()): Promise<number> {
  let p: ParsedCommand;
  try {
    p = parseCommand(argv);
  } catch (e) {
    if (e instanceof UsageError) {
      deps.io.warn(e.message);
      return 64;
    }
    throw e;
  }
  if (p.command === 'help' || p.values.help) {
    deps.io.log(HELP);
    return 0;
  }
  try {
    switch (p.command) {
      case 'version':
        deps.io.log((JSON.parse(readFileSync(join(deps.repoRoot, 'package.json'), 'utf8')) as { version: string }).version);
        return 0;
      case 'install':
        await runInstall(deps, p);
        return 0;
      case 'upgrade':
        await runUpgrade(deps, p);
        return 0;
      case 'doctor':
        return (await runDoctor(deps, p)) ? 0 : 1;
      case 'bedrock-logging':
        return (await runBedrockLogging(deps, p)) ? 0 : 1;
      case 'backup':
        await runBackup(deps, p);
        return 0;
      case 'restore':
        await runRestore(deps, p);
        return 0;
      case 'uninstall':
        await runUninstall(deps, p);
        return 0;
      case 'export':
        await runExport(deps, p);
        return 0;
      case 'import':
        await runImport(deps, p);
        return 0;
      case 'validate':
        return (await runValidate(deps, p)) ? 0 : 1;
      case 'release':
        await runRelease(deps, p);
        return 0;
      case 'verify-release':
        return (await runVerifyRelease(deps, p)) ? 0 : 1;
    }
  } catch (e) {
    if (e instanceof CliError || e instanceof UsageError) {
      deps.io.warn(e.message);
      return e instanceof CliError ? e.exitCode : 64;
    }
    const name = (e as Error)?.name ?? 'Error';
    if (/CredentialsProviderError|ExpiredToken|UnrecognizedClient/i.test(name + String((e as Error)?.message))) {
      deps.io.warn(`AWS credentials unavailable or expired (${name}). Run "aws sso login --profile <profile>" and pass --profile.`);
      return 1;
    }
    throw e;
  }
  return 0;
}

if (process.argv[1] && /ac\.ts$/.test(process.argv[1])) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (e) => {
      console.error(e instanceof Error ? `${e.name}: ${e.message}` : e);
      process.exit(1);
    },
  );
}
