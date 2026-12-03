// Ops-requested CLI behaviour: stack tags for disposable installs and non-interactive teardown.
import { describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { parseCommand, UsageError, tagsFrom } from '../lib/args';
import type { AwsClients, Sendable } from '../lib/aws';
import type { Deps } from '../lib/context';
import type { Io } from '../lib/io';
import { cdkArgs, installInputFrom } from '../install';
import { uninstall } from '../uninstall';
import { doctor } from '../doctor';

const REPO = join(__dirname, '..', '..');
function io(answers: string[] = []): Io & { asked: number; execs: string[][]; warnings: string[] } {
  const state = { asked: 0, execs: [] as string[][], warnings: [] as string[] };
  return Object.assign(state, {
    log: () => undefined,
    warn: (m: string) => {
      state.warnings.push(m);
    },
    ask: async () => {
      state.asked++;
      return answers.shift() ?? '';
    },
    exec: async (cmd: string, args: string[]) => {
      state.execs.push([cmd, ...args]);
      return { code: 0, stdout: '' };
    },
  });
}
const client = (h: () => unknown = () => ({})): Sendable => ({ send: async () => h() });
const aws = (): AwsClients => ({ region: 'us-east-1', sts: client(), cfn: client(() => ({ Stacks: [] })), lambda: client(), dynamodb: client(), s3: client() });
const deps = (i: Io): Deps => ({ io: i, aws: () => aws(), now: () => new Date('2026-12-02T00:00:00Z'), repoRoot: REPO, nodeVersion: 'v22.20.0' });

describe('--automation-client', () => {
  it('is off by default and passes automationClient=true to CDK only when asked', () => {
    const base = ['install', '--region', 'us-east-1', '--name', 'fleet', '--admin-email', 'a@example.org'];
    expect(cdkArgs('deploy', installInputFrom(parseCommand(base))).join(' ')).not.toContain('automationClient');
    expect(cdkArgs('deploy', installInputFrom(parseCommand([...base, '--automation-client']))).join(' ')).toContain('-c automationClient=true');
  });
});

describe('--tag', () => {
  it('validates and propagates tags to every stack via cdk --tags', () => {
    const p = parseCommand(['install', '--region', 'us-east-1', '--name', 'acp-test-run42', '--admin-email', 'a@example.org', '--tag', 'acp:test-run=run42', '--tag', 'Owner=release-validation']);
    expect(tagsFrom(p)).toEqual({ 'acp:test-run': 'run42', Owner: 'release-validation' });
    const args = cdkArgs('deploy', installInputFrom(p));
    expect(args.join(' ')).toContain('--tags acp:test-run=run42');
    expect(args.join(' ')).toContain('--tags Owner=release-validation');
    expect(cdkArgs('destroy', installInputFrom(p)).join(' ')).not.toContain('--tags');
  });
  it('rejects malformed or shell-like tags', () => {
    expect(() => parseCommand(['install', '--tag', 'novalue'])).toThrow(UsageError);
    expect(() => parseCommand(['install', '--tag', 'k=$(whoami)'])).toThrow(UsageError);
    expect(() => parseCommand(['install', '--tag', `${'k'.repeat(65)}=v`])).toThrow(UsageError);
  });
});

describe('non-interactive uninstall', () => {
  it('requires --confirm-name with --yes and never prompts', async () => {
    const i = io();
    await expect(uninstall(deps(i), aws(), { name: 'acp-test-run42', region: 'us-east-1', purge: true, yes: true })).rejects.toThrow(/confirm-name/);
    expect(i.execs).toHaveLength(0);
    const ok = io();
    const r = await uninstall(deps(ok), aws(), { name: 'acp-test-run42', region: 'us-east-1', purge: true, yes: true, confirmName: 'acp-test-run42' });
    expect(r.purged).toBe(true);
    expect(ok.asked).toBe(0);
    expect(ok.execs[0]!.join(' ')).toContain('cdk destroy');
    expect(ok.warnings.join(' ')).toMatch(/invocation logging for us-east-1 is an account-wide setting/);
  });
  it('keeps typed confirmations for humans', async () => {
    const i = io(['acp', 'PURGE acp']);
    const r = await uninstall(deps(i), aws(), { name: 'acp', region: 'us-east-1', purge: true });
    expect(r.purged).toBe(true);
    expect(i.asked).toBe(2);
  });
  it('rejects a --confirm-name that differs from --name at parse time', () => {
    expect(() => parseCommand(['uninstall', '--name', 'acp-a', '--confirm-name', 'acp-b', '--yes'])).toThrow(/confirm-name/);
  });
});

describe('doctor is non-interactive', () => {
  it('runs read-only checks without prompting', async () => {
    const i = io();
    const r = await doctor(deps(i), aws(), 'acp-test-run42');
    expect(i.asked).toBe(0);
    expect(r.ok).toBe(false); // no stacks found
  });
});
