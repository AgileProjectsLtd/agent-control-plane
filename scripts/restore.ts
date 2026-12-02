// SPDX-License-Identifier: Apache-2.0
// `pnpm ac restore --from <dir> --to <installation>`: verifies the backup manifest, refuses
// non-empty target tables unless --force, batch-writes items with bounded retries and
// re-uploads configuration objects. Prints the re-binding and secret rotation steps.
import { readFileSync } from 'node:fs';
import { join, normalize } from 'node:path';
import { BatchWriteItemCommand, ScanCommand } from '@aws-sdk/client-dynamodb';
import { PutObjectCommand } from '@aws-sdk/client-s3';
import { INSTALLATION_NAME_PATTERN, OUTPUTS, TABLE_NAMES, physicalTableName } from '@acp/contracts';
import { requireOption, requireRegion, UsageError, type ParsedCommand } from './lib/args';
import { installationStacks, mergedOutputs, type AwsClients } from './lib/aws';
import { CliError, confirm, sha256 } from './lib/io';
import { BACKUP_FORMAT, type BackupManifest } from './backup';
import type { Deps } from './lib/context';

export function verifyBackup(dir: string): BackupManifest {
  const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')) as BackupManifest;
  if (manifest.format !== BACKUP_FORMAT) throw new CliError(`unsupported backup format ${manifest.format}`);
  for (const f of manifest.files) {
    const safe = normalize(f.path);
    if (safe.startsWith('..') || safe.startsWith('/')) throw new CliError(`unsafe path in manifest: ${f.path}`);
    const actual = sha256(readFileSync(join(dir, safe)));
    if (actual !== f.sha256) throw new CliError(`checksum mismatch for ${f.path}; backup is corrupt or modified`);
  }
  return manifest;
}

export async function tableIsEmpty(aws: Pick<AwsClients, 'dynamodb'>, table: string): Promise<boolean> {
  const r = await aws.dynamodb.send(new ScanCommand({ TableName: table, Limit: 1, ConsistentRead: true }));
  return (r.Items?.length ?? 0) === 0;
}

export async function batchWrite(aws: Pick<AwsClients, 'dynamodb'>, table: string, items: Record<string, unknown>[], sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms))): Promise<number> {
  let written = 0;
  for (let i = 0; i < items.length; i += 25) {
    let pending: unknown[] = items.slice(i, i + 25).map((Item) => ({ PutRequest: { Item } }));
    for (let attempt = 0; pending.length > 0; attempt++) {
      if (attempt > 8) throw new CliError(`unprocessed items remain for ${table} after retries`);
      const r = await aws.dynamodb.send(new BatchWriteItemCommand({ RequestItems: { [table]: pending as never } }));
      const left = (r.UnprocessedItems?.[table] as unknown[] | undefined) ?? [];
      written += pending.length - left.length;
      pending = left;
      if (left.length) await sleep(Math.min(100 * 2 ** attempt, 5000));
    }
  }
  return written;
}

export const POST_RESTORE_STEPS = [
  'Run `pnpm ac doctor` and confirm configuration hashes verify.',
  'Cognito users are not part of backups: invite users and re-create group memberships (Settings → Users).',
  'Workload and deployer bindings reference IAM role ARNs. If restoring into another account or installation name, revoke old bindings and re-apply permissions (Agents → Permissions → Apply) so roles are re-created under the new installation path, then reconcile.',
  'Rotate any connector secrets referenced by tools.md (Secrets Manager) and update their ARNs.',
  'Ambiguous reservations and outcome_unknown actions remain flagged: reconcile them with the operator procedure before resuming live traffic.',
  'Point external pipelines and agents at the new API endpoint (stack output ApiUrl).',
];

export async function restore(deps: Deps, aws: AwsClients, from: string, to: string, force: boolean, yes: boolean): Promise<Record<string, number>> {
  const manifest = verifyBackup(from);
  deps.io.log(`Backup of "${manifest.installation}" (${manifest.accountId}/${manifest.region}) from ${manifest.createdAt}; restoring into "${to}" in ${aws.region}.`);
  const nonEmpty: string[] = [];
  for (const t of TABLE_NAMES) if (!(await tableIsEmpty(aws, physicalTableName(to, t)))) nonEmpty.push(physicalTableName(to, t));
  if (nonEmpty.length && !force) throw new CliError(`refusing to restore into non-empty tables: ${nonEmpty.join(', ')}. Restore into a fresh installation, or pass --force to merge (existing items with the same keys are overwritten).`);
  if (!(await confirm(deps.io, `Restore ${Object.values(manifest.tables).reduce((a, t) => a + t.items, 0)} items into "${to}"?`, yes))) throw new CliError('restore cancelled', 2);
  const counts: Record<string, number> = {};
  for (const t of TABLE_NAMES) {
    const entry = manifest.tables[t];
    if (!entry) continue;
    const text = readFileSync(join(from, entry.file), 'utf8');
    const items = text.split('\n').filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>);
    counts[t] = await batchWrite(aws, physicalTableName(to, t), items);
    deps.io.log(`  ${t}: ${counts[t]} items`);
  }
  const bucket = mergedOutputs(await installationStacks(aws, to))[OUTPUTS.configBucket];
  const objects = manifest.files.filter((f) => f.path.startsWith('objects/'));
  if (objects.length && !bucket) throw new CliError('target configuration bucket output not found; deploy the target installation first');
  for (const f of objects) {
    await aws.s3.send(new PutObjectCommand({ Bucket: bucket, Key: f.path.slice('objects/'.length), Body: readFileSync(join(from, f.path)), ContentType: 'text/markdown; charset=utf-8' }));
  }
  deps.io.log(`  configuration objects: ${objects.length}`);
  deps.io.log('\nNext steps:');
  POST_RESTORE_STEPS.forEach((s, i) => deps.io.log(`  ${i + 1}. ${s}`));
  return counts;
}

export async function runRestore(deps: Deps, p: ParsedCommand): Promise<void> {
  const region = requireRegion(p);
  const to = requireOption(p, 'to', 'target installation name');
  if (!INSTALLATION_NAME_PATTERN.test(to)) throw new UsageError('--to is not a valid installation name');
  await restore(deps, deps.aws(region, p.common.profile), requireOption(p, 'from', 'backup directory'), to, p.values.force === true, p.common.yes);
}
