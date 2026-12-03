// SPDX-License-Identifier: Apache-2.0
// `pnpm ac uninstall`: destroys the stacks. State tables, the configuration/audit bucket and
// keys use RETAIN policies and survive by default. `--purge` additionally deletes them after
// a second, explicit typed confirmation (never bypassed by --yes).
import { DeleteTableCommand } from '@aws-sdk/client-dynamodb';
import { DeleteBucketCommand, DeleteObjectsCommand, ListObjectVersionsCommand } from '@aws-sdk/client-s3';
import { OUTPUTS, TABLE_NAMES, physicalTableName } from '@acp/contracts';
import { requireRegion, type ParsedCommand } from './lib/args';
import { installationStacks, mergedOutputs, type AwsClients } from './lib/aws';
import { CliError, confirmTyped } from './lib/io';
import { cdkArgs } from './install';
import type { Deps } from './lib/context';

export function retainedResources(name: string, outputs: Record<string, string>): string[] {
  return [
    ...TABLE_NAMES.map((t) => `DynamoDB table ${physicalTableName(name, t)} (storage + PITR backups are billed)`),
    `S3 configuration/audit bucket ${outputs[OUTPUTS.configBucket] ?? `(acp-${name}-config-*)`} (versioned storage is billed)`,
    `S3 Bedrock invocation-log bucket ${outputs[OUTPUTS.bedrockLogBucket] ?? `(acp-${name}-mlogs-*)`} (metadata only, 90-day expiry)`,
    'Customer-managed KMS keys, if configured (monthly key charge)',
    'CloudWatch log groups with retention (ingested data billed until expiry)',
    'Workload IAM roles created for agents under /acp/<name>/workloads/ (no charge; revoke if unused)',
  ];
}

async function purgeBucket(aws: AwsClients, bucket: string): Promise<void> {
  let KeyMarker: string | undefined;
  let VersionIdMarker: string | undefined;
  do {
    const r = await aws.s3.send(new ListObjectVersionsCommand({ Bucket: bucket, KeyMarker, VersionIdMarker }));
    const objects = [...(r.Versions ?? []), ...(r.DeleteMarkers ?? [])].map((v: { Key: string; VersionId: string }) => ({ Key: v.Key, VersionId: v.VersionId }));
    if (objects.length) await aws.s3.send(new DeleteObjectsCommand({ Bucket: bucket, Delete: { Objects: objects, Quiet: true } }));
    KeyMarker = r.IsTruncated ? r.NextKeyMarker : undefined;
    VersionIdMarker = r.IsTruncated ? r.NextVersionIdMarker : undefined;
  } while (KeyMarker);
  await aws.s3.send(new DeleteBucketCommand({ Bucket: bucket }));
}

/**
 * Interactive by default (typed confirmations). Non-interactive use for disposable test
 * installations requires BOTH --yes and --confirm-name <name>; purge is never implied by --yes alone.
 */
export async function uninstall(deps: Deps, aws: AwsClients, opts: { name: string; region: string; profile?: string; purge: boolean; yes?: boolean; confirmName?: string }): Promise<{ purged: boolean; retained: string[] }> {
  const { io } = deps;
  const outputs = mergedOutputs(await installationStacks(aws, opts.name));
  io.log(`Uninstalling "${opts.name}" from ${opts.region}. Agents you deployed separately are not affected; their ACP-mediated calls will fail closed.`);
  const unattended = opts.yes === true;
  if (unattended && opts.confirmName !== opts.name) throw new CliError('non-interactive uninstall requires --confirm-name matching --name', 2);
  if (!unattended && !(await confirmTyped(io, 'This destroys the ACP stacks.', opts.name))) throw new CliError('uninstall cancelled', 2);
  let purgeConfirmed = false;
  if (opts.purge) {
    io.warn('--purge permanently deletes ALL state tables (registry, runs, approvals, ledger, AUDIT) and the configuration bucket. This cannot be undone. Take a backup first (pnpm ac backup).');
    purgeConfirmed = unattended ? opts.confirmName === opts.name : await confirmTyped(io, 'Second confirmation required for destructive purge.', `PURGE ${opts.name}`);
    if (!purgeConfirmed) throw new CliError('purge not confirmed; nothing was changed', 2);
  }
  const r = await io.exec('pnpm', cdkArgs('destroy', { name: opts.name, region: opts.region, profile: opts.profile, yes: true }), { cwd: deps.repoRoot });
  if (r.code !== 0) throw new CliError('cdk destroy failed; retained data is unaffected');
  const retained = retainedResources(opts.name, outputs);
  io.warn(`Bedrock invocation logging for ${opts.region} is an account-wide setting and is left as it is. If it delivers to this installation's bucket and nothing else uses it, turn it off: aws bedrock delete-model-invocation-logging-configuration --region ${opts.region}`);
  if (purgeConfirmed) {
    for (const t of TABLE_NAMES) {
      try {
        await aws.dynamodb.send(new DeleteTableCommand({ TableName: physicalTableName(opts.name, t) }));
        io.log(`  deleted table ${physicalTableName(opts.name, t)}`);
      } catch (e) {
        io.warn(`could not delete ${physicalTableName(opts.name, t)}: ${(e as Error).message}`);
      }
    }
    const bucket = outputs[OUTPUTS.configBucket];
    if (bucket) await purgeBucket(aws, bucket);
    const logBucket = outputs[OUTPUTS.bedrockLogBucket];
    if (logBucket) {
      try {
        await purgeBucket(aws, logBucket);
        io.log(`  deleted bucket ${logBucket}`);
      } catch (e) {
        io.warn(`could not delete ${logBucket}: ${(e as Error).message}`);
      }
    }
    io.log('Purge complete. KMS keys (if any) must be scheduled for deletion manually; log groups expire per retention.');
    return { purged: true, retained: retained.filter((x) => /KMS|log groups|IAM roles/.test(x)) };
  }
  io.log('\nStacks removed. Retained resources (still incur cost):');
  retained.forEach((x) => io.log(`  - ${x}`));
  io.log('Restore by re-installing with the same --name (retained tables are re-adopted) or delete with --purge.');
  return { purged: false, retained };
}

export async function runUninstall(deps: Deps, p: ParsedCommand): Promise<void> {
  const region = requireRegion(p);
  await uninstall(deps, deps.aws(region, p.common.profile), { name: p.common.name, region, profile: p.common.profile, purge: p.values.purge === true, yes: p.common.yes, confirmName: p.values['confirm-name'] as string | undefined });
}
