// SPDX-License-Identifier: Apache-2.0
// `pnpm ac backup --out <dir>`: exports active configuration Markdown (via ops), every
// table's items (consistent paginated scan, raw DynamoDB JSON) and the configuration
// bucket objects, plus a manifest with item counts and SHA-256 per file.
import { mkdirSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { ScanCommand } from '@aws-sdk/client-dynamodb';
import { GetObjectCommand, ListObjectsV2Command } from '@aws-sdk/client-s3';
import { TABLE_NAMES, physicalTableName, OUTPUTS } from '@acp/contracts';
import { requireOption, requireRegion, type ParsedCommand } from './lib/args';
import { installationStacks, invokeOps, mergedOutputs, callerIdentity, type AwsClients } from './lib/aws';
import { CliError, sha256 } from './lib/io';
import type { Deps } from './lib/context';

export const BACKUP_FORMAT = 'acp-backup/1';

export interface BackupManifest {
  format: string;
  installation: string;
  accountId: string;
  region: string;
  createdAt: string;
  cliVersion: string;
  tables: Record<string, { file: string; items: number }>;
  files: Array<{ path: string; sha256: string; bytes: number }>;
}

export function buildManifest(base: Omit<BackupManifest, 'files'>, files: Array<{ path: string; content: Buffer | string }>): BackupManifest {
  return {
    ...base,
    files: files
      .map((f) => ({ path: f.path, sha256: sha256(f.content), bytes: Buffer.byteLength(f.content) }))
      .sort((a, b) => a.path.localeCompare(b.path)),
  };
}

export async function scanTable(aws: Pick<AwsClients, 'dynamodb'>, tableName: string): Promise<string[]> {
  const lines: string[] = [];
  let ExclusiveStartKey: Record<string, unknown> | undefined;
  do {
    const r = await aws.dynamodb.send(new ScanCommand({ TableName: tableName, ConsistentRead: true, ExclusiveStartKey: ExclusiveStartKey as never }));
    for (const item of r.Items ?? []) lines.push(JSON.stringify(item));
    ExclusiveStartKey = r.LastEvaluatedKey;
  } while (ExclusiveStartKey);
  return lines;
}

async function bodyToString(body: unknown): Promise<string> {
  if (body && typeof (body as { transformToString?: unknown }).transformToString === 'function') return (body as { transformToString(): Promise<string> }).transformToString();
  return String(body ?? '');
}

export async function backup(deps: Deps, aws: AwsClients, name: string, outDir: string): Promise<BackupManifest> {
  if (existsSync(outDir) && readdirSync(outDir).length > 0) throw new CliError(`backup directory ${outDir} is not empty`);
  const id = await callerIdentity(aws);
  const outputs = mergedOutputs(await installationStacks(aws, name));
  const files: Array<{ path: string; content: string }> = [];
  deps.io.log('Exporting active configuration…');
  const exported = await invokeOps<{ documents: Array<{ docId: string; revision: number; hash: string; markdown: string }> }>(aws, name, { action: 'export-config' });
  for (const d of exported.documents ?? []) files.push({ path: `config/${d.docId}.md`, content: d.markdown });
  files.push({ path: 'config/manifest.json', content: JSON.stringify((exported.documents ?? []).map(({ docId, revision, hash }) => ({ docId, revision, hash })), null, 2) });
  const tables: BackupManifest['tables'] = {};
  for (const t of TABLE_NAMES) {
    const physical = physicalTableName(name, t);
    deps.io.log(`Scanning ${physical}…`);
    const lines = await scanTable(aws, physical);
    const file = `tables/${t}.jsonl`;
    files.push({ path: file, content: lines.join('\n') + (lines.length ? '\n' : '') });
    tables[t] = { file, items: lines.length };
  }
  const bucket = outputs[OUTPUTS.configBucket];
  if (bucket) {
    deps.io.log(`Copying configuration objects from ${bucket}…`);
    let token: string | undefined;
    do {
      const page = await aws.s3.send(new ListObjectsV2Command({ Bucket: bucket, ContinuationToken: token }));
      for (const o of page.Contents ?? []) {
        if (!o.Key || o.Key.includes('..')) continue;
        const obj = await aws.s3.send(new GetObjectCommand({ Bucket: bucket, Key: o.Key }));
        files.push({ path: `objects/${o.Key}`, content: await bodyToString(obj.Body) });
      }
      token = page.IsTruncated ? page.NextContinuationToken : undefined;
    } while (token);
  } else deps.io.warn('configuration bucket output not found; objects not copied');
  const manifest = buildManifest({ format: BACKUP_FORMAT, installation: name, accountId: id.account, region: aws.region, createdAt: deps.now().toISOString(), cliVersion: '0.1.0', tables }, files);
  for (const f of files) {
    const p = join(outDir, f.path);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, f.content);
  }
  writeFileSync(join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  deps.io.log(`Backup written to ${outDir}: ${Object.values(tables).reduce((a, t) => a + t.items, 0)} items, ${files.length} files.`);
  deps.io.log('Backups contain approval payloads and audit metadata: store them encrypted with restricted access. Cognito users and secrets are not included.');
  return manifest;
}

export async function runBackup(deps: Deps, p: ParsedCommand): Promise<void> {
  const region = requireRegion(p);
  await backup(deps, deps.aws(region, p.common.profile), p.common.name, requireOption(p, 'out', 'backup destination directory'));
}
