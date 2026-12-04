import { describe, expect, it } from 'vitest';
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseCommand, UsageError } from '../lib/args';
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
  };
}
const deps = (io: Io, aws: AwsClients): Deps => ({ io, aws: () => aws, now: () => new Date('2026-12-02T00:00:00Z'), repoRoot: REPO, nodeVersion: 'v22.20.0' });

describe('argument parsing', () => {
  it('parses common options', () => {
    const p = parseCommand(['export', '--profile', 'p', '--region', 'us-east-1', '--name', 'acp-prod', '--out', 'x', '--yes']);
    expect(p.command).toBe('export');
    expect(p.common).toEqual({ profile: 'p', region: 'us-east-1', name: 'acp-prod', yes: true });
  });
  it('defaults to help and rejects bad input', () => {
    expect(parseCommand([]).command).toBe('help');
    expect(() => parseCommand(['nuke'])).toThrow(UsageError);
    expect(() => parseCommand(['install'])).toThrow(UsageError);
    expect(() => parseCommand(['export', '--region', 'mars-1'])).toThrow(/region/);
    expect(() => parseCommand(['export', '--name', 'Bad_Name'])).toThrow(/--name/);
    expect(() => parseCommand(['export', '--unknown'])).toThrow(UsageError);
  });
  it('main returns usage exit code', async () => {
    const io = fakeIo();
    expect(await main(['bogus'], deps(io, fakeAws()))).toBe(64);
    expect(await main(['help'], deps(io, fakeAws()))).toBe(0);
  });
});

describe('validate', () => {
  it('passes for shipped defaults', () => {
    const r = validateDirectory(join(REPO, 'config', 'defaults'));
    expect(r.ok).toBe(true);
    expect(r.documents).toBe(9);
    expect(r.templates).toBe(1);
  });
  it('fails for a broken copy', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'acp-cfg-'));
    cpSync(join(REPO, 'config', 'defaults'), dir, { recursive: true });
    const budgets = join(dir, 'budgets.md');
    writeFileSync(budgets, readFileSync(budgets, 'utf8').replace('dailyAlertThresholdPercent: 80', 'dailyAlertThresholdPercent: 800'));
    const card = join(dir, 'agent-card-template.md');
    writeFileSync(card, readFileSync(card, 'utf8').replace('modelRefs: [demo-model]', 'modelRefs: [ghost-model]'));
    const r = validateDirectory(dir);
    expect(r.ok).toBe(false);
    expect(r.fileErrors.map((f) => f.file)).toContain('budgets.md');
    expect(r.snapshotIssues.map((i) => i.message)).toContain('dangling model reference "ghost-model"');
    const io = fakeIo();
    expect(await main(['validate', dir], deps(io, fakeAws()))).toBe(1);
    expect(io.lines.join('\n')).toMatch(/INVALID/);
  });
});
