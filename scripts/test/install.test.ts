// SPDX-License-Identifier: Apache-2.0
// `pnpm ac install | upgrade | uninstall | admin | status` against fake AWS clients and a fake shell: what is
// asked, what is run and in which order. No AWS call is made and nothing here is AWS evidence.
import { describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { OUTPUTS } from '@acp/contracts';
import { parseCommand, UsageError } from '../lib/args';
import type { AwsClients, Sendable } from '../lib/aws';
import type { Deps } from '../lib/context';
import type { Io } from '../lib/io';
import { cdkDeployArgs, checkNodeVersion, describeAdmin, describeAgentControl, keptResources, resolveOptions, resolveRegion, storedOptions } from '../install';
import { main } from '../ac';

const REPO = join(__dirname, '..', '..');
const ACCOUNT = '123456789012';
const CERT = `arn:aws:acm:us-east-1:${ACCOUNT}:certificate/abc`;

interface Fake {
  io: Io & { lines: string[]; execs: Array<{ args: string[]; env?: Record<string, string> }>; asked: string[] };
  aws: AwsClients;
  /** Stacks that exist, by name, with their outputs. `cdk deploy` (the fake shell) creates the installation's. */
  stacks: Map<string, Record<string, string>>;
  calls: Array<{ client: string; command: string; input: any }>;
  ops: Array<Record<string, unknown>>;
  deps: Deps;
}

function fake(opts: { answers?: string[]; stacks?: Record<string, Record<string, string>>; arn?: string; execCode?: (args: string[]) => number; opsResult?: (payload: any) => unknown; node?: string; env?: Record<string, string> } = {}): Fake {
  const stacks = new Map(Object.entries(opts.stacks ?? {}));
  const calls: Fake['calls'] = [];
  const ops: Fake['ops'] = [];
  const answers = [...(opts.answers ?? [])];
  const lines: string[] = [];
  const execs: Fake['io']['execs'] = [];
  const asked: string[] = [];
  const io: Fake['io'] = {
    lines,
    execs,
    asked,
    log: (m = '') => lines.push(m),
    warn: (m) => lines.push(`WARNING: ${m}`),
    ask: async (q) => {
      asked.push(q);
      return answers.shift() ?? '';
    },
    exec: async (_cmd, args, o) => {
      execs.push({ args, env: o?.env });
      const code = opts.execCode?.(args) ?? 0;
      if (code === 0 && args.includes('bootstrap')) stacks.set('CDKToolkit', {});
      if (code === 0 && args.includes('deploy')) {
        const ctx = Object.fromEntries(args.flatMap((a, i) => (args[i - 1] === '-c' ? [a.split(/=(.*)/s).slice(0, 2) as [string, string]] : [])));
        const name = ctx.installationName!;
        const { installationName: _n, ...install } = ctx;
        stacks.set(`${name}-foundation`, { [OUTPUTS.userPoolId]: 'eu-west-1_pool', [OUTPUTS.configBucket]: `acp-${name}-config-${ACCOUNT}-eu-west-1` });
        stacks.set(`${name}-console`, { [OUTPUTS.consoleUrl]: ctx.domainName ? `https://${ctx.domainName}` : 'https://d111.cloudfront.net', [OUTPUTS.distributionDomain]: 'd111.cloudfront.net' });
        stacks.set(`${name}-application`, { [OUTPUTS.version]: '0.1.0', [OUTPUTS.installOptions]: JSON.stringify(install) });
      }
      return { code, stdout: '' };
    },
  };
  const deleting = new Map<string, number>();
  const client = (name: string, handle: (command: string, input: any) => unknown): Sendable => ({
    send: async (c: any) => {
      const command = c.constructor.name as string;
      calls.push({ client: name, command, input: c.input });
      return handle(command, c.input);
    },
  });
  const aws: AwsClients = {
    region: 'eu-west-1',
    sts: client('sts', () => ({ Account: ACCOUNT, Arn: opts.arn ?? `arn:aws:sts::${ACCOUNT}:assumed-role/Admin/me`, UserId: 'AROAX:me' })),
    cfn: client('cfn', (command, input) => {
      if (command === 'DeleteStackCommand') return void stacks.delete(input.StackName);
      const outputs = stacks.get(input.StackName);
      if (!outputs) throw new Error(`Stack with id ${input.StackName} does not exist`);
      return { Stacks: [{ StackStatus: 'CREATE_COMPLETE', Outputs: Object.entries(outputs).map(([OutputKey, OutputValue]) => ({ OutputKey, OutputValue })) }] };
    }),
    lambda: client('lambda', (_command, input) => {
      const payload = JSON.parse(new TextDecoder().decode(input.Payload));
      ops.push(payload);
      const result = opts.opsResult?.(payload) ?? (payload.action === 'status' ? { adminEmail: 'head.of.it@example.org', organisation: null, awaitingErasure: 0 } : { email: payload.email, account: 'created', outcome: 'awaiting-setup' });
      if (result instanceof Error) return { FunctionError: 'Unhandled', Payload: new TextEncoder().encode(JSON.stringify({ errorMessage: result.message })) };
      return { Payload: new TextEncoder().encode(JSON.stringify(result)) };
    }),
    dynamodb: client('dynamodb', (command, input) => {
      // A deleted table is still listed for the first check, as at AWS, and gone at the next.
      if (command === 'DeleteTableCommand') return void deleting.set(input.TableName, 1);
      if (command === 'DescribeTableCommand') {
        const checksLeft = deleting.get(input.TableName) ?? 0;
        if (checksLeft > 0) return void deleting.set(input.TableName, checksLeft - 1);
        throw Object.assign(new Error(`Requested resource not found: Table: ${input.TableName} not found`), { name: 'ResourceNotFoundException' });
      }
      return {};
    }),
    s3: client('s3', (command) => (command === 'ListObjectVersionsCommand' ? { Versions: [{ Key: 'workspaces/a', VersionId: '1' }], DeleteMarkers: [{ Key: 'workspaces/b', VersionId: '2' }], IsTruncated: false } : {})),
    cognito: client('cognito', () => ({})),
  };
  const deps: Deps = { io, aws: () => aws, now: () => new Date('2026-12-02T00:00:00Z'), repoRoot: REPO, nodeVersion: opts.node ?? 'v22.20.0', env: opts.env ?? {}, sleep: async () => undefined };
  return { io, aws, stacks, calls, ops, deps };
}

const INSTALLED = {
  CDKToolkit: {},
  'acp-foundation': { [OUTPUTS.userPoolId]: 'eu-west-1_pool', [OUTPUTS.configBucket]: `acp-acp-config-${ACCOUNT}-eu-west-1` },
  'acp-console': { [OUTPUTS.consoleUrl]: 'https://register.example.org' },
  'acp-application': { [OUTPUTS.version]: '0.0.9', [OUTPUTS.installOptions]: JSON.stringify({ adminEmail: 'head.of.it@example.org', mfa: 'required', domainName: 'register.example.org', certificateArn: CERT, stageLabel: 'prod', logRetentionDays: '30' }) },
};
const text = (f: Fake) => f.io.lines.join('\n');
const execOf = (f: Fake, word: string) => f.io.execs.find((e) => e.args.includes(word));
const contextOf = (args: string[]) => Object.fromEntries(args.flatMap((a, i) => (args[i - 1] === '-c' ? [a.split(/=(.*)/s).slice(0, 2) as [string, string]] : [])));

describe('options', () => {
  it('needs Node 22.13 or newer', () => {
    expect(checkNodeVersion('v22.13.0')).toBeNull();
    expect(checkNodeVersion('v24.1.0')).toBeNull();
    expect(checkNodeVersion('v22.12.9')).toMatch(/22\.13 or newer/);
    expect(checkNodeVersion('v20.18.0')).toMatch(/found v20/);
  });

  it('takes the region from --region, else from the shell (AWS CloudShell sets AWS_REGION), and never guesses', () => {
    const f = fake();
    expect(resolveRegion({ ...f.deps, env: { AWS_REGION: 'ap-southeast-2' } }, parseCommand(['install']))).toBe('ap-southeast-2');
    expect(resolveRegion({ ...f.deps, env: { AWS_DEFAULT_REGION: 'eu-west-2' } }, parseCommand(['install']))).toBe('eu-west-2');
    expect(resolveRegion({ ...f.deps, env: { AWS_REGION: 'ap-southeast-2' } }, parseCommand(['install', '--region', 'us-east-1']))).toBe('us-east-1');
    expect(() => resolveRegion(f.deps, parseCommand(['install']))).toThrow(/--region is required/);
    expect(() => resolveRegion({ ...f.deps, env: { AWS_REGION: 'somewhere' } }, parseCommand(['install']))).toThrow(UsageError);
  });

  it('lays this run’s flags over the choices made at install; an empty flag removes one', () => {
    const stored = storedOptions(INSTALLED['acp-application']);
    expect(stored).toMatchObject({ adminEmail: 'head.of.it@example.org', mfa: 'required', domainName: 'register.example.org' });
    expect(resolveOptions(parseCommand(['upgrade']), stored)).toEqual(stored);
    expect(resolveOptions(parseCommand(['upgrade', '--mfa', 'optional', '--admin-email', ' New.Admin@Example.org ']), stored)).toMatchObject({ mfa: 'optional', adminEmail: 'new.admin@example.org', domainName: 'register.example.org' });
    const without = resolveOptions(parseCommand(['upgrade', '--domain', '', '--certificate-arn', '']), stored);
    expect(without).not.toHaveProperty('domainName');
    expect(without).not.toHaveProperty('certificateArn');
    // A stack output someone has tampered with cannot smuggle in other CDK context.
    expect(storedOptions({ [OUTPUTS.installOptions]: JSON.stringify({ adminEmail: 'a@example.org', lambdaDir: '/tmp/evil', mfa: 7 }) })).toEqual({ adminEmail: 'a@example.org' });
    expect(storedOptions({ [OUTPUTS.installOptions]: 'not json' })).toEqual({});
  });

  it('refuses choices that cannot work, before anything is contacted', () => {
    const bad = (...args: string[]) => () => resolveOptions(parseCommand(['install', ...args]), {});
    expect(bad('--admin-email', 'everyone')).toThrow(/valid email/);
    expect(bad('--domain', 'register.example.org')).toThrow(/used together/);
    expect(bad('--certificate-arn', CERT)).toThrow(/used together/);
    expect(bad('--domain', 'register.example.org', '--certificate-arn', CERT.replace('us-east-1', 'eu-west-1'))).toThrow(/us-east-1/);
    expect(bad('--mfa', 'off')).toThrow(/optional or required/);
    expect(bad('--ses-region', 'eu-west-1')).toThrow(/--ses-from-email/);
    expect(bad('--log-retention-days', 'forever')).toThrow(/number of days/);
  });

  it('AWS agents: full unless turned down, checked before anything is contacted, and kept by an upgrade', () => {
    const resolve = (stored: Record<string, string>, ...args: string[]) => resolveOptions(parseCommand(['upgrade', ...args]), stored);
    expect(resolve({})).toEqual({});
    expect(resolve({}, '--agent-control', 'read-only', '--agent-regions', ' eu-west-1, us-east-1,eu-west-1 ')).toEqual({ agentControl: 'read-only', agentRegions: 'eu-west-1,us-east-1' });
    expect(resolve({}, '--agent-tag', 'acp-switch=allowed')).toEqual({ agentTag: 'acp-switch=allowed' });
    const stored = { agentControl: 'full', agentRegions: 'eu-west-1,us-east-1', agentTag: 'acp-switch=allowed' };
    expect(resolve(stored)).toEqual(stored);
    // Turning the connection down drops what only made sense with it.
    expect(resolve(stored, '--agent-control', 'read-only')).toEqual({ agentControl: 'read-only', agentRegions: 'eu-west-1,us-east-1' });
    expect(resolve(stored, '--agent-control', 'off')).toEqual({ agentControl: 'off' });
    expect(() => resolve({}, '--agent-control', 'everything')).toThrow(/full, read-only or off/);
    expect(() => resolve({}, '--agent-regions', 'eu-west-1,*')).toThrow(/region codes/);
    expect(() => resolve({}, '--agent-tag', 'no-value')).toThrow(/key=value/);
    expect(() => resolve({}, '--agent-tag', 'aws:cloudformation:stack-name=x')).toThrow(/key=value/);
    expect(() => resolve({}, '--agent-control', 'read-only', '--agent-tag', 'acp-switch=allowed')).toThrow(/only used with --agent-control full/);
    expect(() => resolve({}, '--agent-control', 'off', '--agent-regions', 'eu-west-1')).toThrow(/not used with --agent-control off/);
    expect(contextOf(cdkDeployArgs({ name: 'acp', options: { adminEmail: 'a@example.org', ...stored } }))).toMatchObject(stored);
  });

  it('says what the installation will be able to do with AI agents, in each mode', () => {
    expect(describeAgentControl({}, 'eu-west-1')).toMatch(/find Amazon Bedrock agents and AgentCore runtimes in this account \(eu-west-1\), read how often they are used, estimate what that costs at AWS’s list prices, and switch them off and on when a person pauses.*It cannot run one/);
    expect(describeAgentControl({ agentRegions: 'eu-west-1,us-east-1', agentTag: 'acp-switch=allowed' }, 'eu-west-2')).toMatch(/\(eu-west-1, us-east-1\).*switch those tagged acp-switch=allowed off and on/);
    expect(describeAgentControl({ agentControl: 'read-only' }, 'eu-west-1')).toMatch(/no permission to change anything/);
    expect(describeAgentControl({ agentControl: 'off' }, 'eu-west-1')).toMatch(/no permission over AI agents.*declared/);
  });

  it('passes every choice to cdk as context and asks cdk for no second approval', () => {
    const args = cdkDeployArgs({ name: 'acp', profile: 'work', options: { adminEmail: 'a@example.org', mfa: 'required', sesFromEmail: 'no-reply@example.org' } });
    expect(args.slice(0, 6)).toEqual(['--filter', '@acp/infra-cdk', 'exec', 'cdk', 'deploy', '--all']);
    expect(contextOf(args)).toEqual({ installationName: 'acp', adminEmail: 'a@example.org', mfa: 'required', sesFromEmail: 'no-reply@example.org' });
    expect(args.join(' ')).toContain('--require-approval never --profile work');
    expect(args).not.toContain('--region');
  });
});

describe('install', () => {
  it('shows the plan, asks once, builds, deploys, gives the administrator an account and prints the console address', async () => {
    const f = fake({ answers: ['y'], stacks: { CDKToolkit: {} } });
    expect(await main(['install', '--admin-email', 'Head.Of.IT@Example.org', '--region', 'eu-west-1'], f.deps)).toBe(0);
    const out = text(f);
    expect(out).toContain(`AWS account:   ${ACCOUNT}`);
    expect(out).toContain('Administrator: head.of.it@example.org');
    expect(out).toMatch(/Nobody can sign themselves up/);
    expect(out).toMatch(/AI agents: {5}find Amazon Bedrock agents and AgentCore runtimes in this account \(eu-west-1\)/);
    expect(out).not.toMatch(/new in this version/);
    expect(out).toMatch(/AWS bills your account/);
    expect(out).toMatch(/no verified monthly figure/);
    expect(out).toMatch(/maintainers charge nothing and receive nothing/);
    expect(f.io.asked).toHaveLength(1);
    expect(f.io.asked[0]).toContain(`account ${ACCOUNT}, region eu-west-1`);
    // Order: build the functions, build the console, deploy. No bootstrap: the account was already prepared.
    expect(f.io.execs.map((e) => e.args.find((a) => ['build:lambdas', 'build', 'deploy', 'bootstrap'].includes(a)))).toEqual(['build:lambdas', 'build', 'deploy']);
    const deploy = execOf(f, 'deploy')!;
    expect(contextOf(deploy.args)).toEqual({ installationName: 'acp', adminEmail: 'head.of.it@example.org' });
    expect(deploy.env).toEqual({ AWS_REGION: 'eu-west-1', AWS_DEFAULT_REGION: 'eu-west-1' });
    expect(f.ops).toEqual([{ action: 'invite-administrator', email: 'head.of.it@example.org' }]);
    expect(out).toMatch(/emailed head\.of\.it@example\.org a temporary password \(good for 7 days\)/);
    expect(out).toMatch(/sign in at https:\/\/d111\.cloudfront\.net, choose their own password and name the organisation/);
    expect(out).toContain('Console: https://d111.cloudfront.net');
  });

  it('with your own domain, says what to point it at and changes no DNS itself', async () => {
    const f = fake();
    expect(await main(['install', '--admin-email', 'head.of.it@example.org', '--domain', 'ai.example.org', '--certificate-arn', CERT, '--region', 'eu-west-1', '--yes', '--bootstrap'], f.deps)).toBe(0);
    const out = f.io.lines.join('\n');
    expect(out).toContain('Console: https://ai.example.org');
    expect(out).toContain('Point ai.example.org at d111.cloudfront.net in your DNS');
    expect(f.calls.map((c) => c.client)).not.toContain('route53');
    f.io.lines.length = 0;
    expect(await main(['status', '--region', 'eu-west-1'], f.deps)).toBe(0);
    expect(f.io.lines.join('\n')).toContain('Your DNS record for it points at: d111.cloudfront.net');
  });

  it('asks for the administrator when none is given, and will not install for nobody', async () => {
    const asked = fake({ answers: ['Someone@Example.org', 'y'], stacks: { CDKToolkit: {} }, env: { AWS_REGION: 'eu-west-1' } });
    expect(await main(['install'], asked.deps)).toBe(0);
    expect(asked.io.asked[0]).toMatch(/first administrator/);
    expect(asked.ops).toEqual([{ action: 'invite-administrator', email: 'someone@example.org' }]);

    for (const answers of [[], ['not an address']]) {
      const f = fake({ answers, stacks: { CDKToolkit: {} }, env: { AWS_REGION: 'eu-west-1' } });
      expect(await main(['install'], f.deps)).toBe(64);
      expect(f.io.execs).toEqual([]);
      expect(f.ops).toEqual([]);
    }
  });

  it('changes nothing on --dry-run, on "no", with root credentials or with an old Node.js', async () => {
    const args = ['install', '--admin-email', 'a@example.org', '--region', 'eu-west-1'];
    const dry = fake({ stacks: { CDKToolkit: {} } });
    expect(await main([...args, '--dry-run'], dry.deps)).toBe(0);
    expect(text(dry)).toMatch(/--dry-run: nothing was changed/);
    const no = fake({ answers: ['n'], stacks: { CDKToolkit: {} } });
    expect(await main(args, no.deps)).toBe(2);
    const root = fake({ answers: ['y'], arn: `arn:aws:iam::${ACCOUNT}:root` });
    expect(await main(args, root.deps)).toBe(1);
    expect(text(root)).toMatch(/root credentials/);
    const old = fake({ answers: ['y'], node: 'v20.11.0' });
    expect(await main(args, old.deps)).toBe(1);
    for (const f of [dry, no, root, old]) {
      expect(f.io.execs).toEqual([]);
      expect(f.ops).toEqual([]);
      expect(f.calls.some((c) => /Delete|Update|Create/.test(c.command))).toBe(false);
    }
  });

  it('prepares the account for CDK only when allowed: --bootstrap, or a yes to its own question', async () => {
    const args = ['install', '--admin-email', 'a@example.org', '--region', 'eu-west-1'];
    const flagged = fake({ answers: ['y'] });
    expect(await main([...args, '--bootstrap'], flagged.deps)).toBe(0);
    const bootstrap = execOf(flagged, 'bootstrap')!;
    expect(bootstrap.args).toContain(`aws://${ACCOUNT}/eu-west-1`);
    // cdk runs the app for a bootstrap too, and the app refuses to build without the administrator's address
    // (found on the first real install): it gets the same choices as the deploy, and runs after the build.
    expect(contextOf(bootstrap.args)).toEqual(contextOf(execOf(flagged, 'deploy')!.args));
    expect(contextOf(bootstrap.args)).toMatchObject({ installationName: 'acp', adminEmail: 'a@example.org' });
    expect(flagged.io.execs.map((e) => e.args.find((a) => ['build:lambdas', 'build', 'deploy', 'bootstrap'].includes(a)))).toEqual(['build:lambdas', 'build', 'bootstrap', 'deploy']);

    const agreed = fake({ answers: ['y', 'y'] });
    expect(await main(args, agreed.deps)).toBe(0);
    expect(agreed.io.asked[1]).toMatch(/Prepare this account and region for CDK/);
    expect(execOf(agreed, 'bootstrap')).toBeDefined();

    const declined = fake({ answers: ['y', 'n'] });
    expect(await main(args, declined.deps)).toBe(1);
    expect(text(declined)).toMatch(/Run again with --bootstrap/);
    // --yes answers the plan, never the question about preparing the account.
    const unattended = fake();
    expect(await main([...args, '--yes'], unattended.deps)).toBe(1);
    for (const f of [declined, unattended]) expect(f.io.execs).toEqual([]);
  });

  it('stops at a failed build or deploy, says no data was deleted and does not go on to make accounts', async () => {
    const args = ['install', '--admin-email', 'a@example.org', '--region', 'eu-west-1', '--yes'];
    const build = fake({ stacks: { CDKToolkit: {} }, execCode: (a) => (a.includes('build:lambdas') ? 1 : 0) });
    expect(await main(args, build.deps)).toBe(1);
    expect(execOf(build, 'deploy')).toBeUndefined();
    const deploy = fake({ stacks: { CDKToolkit: {} }, execCode: (a) => (a.includes('deploy') ? 1 : 0) });
    expect(await main(args, deploy.deps)).toBe(1);
    expect(text(deploy)).toMatch(/no data is deleted/);
    expect(deploy.ops).toEqual([]);
  });

  it('is still installed when the administrator’s account cannot be made, and says how to try again', async () => {
    const f = fake({ stacks: { CDKToolkit: {} }, opsResult: () => new Error('LimitExceededException: daily email limit') });
    expect(await main(['install', '--admin-email', 'a@example.org', '--region', 'eu-west-1', '--yes'], f.deps)).toBe(0);
    expect(text(f)).toMatch(/WARNING: The installation is deployed, but the administrator's account could not be made/);
    expect(text(f)).toContain('pnpm ac admin --email a@example.org --name acp --region eu-west-1');
    expect(text(f)).toContain('Console: https://d111.cloudfront.net');
  });

  it('run again on an existing installation, keeps its choices and names a new administrator if asked to', async () => {
    const f = fake({ stacks: INSTALLED, opsResult: (p) => ({ email: p.email, account: 'created', outcome: 'invited' }) });
    expect(await main(['install', '--admin-email', 'new.admin@example.org', '--region', 'eu-west-1', '--yes'], f.deps)).toBe(0);
    expect(contextOf(execOf(f, 'deploy')!.args)).toEqual({ installationName: 'acp', adminEmail: 'new.admin@example.org', mfa: 'required', domainName: 'register.example.org', certificateArn: CERT, stageLabel: 'prod', logRetentionDays: '30' });
    // An installation made before the connection to AWS agents existed is told about it before anyone agrees.
    expect(text(f)).toMatch(/new in this version: --agent-control read-only or off turns it down/);
    expect(text(f)).toContain('Administrator: new.admin@example.org (was head.of.it@example.org)');
    expect(text(f)).toMatch(/An administrator invitation is waiting for them/);
  });
});

describe('upgrade', () => {
  it('deploys this checkout with the choices made at install, warns that nothing migrates data, and re-invites nobody', async () => {
    const f = fake({ stacks: INSTALLED });
    expect(await main(['upgrade', '--region', 'eu-west-1', '--yes'], f.deps)).toBe(0);
    expect(text(f)).toMatch(/Version: {7}0\.0\.9 → \d+\.\d+\.\d+/);
    expect(text(f)).toMatch(/no data migration between versions/);
    expect(contextOf(execOf(f, 'deploy')!.args)).toMatchObject({ adminEmail: 'head.of.it@example.org', mfa: 'required', domainName: 'register.example.org', certificateArn: CERT });
    expect(f.io.asked).toEqual([]);
    expect(f.ops).toEqual([]);
    expect(text(f)).toContain('Console: https://register.example.org');
  });

  it('refuses when there is nothing to upgrade', async () => {
    const f = fake({ stacks: { CDKToolkit: {} } });
    expect(await main(['upgrade', '--region', 'eu-west-1', '--yes'], f.deps)).toBe(1);
    expect(text(f)).toMatch(/No installation called "acp" was found in eu-west-1/);
    expect(f.io.execs).toEqual([]);
  });
});

describe('admin and status', () => {
  it('admin gives someone an administrator account from the AWS account and says what happened', async () => {
    const f = fake({ stacks: INSTALLED, opsResult: (p) => ({ email: p.email, account: 'exists', outcome: 'made-administrator' }) });
    expect(await main(['admin', '--email', 'Deputy@Example.org', '--region', 'eu-west-1'], f.deps)).toBe(0);
    expect(f.ops).toEqual([{ action: 'invite-administrator', email: 'deputy@example.org' }]);
    expect(text(f)).toMatch(/already has an account; no email was sent/);
    expect(text(f)).toMatch(/recorded in its audit trail as done from the AWS account/);
    const none = fake({ stacks: INSTALLED });
    expect(await main(['admin', '--region', 'eu-west-1'], none.deps)).toBe(64);
    expect(none.ops).toEqual([]);
    const refused = fake({ stacks: INSTALLED, opsResult: () => new Error('the organisation has not been set up yet') });
    expect(await main(['admin', '--email', 'deputy@example.org', '--region', 'eu-west-1'], refused.deps)).toBe(1);
  });

  it('describes each outcome in plain words', () => {
    const say = (account: 'created' | 'resent' | 'exists', outcome: 'awaiting-setup' | 'invited' | 'made-administrator' | 'already-administrator') => describeAdmin({ email: 'a@example.org', account, outcome }, 'https://c.example').join(' ');
    expect(say('resent', 'awaiting-setup')).toMatch(/a new temporary password/);
    expect(say('created', 'invited')).toMatch(/sign in at https:\/\/c\.example and accept it/);
    expect(say('exists', 'already-administrator')).toMatch(/nothing was changed/);
  });

  it('status shows the stacks, the console address, the version and whether the organisation is set up', async () => {
    const f = fake({ stacks: INSTALLED, opsResult: () => ({ adminEmail: 'head.of.it@example.org', organisation: { name: 'Wattlebrook Flowers', status: 'active', createdAt: '2026-12-02T10:00:00.000Z' }, awaitingErasure: 0 }) });
    expect(await main(['status', '--region', 'eu-west-1'], f.deps)).toBe(0);
    expect(text(f)).toContain('acp-foundation: CREATE_COMPLETE');
    expect(text(f)).toContain('Console: https://register.example.org');
    expect(text(f)).toContain('Organisation: Wattlebrook Flowers (active, set up 2026-12-02)');
    const empty = fake();
    expect(await main(['status', '--region', 'eu-west-1'], empty.deps)).toBe(1);
    expect(text(empty)).toMatch(/Nothing is installed under this name here/);
    expect(empty.ops).toEqual([]);
  });
});

describe('uninstall', () => {
  const stackDeletes = (f: Fake) => f.calls.filter((c) => c.command === 'DeleteStackCommand').map((c) => c.input.StackName);
  const dataCalls = (f: Fake) => f.calls.filter((c) => ['dynamodb', 's3', 'cognito'].includes(c.client));

  it('removes the stacks after the name is typed, keeps the data and says exactly what is left and how to remove it', async () => {
    const f = fake({ stacks: INSTALLED, answers: ['acp'] });
    expect(await main(['uninstall', '--region', 'eu-west-1'], f.deps)).toBe(0);
    // The stack that holds the data stays: its tables and bucket have fixed names, so installing again needs it.
    expect(stackDeletes(f)).toEqual(['acp-application', 'acp-console']);
    expect(f.stacks.has('acp-foundation')).toBe(true);
    expect(dataCalls(f)).toEqual([]);
    const out = text(f);
    expect(out).toContain('KEPT, in the stack acp-foundation');
    expect(out).toContain('DynamoDB tables acp-acp-registry, acp-acp-config, acp-acp-ledger, acp-acp-audit');
    expect(out).toContain(`S3 bucket acp-acp-config-${ACCOUNT}-eu-west-1`);
    expect(out).toContain('Cognito user pool acp-acp (eu-west-1_pool)');
    expect(out).toContain('pnpm ac uninstall --name acp --region eu-west-1 --delete-data');
    expect(out).toContain('pnpm ac install --name acp --region eu-west-1');
    expect(f.stacks.has('CDKToolkit')).toBe(true);
  });

  it('does nothing unless the name is typed exactly; --yes alone is not enough', async () => {
    const wrong = fake({ stacks: INSTALLED, answers: ['yes'] });
    expect(await main(['uninstall', '--region', 'eu-west-1'], wrong.deps)).toBe(2);
    const yes = fake({ stacks: INSTALLED });
    expect(await main(['uninstall', '--region', 'eu-west-1', '--yes'], yes.deps)).toBe(2);
    const other = fake({ stacks: INSTALLED });
    expect(await main(['uninstall', '--region', 'eu-west-1', '--yes', '--confirm-name', 'prod'], other.deps)).toBe(2);
    for (const f of [wrong, yes, other]) {
      expect(stackDeletes(f)).toEqual([]);
      expect(dataCalls(f)).toEqual([]);
    }
    const scripted = fake({ stacks: INSTALLED });
    expect(await main(['uninstall', '--region', 'eu-west-1', '--yes', '--confirm-name', 'acp'], scripted.deps)).toBe(0);
    expect(stackDeletes(scripted)).toHaveLength(2);
  });

  it('erases the data only with --delete-data and a second typed confirmation', async () => {
    const half = fake({ stacks: INSTALLED, answers: ['acp', 'acp'] });
    expect(await main(['uninstall', '--region', 'eu-west-1', '--delete-data'], half.deps)).toBe(2);
    expect(stackDeletes(half)).toEqual([]);
    expect(dataCalls(half)).toEqual([]);

    const f = fake({ stacks: INSTALLED, answers: ['acp', 'DELETE acp'] });
    expect(await main(['uninstall', '--region', 'eu-west-1', '--delete-data'], f.deps)).toBe(0);
    expect(f.io.asked[1]).toContain('DELETE acp');
    expect(text(f)).toMatch(/WARNING: Erasing the data cannot be undone/);
    expect(stackDeletes(f)).toEqual(['acp-application', 'acp-console', 'acp-foundation']);
    // The stacks go first; then the tables, every version in the bucket and the bucket, then the user pool.
    const order = f.calls.filter((c) => c.command === 'DeleteStackCommand' || ['dynamodb', 's3', 'cognito'].includes(c.client)).map((c) => c.command);
    expect(order).toEqual(['DeleteStackCommand', 'DeleteStackCommand', 'DeleteStackCommand', 'DeleteTableCommand', 'DeleteTableCommand', 'DeleteTableCommand', 'DeleteTableCommand', 'ListObjectVersionsCommand', 'DeleteObjectsCommand', 'DeleteBucketCommand', 'UpdateUserPoolCommand', 'DeleteUserPoolCommand', ...Array(8).fill('DescribeTableCommand')]);
    // "Erased" is said only once AWS no longer lists the tables: each was still there at the first look and gone at the second.
    expect(text(f)).toMatch(/waiting for AWS to finish removing the tables/);
    expect(text(f).indexOf('The data has been erased')).toBeGreaterThan(text(f).indexOf('waiting for AWS'));
    expect(f.calls.filter((c) => c.command === 'DeleteTableCommand').map((c) => c.input.TableName)).toEqual(['acp-acp-registry', 'acp-acp-config', 'acp-acp-ledger', 'acp-acp-audit']);
    expect(f.calls.find((c) => c.command === 'DeleteObjectsCommand')!.input).toEqual({ Bucket: `acp-acp-config-${ACCOUNT}-eu-west-1`, Delete: { Objects: [{ Key: 'workspaces/a', VersionId: '1' }, { Key: 'workspaces/b', VersionId: '2' }], Quiet: true } });
    // Lifting deletion protection keeps registration closed for the moment the pool still exists.
    expect(f.calls.find((c) => c.command === 'UpdateUserPoolCommand')!.input).toEqual({ UserPoolId: 'eu-west-1_pool', DeletionProtection: 'INACTIVE', AdminCreateUserConfig: { AllowAdminCreateUserOnly: true } });
    expect(f.calls.find((c) => c.command === 'DeleteUserPoolCommand')!.input).toEqual({ UserPoolId: 'eu-west-1_pool' });
  });

  it('erases kept data after an earlier uninstall, finding it by name', async () => {
    const f = fake({ stacks: { CDKToolkit: {} }, answers: ['acp', 'DELETE acp'] });
    expect(await main(['uninstall', '--region', 'eu-west-1', '--delete-data'], f.deps)).toBe(0);
    expect(stackDeletes(f)).toEqual([]);
    expect(f.calls.filter((c) => c.command === 'DeleteTableCommand')).toHaveLength(4);
    expect(f.calls.find((c) => c.command === 'DeleteBucketCommand')!.input).toEqual({ Bucket: `acp-acp-config-${ACCOUNT}-eu-west-1` });
    // The pool's id was an output of the stack that is gone: the person is told where to delete it by hand.
    expect(f.calls.some((c) => c.client === 'cognito')).toBe(false);
    expect(text(f)).toMatch(/pool called acp-acp is still listed in the Cognito console/);
  });

  it('installing again after an uninstall deploys onto the kept data', async () => {
    const f = fake({ stacks: INSTALLED, answers: ['acp'] });
    expect(await main(['uninstall', '--region', 'eu-west-1'], f.deps)).toBe(0);
    expect(await main(['install', '--admin-email', 'head.of.it@example.org', '--region', 'eu-west-1', '--yes'], f.deps)).toBe(0);
    expect(f.stacks.has('acp-application')).toBe(true);
  });

  it('names what an uninstall keeps', () => {
    const kept = keptResources('prod', ACCOUNT, 'eu-west-1', {});
    expect(kept.tables).toEqual(['acp-prod-registry', 'acp-prod-config', 'acp-prod-ledger', 'acp-prod-audit']);
    expect(kept.bucket).toBe(`acp-prod-config-${ACCOUNT}-eu-west-1`);
    expect(kept.lines).toHaveLength(3);
  });
});
