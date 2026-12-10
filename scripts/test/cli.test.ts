// SPDX-License-Identifier: Apache-2.0
import { afterAll, describe, expect, it } from 'vitest';
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { COMMANDS, HELP, parseCommand, UsageError } from '../lib/args';
import type { AwsClients, Sendable } from '../lib/aws';
import type { Deps } from '../lib/context';
import type { Io } from '../lib/io';
import { validateDirectory } from '../lib/config-commands';
import { main } from '../ac';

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
    cognito: client(over.cognito ?? none),
  };
}
const deps = (io: Io, aws: AwsClients): Deps => ({ io, aws: () => aws, now: () => new Date('2026-12-02T00:00:00Z'), repoRoot: REPO, nodeVersion: 'v22.20.0' });

describe('argument parsing', () => {
  it('parses common options', () => {
    const p = parseCommand(['validate', 'some/dir', '--profile', 'p', '--region', 'us-east-1', '--name', 'acp-prod', '--yes']);
    expect(p.command).toBe('validate');
    expect(p.positionals).toEqual(['some/dir']);
    expect(p.common).toEqual({ profile: 'p', region: 'us-east-1', name: 'acp-prod', yes: true });
  });
  it('defaults to help and rejects bad input', () => {
    expect(parseCommand([]).command).toBe('help');
    expect(() => parseCommand(['nuke'])).toThrow(UsageError);
    expect(parseCommand(['install']).common.name).toBe('acp');
    expect(() => parseCommand(['validate', '--region', 'mars-1'])).toThrow(/region/);
    expect(() => parseCommand(['validate', '--name', 'Bad_Name'])).toThrow(/--name/);
    expect(() => parseCommand(['validate', '--unknown'])).toThrow(UsageError);
  });
  it('no longer has commands or options for uploading configuration', () => {
    expect(COMMANDS).toEqual(['install', 'upgrade', 'uninstall', 'admin', 'status', 'validate', 'release', 'verify-release', 'version', 'help']);
    for (const gone of ['export', 'import', 'seed', 'activate']) expect(() => parseCommand([gone])).toThrow(/unknown command/);
    expect(() => parseCommand(['validate', '--activate'])).toThrow(UsageError);
    expect(() => parseCommand(['validate', '--out', 'x'])).toThrow(UsageError);
    expect(HELP).not.toMatch(/\b(export|import|upload|activate)\b/i);
  });
  it('main returns usage exit code', async () => {
    const io = fakeIo();
    expect(await main(['bogus'], deps(io, fakeAws()))).toBe(64);
    expect(await main(['export'], deps(io, fakeAws()))).toBe(64);
    expect(await main(['help'], deps(io, fakeAws()))).toBe(0);
    expect(io.lines.at(-1)).toBe(HELP);
  });
  it('prints the version from package.json', async () => {
    const io = fakeIo();
    expect(await main(['version'], deps(io, fakeAws()))).toBe(0);
    expect(io.lines).toEqual([(JSON.parse(readFileSync(join(REPO, 'package.json'), 'utf8')) as { version: string }).version]);
  });
});

describe('validate', () => {
  const DEMO = join(REPO, 'config', 'example');
  const copy = (): string => {
    const dir = mkdtempSync(join(tmpdir(), 'acp-content-'));
    dirs.push(dir);
    cpSync(DEMO, dir, { recursive: true });
    return dir;
  };
  const edit = (file: string, from: string, to: string) => {
    const before = readFileSync(file, 'utf8');
    if (!before.includes(from)) throw new Error(`fixture changed: ${file} no longer contains ${from}`);
    writeFileSync(file, before.replace(from, to));
  };
  const dirs: string[] = [];
  afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

  it('passes for the shipped demo content, including its people and seed plan', () => {
    const r = validateDirectory(DEMO);
    expect(r).toMatchObject({ ok: true, documents: 3, demo: true, fileErrors: [], snapshotIssues: [], contentProblems: [] });
    expect(r.useCaseCards).toBe(readdirSync(join(DEMO, 'use-cases')).length);
    expect(r.scenarioProfiles).toBe(readdirSync(join(DEMO, 'scenarios')).length);
  });

  it('checks the demo content by default and makes no AWS call', async () => {
    const io = fakeIo();
    const aws = fakeAws();
    expect(await main(['validate'], deps(io, aws))).toBe(0);
    expect(io.lines.at(-1)).toMatch(/^valid: 3 documents, \d+ use-case cards, \d+ scenario profiles, people and seed plan, 0 warnings \(.*config\/example\)$/);
    for (const c of [aws.sts, aws.cfn, aws.lambda, aws.dynamodb, aws.s3, aws.cognito]) expect((c as Sendable & { calls: string[] }).calls).toEqual([]);
  });

  it('accepts plain content without demo files, and counts it as such', () => {
    const dir = copy();
    for (const f of ['people.json', 'seed.json']) rmSync(join(dir, f));
    rmSync(join(dir, 'scenarios'), { recursive: true });
    const r = validateDirectory(dir);
    expect(r).toMatchObject({ ok: true, demo: false, scenarioProfiles: 0, documents: 3 });
  });

  it('fails for a broken copy and says where', async () => {
    const dir = copy();
    edit(join(dir, 'budgets.md'), 'alertThresholdPercent: 80', 'alertThresholdPercent: 800');
    edit(join(dir, 'use-cases', 'invoice-matching.md'), 'businessUnitId: corporate-services', 'businessUnitId: ghost-unit');
    const r = validateDirectory(dir);
    expect(r.ok).toBe(false);
    expect(r.fileErrors.map((f) => f.file)).toEqual(['budgets.md']);
    expect(r.snapshotIssues.map((i) => i.message)).toEqual(['required document "budgets" is missing', 'unknown business unit "ghost-unit"']);
    const io = fakeIo();
    expect(await main(['validate', dir], deps(io, fakeAws()))).toBe(1);
    expect(io.lines.filter((l) => l.startsWith('ERROR')).length).toBe(3);
    expect(io.lines.at(-1)).toMatch(/^INVALID: /);
  });

  it('reports a scenario profile with no use-case card', () => {
    const dir = copy();
    rmSync(join(dir, 'use-cases', 'invoice-matching.md'));
    const r = validateDirectory(dir);
    expect(r.ok).toBe(false);
    expect(r.contentProblems).toEqual(['scenario.invoice-matching: there is no use-case card "invoice-matching"']);
  });

  it('cross-checks the people and the seed plan of demo content', () => {
    const dir = copy();
    edit(join(dir, 'people.json'), 'helen.marsh@wattlebrook.example', 'helen.marsh@wattlebrook.invalid');
    const r = validateDirectory(dir);
    expect(r.ok).toBe(false);
    expect(r.fileErrors).toEqual([]);
    expect(r.contentProblems).toContain('people.json: demo-ceo needs a lower-case address ending in .example');
  });

  it('needs both demo files when one is present', () => {
    const dir = copy();
    rmSync(join(dir, 'seed.json'));
    expect(validateDirectory(dir).contentProblems).toEqual(['demo content needs both people.json and seed.json; seed.json is missing']);
  });

  it('refuses something that is not a directory', async () => {
    const io = fakeIo();
    expect(await main(['validate', join(DEMO, 'people.json')], deps(io, fakeAws()))).toBe(1);
    expect(io.lines.at(-1)).toMatch(/is not a directory$/);
  });
});
