// SPDX-License-Identifier: Apache-2.0
// Agent Control Plane CLI entry point: `pnpm ac <command>`. Installs and looks after the register in your own
// AWS account, and holds the maintainers' release tooling.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { HELP, parseCommand, UsageError, type ParsedCommand } from './lib/args';
import { createAwsClients } from './lib/aws';
import { CliError, consoleIo, warnIfCredentialError } from './lib/io';
import { REPO_ROOT, type Deps } from './lib/context';
import { runRelease, runVerifyRelease } from './release';
import { runValidate } from './lib/config-commands';
import { admin, install, status, uninstall } from './install';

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
      case 'upgrade':
        await install(deps, p, p.command);
        return 0;
      case 'uninstall':
        await uninstall(deps, p);
        return 0;
      case 'admin':
        await admin(deps, p);
        return 0;
      case 'status':
        return (await status(deps, p)) ? 0 : 1;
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
    if (warnIfCredentialError(deps.io, e)) return 1;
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
