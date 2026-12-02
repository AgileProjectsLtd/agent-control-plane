// SPDX-License-Identifier: Apache-2.0
// `pnpm ac upgrade --version X.Y.Z`: change plan (cdk diff) → backup → confirm → deploy →
// seed missing defaults (never overwrites) → doctor. Unattended downgrades are blocked.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { OUTPUTS } from '@acp/contracts';
import { requireOption, requireRegion, type ParsedCommand } from './lib/args';
import { installationStacks, invokeOps, mergedOutputs } from './lib/aws';
import { CliError, confirm, confirmTyped } from './lib/io';
import { stateDir, type Deps } from './lib/context';
import { cdkArgs } from './install';
import { backup } from './backup';
import { doctor } from './doctor';

export function compareVersions(a: string, b: string): number {
  const pa = a.split('-')[0]!.split('.').map(Number);
  const pb = b.split('-')[0]!.split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0);
  return 0;
}

export async function upgrade(deps: Deps, p: ParsedCommand): Promise<void> {
  const { io } = deps;
  const target = requireOption(p, 'version', 'target release version');
  const region = requireRegion(p);
  const name = p.common.name;
  const aws = deps.aws(region, p.common.profile);
  const repoVersion = (JSON.parse(readFileSync(join(deps.repoRoot, 'package.json'), 'utf8')) as { version: string }).version;
  if (repoVersion !== target) throw new CliError(`this checkout is version ${repoVersion}; check out the immutable release tag v${target} (and verify its SHA-256 manifest) before upgrading`);
  const stacks = await installationStacks(aws, name);
  if (!Object.values(stacks).some(Boolean)) throw new CliError(`installation "${name}" not found in ${region}; use install`);
  const current = mergedOutputs(stacks)[OUTPUTS.version];
  io.log(`Upgrade "${name}": ${current ?? 'unknown'} → ${target}`);
  if (current && compareVersions(target, current) < 0) {
    io.warn('This is a DOWNGRADE. Schema migrations may be irreversible; restoring the pre-upgrade backup into a fresh installation is the supported path (docs/operations).');
    if (p.common.yes || p.values['allow-downgrade'] !== true) throw new CliError('unattended or unflagged downgrade blocked; pass --allow-downgrade and confirm interactively');
    if (!(await confirmTyped(io, 'Confirm downgrade.', `DOWNGRADE ${name}`))) throw new CliError('downgrade cancelled', 2);
  }
  io.log('\nChange plan (cdk diff):');
  await io.exec('pnpm', cdkArgs('diff', { name, region, profile: p.common.profile, yes: p.common.yes }), { cwd: deps.repoRoot });
  if (p.values['skip-backup'] === true) io.warn('--skip-backup: no pre-upgrade backup will be taken. You may be unable to roll back.');
  else {
    const dir = (p.values['backup-dir'] as string | undefined) ?? join(stateDir(name), 'backups', `pre-${target}-${deps.now().toISOString().replace(/[:.]/g, '-')}`);
    io.log(`\nTaking pre-upgrade backup to ${dir}…`);
    await backup(deps, aws, name, dir);
  }
  if (!(await confirm(io, `Deploy version ${target}?`, p.common.yes))) throw new CliError('upgrade cancelled', 2);
  for (const args of [['run', 'build:lambdas'], ['--filter', '@acp/console', 'build']]) {
    const r = await io.exec('pnpm', args, { cwd: deps.repoRoot });
    if (r.code !== 0) throw new CliError(`build failed: pnpm ${args.join(' ')}`);
  }
  const r = await io.exec('pnpm', cdkArgs('deploy', { name, region, profile: p.common.profile, yes: p.common.yes }), { cwd: deps.repoRoot });
  if (r.code !== 0) throw new CliError('deploy failed; CloudFormation rolls back failed stack updates. Data and configuration are unchanged.');
  const seed = await invokeOps<{ seeded: string[] }>(aws, name, { action: 'seed' });
  io.log(`New default documents seeded: ${seed.seeded?.join(', ') || 'none'} (existing documents preserved)`);
  const report = await doctor(deps, aws, name);
  if (!report.ok) throw new CliError('post-upgrade checks failed; see docs/operations for rollback (restore backup into a fresh installation)');
}

export async function runUpgrade(deps: Deps, p: ParsedCommand): Promise<void> {
  await upgrade(deps, p);
}
