import { describe, expect, it } from 'vitest';
import { cpSync, mkdtempSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { parseCommand, UsageError } from '../lib/args';
import { assertNotRoot } from '../lib/aws';
import type { AwsClients, Sendable } from '../lib/aws';
import type { Deps } from '../lib/context';
import type { Io } from '../lib/io';
import { checkNodeVersion, install, cdkArgs, deploymentMarkdown, installInputFrom } from '../install';
import { buildManifest, backup } from '../backup';
import { restore, verifyBackup, batchWrite } from '../restore';
import { uninstall } from '../uninstall';
import { compareVersions } from '../upgrade';
import { validateDirectory } from '../lib/config-commands';
import { main } from '../ac';
import { validateMarkdown } from '@acp/config';

const REPO = join(__dirname, '..', '..');

function fakeIo(answers: string[] = []): Io & { lines: string[]; execs: string[][] } {
  const lines: string[] = [];
  const execs: string[][] = [];
  return {
    lines,
    execs,
    log: (m = '') => lines.push(m),
    warn: (m) => lines.push(`WARNING: ${m}`),
    ask: async () => answers.shift() ?? '',
    exec: async (cmd, args) => {
      execs.push([cmd, ...args]);
      return { code: 0, stdout: '' };
    },
  };
}

type Handler = (cmd: { constructor: { name: string }; input: any }) => unknown;
const client = (h: Handler): Sendable & { calls: string[] } => {
  const calls: string[] = [];
  return { calls, send: async (c: any) => { calls.push(c.constructor.name); return h(c); } };
};
function fakeAws(over: Partial<Record<keyof Omit<AwsClients, 'region'>, Handler>> = {}): AwsClients {
  const none: Handler = () => ({});
  return {
    region: 'us-east-1',
    sts: client(over.sts ?? (() => ({ Account: '123456789012', Arn: 'arn:aws:sts::123456789012:assumed-role/Installer/me', UserId: 'AROAX:me' }))),
    cfn: client(over.cfn ?? (() => { throw new Error('Stack with id x does not exist'); })),
    lambda: client(over.lambda ?? none),
    dynamodb: client(over.dynamodb ?? none),
    s3: client(over.s3 ?? none),
  };
}
const deps = (io: Io, aws: AwsClients): Deps => ({ io, aws: () => aws, now: () => new Date('2026-12-02T00:00:00Z'), repoRoot: REPO, nodeVersion: 'v22.20.0' });

describe('argument parsing', () => {
  it('parses install options', () => {
    const p = parseCommand(['install', '--profile', 'p', '--region', 'us-east-1', '--name', 'acp-prod', '--admin-email', 'admin@example.org', '--yes']);
    expect(p.command).toBe('install');
    expect(p.common).toEqual({ profile: 'p', region: 'us-east-1', name: 'acp-prod', yes: true });
    expect(installInputFrom(p).adminEmail).toBe('admin@example.org');
  });
  it('defaults to help and rejects bad input', () => {
    expect(parseCommand([]).command).toBe('help');
    expect(() => parseCommand(['nuke'])).toThrow(UsageError);
    expect(() => parseCommand(['install', '--region', 'mars-1'])).toThrow(/region/);
    expect(() => parseCommand(['install', '--name', 'Bad_Name'])).toThrow(/--name/);
    expect(() => parseCommand(['install', '--unknown'])).toThrow(UsageError);
    expect(() => parseCommand(['install', '--admin-email', 'nope'])).toThrow(/email/);
    expect(() => parseCommand(['install', '--certificate-arn', 'arn:aws:acm:eu-west-1:123456789012:certificate/11111111-2222-3333-4444-555555555555'])).toThrow(/us-east-1/);
  });
  it('requires region and admin email for install', () => {
    expect(() => installInputFrom(parseCommand(['install', '--admin-email', 'a@b.co']))).toThrow(/--region is required/);
    expect(() => installInputFrom(parseCommand(['install', '--region', 'us-east-1']))).toThrow(/--admin-email is required/);
  });
  it('main returns usage exit code', async () => {
    const io = fakeIo();
    expect(await main(['bogus'], deps(io, fakeAws()))).toBe(64);
    expect(await main(['help'], deps(io, fakeAws()))).toBe(0);
  });
  it('builds cdk commands with explicit context and approval mode', () => {
    const a = cdkArgs('deploy', { name: 'acp', region: 'eu-west-2', profile: 'prof', yes: false, adminEmail: 'a@b.co', context: { stageLabel: 'prod' } });
    expect(a).toEqual(expect.arrayContaining(['-c', 'installationName=acp', '-c', 'region=eu-west-2', '-c', 'adminEmail=a@b.co', '-c', 'stageLabel=prod', '--require-approval', 'broadening', '--profile', 'prof']));
    expect(cdkArgs('deploy', { name: 'acp', region: 'eu-west-2', yes: true })).toContain('never');
  });
});

describe('install preflight', () => {
  it('refuses root credentials', async () => {
    expect(() => assertNotRoot({ account: '123456789012', arn: 'arn:aws:iam::123456789012:root', userId: '123456789012' })).toThrow(/root/);
    const io = fakeIo();
    const aws = fakeAws({ sts: () => ({ Account: '123456789012', Arn: 'arn:aws:iam::123456789012:root', UserId: '123456789012' }) });
    await expect(install(deps(io, aws), { name: 'acp', region: 'us-east-1', adminEmail: 'a@b.co', yes: true, bootstrap: false, skipBuild: true, dryRun: false, context: {} })).rejects.toThrow(/root credentials/);
    expect(io.execs).toHaveLength(0);
  });
  it('checks Node version', () => {
    expect(checkNodeVersion('v20.11.0')).toMatch(/required/);
    expect(checkNodeVersion('v22.13.0')).toBeNull();
    expect(checkNodeVersion('v24.1.0')).toBeNull();
  });
  it('dry run shows plan and makes no changes', async () => {
    const io = fakeIo();
    await install(deps(io, fakeAws()), { name: 'acp', region: 'us-east-1', adminEmail: 'a@b.co', yes: false, bootstrap: false, skipBuild: true, dryRun: true, context: {} });
    const text = io.lines.join('\n');
    expect(text).toMatch(/AWS account: 123456789012/);
    expect(text).toMatch(/Potential AWS charges/);
    expect(text).toMatch(/never accepts model EULAs/);
    expect(text).toMatch(/CDK bootstrap \(CDKToolkit\): MISSING/);
    expect(io.execs).toHaveLength(0);
  });
  it('refuses to bootstrap without --bootstrap and stops when not confirmed', async () => {
    const io = fakeIo();
    await expect(install(deps(io, fakeAws()), { name: 'acp', region: 'us-east-1', adminEmail: 'a@b.co', yes: true, bootstrap: false, skipBuild: true, dryRun: false, context: {} })).rejects.toThrow(/--bootstrap/);
    const io2 = fakeIo(['n']);
    await expect(install(deps(io2, fakeAws()), { name: 'acp', region: 'us-east-1', adminEmail: 'a@b.co', yes: false, bootstrap: false, skipBuild: true, dryRun: false, context: {} })).rejects.toThrow(/cancelled/);
    expect(io.execs.concat(io2.execs)).toHaveLength(0);
  });
  it('writes a credential-free DeploymentSettings document that validates', () => {
    const md = deploymentMarkdown({ name: 'acp', region: 'us-east-1', adminEmail: 'a@b.co', yes: true, bootstrap: false, skipBuild: true, dryRun: false, context: {} }, '123456789012', { ConsoleUrl: 'https://d111.cloudfront.net', Secret: 'x' }, new Date());
    const r = validateMarkdown(md);
    expect(r.valid, JSON.stringify(r.issues)).toBe(true);
    expect(md).toContain('https://d111.cloudfront.net');
    expect(md).not.toContain('Secret');
  });
});

describe('backup and restore', () => {
  it('manifest hashes every file deterministically', () => {
    const m = buildManifest({ format: 'acp-backup/1', installation: 'acp', accountId: '1', region: 'r', createdAt: 't', cliVersion: 'v', tables: {} }, [
      { path: 'b.txt', content: 'two' },
      { path: 'a.txt', content: 'one' },
    ]);
    expect(m.files.map((f) => f.path)).toEqual(['a.txt', 'b.txt']);
    expect(m.files[0]!.sha256).toBe(createHash('sha256').update('one').digest('hex'));
  });
  it('writes a verifiable backup from paginated scans', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'acp-backup-'));
    const out = join(dir, 'b');
    let scans = 0;
    const aws = fakeAws({
      cfn: () => ({ Stacks: [{ StackStatus: 'CREATE_COMPLETE', Outputs: [] }] }),
      lambda: () => ({ Payload: new TextEncoder().encode(JSON.stringify({ documents: [{ docId: 'organisation', revision: 1, hash: 'h', markdown: '---\nkind: X\n---\n' }] })) }),
      dynamodb: (c) => {
        scans++;
        if (c.input.TableName === 'acp-acp-registry' && !c.input.ExclusiveStartKey) return { Items: [{ pk: { S: 'A' }, sk: { S: 'META' } }], LastEvaluatedKey: { pk: { S: 'A' } } };
        if (c.input.TableName === 'acp-acp-registry') return { Items: [{ pk: { S: 'B' }, sk: { S: 'META' } }] };
        return { Items: [] };
      },
    });
    const m = await backup(deps(fakeIo(), aws), aws, 'acp', out);
    expect(m.tables.registry!.items).toBe(2);
    expect(scans).toBe(9);
    expect(verifyBackup(out).installation).toBe('acp');
    writeFileSync(join(out, 'tables/registry.jsonl'), 'tampered\n');
    expect(() => verifyBackup(out)).toThrow(/checksum mismatch/);
  });
  it('refuses to restore into non-empty tables unless --force', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'acp-restore-'));
    mkdirSync(join(dir, 'tables'));
    writeFileSync(join(dir, 'tables/registry.jsonl'), '{"pk":{"S":"A"},"sk":{"S":"META"}}\n');
    const m = buildManifest({ format: 'acp-backup/1', installation: 'acp', accountId: '1', region: 'us-east-1', createdAt: 't', cliVersion: 'v', tables: { registry: { file: 'tables/registry.jsonl', items: 1 } } }, [{ path: 'tables/registry.jsonl', content: readFileSync(join(dir, 'tables/registry.jsonl')) }]);
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify(m));
    const writes: unknown[] = [];
    const aws = fakeAws({
      dynamodb: (c) => {
        if (c.constructor.name === 'ScanCommand') return { Items: c.input.TableName === 'acp-new-audit' ? [{ pk: { S: 'x' } }] : [] };
        writes.push(c.input);
        return { UnprocessedItems: {} };
      },
      cfn: () => ({ Stacks: [{ StackStatus: 'CREATE_COMPLETE', Outputs: [{ OutputKey: 'ConfigBucketName', OutputValue: 'bkt' }] }] }),
    });
    await expect(restore(deps(fakeIo(), aws), aws, dir, 'new', false, true)).rejects.toThrow(/non-empty tables: acp-new-audit/);
    expect(writes).toHaveLength(0);
    const counts = await restore(deps(fakeIo(), aws), aws, dir, 'new', true, true);
    expect(counts.registry).toBe(1);
  });
  it('retries unprocessed batch items with a bound', async () => {
    let n = 0;
    const aws = fakeAws({ dynamodb: (c) => (++n === 1 ? { UnprocessedItems: { t: c.input.RequestItems.t.slice(0, 1) } } : { UnprocessedItems: {} }) });
    expect(await batchWrite(aws, 't', [{ a: 1 }, { a: 2 }], async () => undefined)).toBe(2);
    const stuck = fakeAws({ dynamodb: (c) => ({ UnprocessedItems: { t: c.input.RequestItems.t } }) });
    await expect(batchWrite(stuck, 't', [{ a: 1 }], async () => undefined)).rejects.toThrow(/unprocessed/);
  });
});

describe('uninstall and upgrade guards', () => {
  it('requires typed confirmation and a second confirmation for purge', async () => {
    const aws = fakeAws();
    await expect(uninstall(deps(fakeIo(['wrong']), aws), aws, { name: 'acp', region: 'us-east-1', purge: false })).rejects.toThrow(/cancelled/);
    const io = fakeIo(['acp', 'nope']);
    await expect(uninstall(deps(io, aws), aws, { name: 'acp', region: 'us-east-1', purge: true })).rejects.toThrow(/purge not confirmed/);
    expect(io.execs).toHaveLength(0);
    const io2 = fakeIo(['acp']);
    const r = await uninstall(deps(io2, aws), aws, { name: 'acp', region: 'us-east-1', purge: false });
    expect(r.purged).toBe(false);
    expect(r.retained.join('\n')).toMatch(/acp-acp-audit/);
    expect((aws.dynamodb as any).calls).toHaveLength(0);
  });
  it('compares versions', () => {
    expect(compareVersions('1.2.0', '1.10.0')).toBeLessThan(0);
    expect(compareVersions('2.0.0', '1.9.9')).toBeGreaterThan(0);
  });
});

describe('validate', () => {
  it('passes for shipped defaults', () => {
    const r = validateDirectory(join(REPO, 'config', 'defaults'));
    expect(r.ok).toBe(true);
    expect(r.documents).toBeGreaterThan(10);
  });
  it('fails for a broken copy', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'acp-cfg-'));
    cpSync(join(REPO, 'config', 'defaults'), dir, { recursive: true });
    const tools = join(dir, 'tools.md');
    writeFileSync(tools, readFileSync(tools, 'utf8').replace('adapter: fixture-read', 'adapter: http-fetch'));
    const card = join(dir, 'agent-card-template.md');
    writeFileSync(card, readFileSync(card, 'utf8').replace('modelRefs: [demo-model]', 'modelRefs: [ghost-model]'));
    const r = validateDirectory(dir);
    expect(r.ok).toBe(false);
    expect(r.fileErrors.map((f) => f.file)).toContain('tools.md');
    const io = fakeIo();
    expect(await main(['validate', dir], deps(io, fakeAws()))).toBe(1);
    expect(io.lines.join('\n')).toMatch(/INVALID/);
  });
});

describe('bedrock-logging', () => {
  const bucket = 'acp-agent-control-plane-mlogs-123456789012-us-east-1';
  const withBedrock = (cfg: Record<string, unknown> | undefined) => {
    const aws = fakeAws() as AwsClients & { bedrock: Sendable & { calls: string[]; put?: any } };
    let current = cfg;
    const b = client((c) => {
      if (c.constructor.name === 'PutModelInvocationLoggingConfigurationCommand') {
        b.put = c.input.loggingConfig;
        current = c.input.loggingConfig;
        return {};
      }
      return { loggingConfig: current };
    }) as Sendable & { calls: string[]; put?: any };
    aws.bedrock = b;
    return aws;
  };
  it('reports without changing anything unless --enable is given', async () => {
    const io = fakeIo();
    const aws = withBedrock(undefined);
    expect(await main(['bedrock-logging', '--region', 'us-east-1'], deps(io, aws))).toBe(1);
    expect(aws.bedrock.calls).toEqual(['GetModelInvocationLoggingConfigurationCommand']);
    expect(io.lines.join('\n')).toMatch(/not enabled/);
  });
  it('--enable explains the account-wide change, asks, and sets metadata-only delivery to the installation bucket', async () => {
    const io = fakeIo(['y']);
    const aws = withBedrock({ s3Config: { bucketName: 'someone-elses-bucket' }, textDataDeliveryEnabled: true });
    expect(await main(['bedrock-logging', '--region', 'us-east-1', '--enable'], deps(io, aws))).toBe(0);
    expect(io.lines.join('\n')).toMatch(/ACCOUNT-WIDE[\s\S]*replaced/);
    expect(aws.bedrock.put).toEqual({ s3Config: { bucketName: bucket }, textDataDeliveryEnabled: false, imageDataDeliveryEnabled: false, embeddingDataDeliveryEnabled: false, videoDataDeliveryEnabled: false });
  });
  it('declining changes nothing', async () => {
    const io = fakeIo(['n']);
    const aws = withBedrock(undefined);
    expect(await main(['bedrock-logging', '--region', 'us-east-1', '--enable'], deps(io, aws))).not.toBe(0);
    expect(aws.bedrock.put).toBeUndefined();
  });
});
