// SPDX-License-Identifier: Apache-2.0
// `pnpm ac install | upgrade | uninstall | admin | status`: an organisation installs ACP in its own
// AWS account from a checkout of this repository. Built on the CDK app in infra/cdk; nothing is published by
// the maintainers and nothing is sent to them.
//   install / upgrade: preflight → plan → confirm → (bootstrap) → build → cdk deploy → administrator's account
//   uninstall:         delete the stacks; data is kept unless --delete-data is confirmed a second time
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DeleteStackCommand } from '@aws-sdk/client-cloudformation';
import { DeleteUserPoolCommand, UpdateUserPoolCommand } from '@aws-sdk/client-cognito-identity-provider';
import { DeleteTableCommand, DescribeTableCommand } from '@aws-sdk/client-dynamodb';
import { DeleteBucketCommand, DeleteObjectsCommand, ListObjectVersionsCommand } from '@aws-sdk/client-s3';
import { AGENT_CONTROL_MODES, EMAIL_REGEX, INSTALL_OPTION_KEYS, LIMITS, OUTPUTS, STACKS, TABLE_NAMES, physicalTableName, stackName, type InstallOptionKey, type InstallOptions } from '@acp/contracts';
import { UsageError, type ParsedCommand } from './lib/args';
import { assertNotRoot, callerIdentity, describeStack, installationStacks, invokeOps, mergedOutputs, type AwsClients, type StackInfo } from './lib/aws';
import { CliError, confirm, confirmTyped } from './lib/io';
import type { Deps } from './lib/context';

export const MIN_NODE = [22, 13] as const;

export function checkNodeVersion(version: string): string | null {
  const [maj = 0, min = 0] = version.replace(/^v/, '').split('.').map(Number);
  return maj < MIN_NODE[0] || (maj === MIN_NODE[0] && min < MIN_NODE[1]) ? `Node.js ${MIN_NODE.join('.')} or newer is required (found ${version})` : null;
}

const REGION_RE = /^[a-z]{2}(-[a-z]+)+-\d$/;

/** The region to work in: --region, or the one the shell is already in (AWS CloudShell sets AWS_REGION). */
export function resolveRegion(deps: Deps, p: ParsedCommand): string {
  const env = deps.env ?? process.env;
  const region = p.common.region ?? env.AWS_REGION ?? env.AWS_DEFAULT_REGION;
  if (!region) throw new UsageError('--region is required, for example --region ap-southeast-2 (in AWS CloudShell it defaults to the region the console is showing)');
  if (!REGION_RE.test(region)) throw new UsageError(`"${region}" is not an AWS region code`);
  return region;
}

/** Command-line flag → the CDK context key it sets. */
export const OPTION_FLAGS: Array<[string, InstallOptionKey]> = [
  ['admin-email', 'adminEmail'],
  ['domain', 'domainName'],
  ['certificate-arn', 'certificateArn'],
  ['ses-from-email', 'sesFromEmail'],
  ['ses-region', 'sesRegion'],
  ['mfa', 'mfa'],
  ['log-retention-days', 'logRetentionDays'],
  ['agent-control', 'agentControl'],
  ['agent-regions', 'agentRegions'],
  ['agent-tag', 'agentTag'],
];

/** The choices recorded by an earlier install (the InstallOptions stack output). Unknown keys are dropped. */
export function storedOptions(outputs: Record<string, string>): InstallOptions {
  try {
    const raw = JSON.parse(outputs[OUTPUTS.installOptions] ?? '{}') as Record<string, unknown>;
    return Object.fromEntries(INSTALL_OPTION_KEYS.filter((k) => typeof raw[k] === 'string' && raw[k] !== '').map((k) => [k, raw[k] as string]));
  } catch {
    return {};
  }
}

/** Earlier choices with this run's flags laid over them. A flag given as an empty string removes the choice. */
export function resolveOptions(p: ParsedCommand, stored: InstallOptions): InstallOptions {
  const o: InstallOptions = { ...stored };
  for (const [flag, key] of OPTION_FLAGS) {
    const v = p.values[flag];
    if (typeof v !== 'string') continue;
    if (v.trim() === '') delete o[key];
    else o[key] = v.trim();
  }
  if (o.adminEmail) {
    o.adminEmail = o.adminEmail.toLowerCase();
    if (o.adminEmail.length > 254 || !EMAIL_REGEX.test(o.adminEmail)) throw new UsageError('--admin-email is not a valid email address');
  }
  if (Boolean(o.domainName) !== Boolean(o.certificateArn)) throw new UsageError('--domain and --certificate-arn are used together: give both or neither');
  if (o.certificateArn && !/^arn:aws[a-z-]*:acm:us-east-1:\d{12}:certificate\//.test(o.certificateArn)) throw new UsageError('--certificate-arn must be an AWS Certificate Manager certificate in us-east-1 (CloudFront reads certificates only from there)');
  if (o.mfa && o.mfa !== 'optional' && o.mfa !== 'required') throw new UsageError('--mfa must be optional or required');
  if (o.sesRegion && !o.sesFromEmail) throw new UsageError('--ses-region is only used together with --ses-from-email');
  if (o.logRetentionDays && !/^\d{1,4}$/.test(o.logRetentionDays)) throw new UsageError('--log-retention-days must be a number of days');
  if (o.agentControl && !(AGENT_CONTROL_MODES as readonly string[]).includes(o.agentControl)) throw new UsageError('--agent-control must be full, read-only or off');
  if (o.agentRegions) {
    const regions = [...new Set(o.agentRegions.split(',').map((r) => r.trim()).filter(Boolean))];
    if (regions.length === 0 || regions.length > 10 || regions.some((r) => !REGION_RE.test(r))) throw new UsageError('--agent-regions takes up to 10 AWS region codes separated by commas, for example eu-west-1,us-east-1');
    o.agentRegions = regions.join(',');
  }
  if (o.agentTag && (!/^[A-Za-z0-9 _.:/+@-]{1,128}=[A-Za-z0-9 _.:/+@-]{0,256}$/.test(o.agentTag) || o.agentTag.toLowerCase().startsWith('aws:'))) throw new UsageError('--agent-tag must be key=value, for example acp-switch=allowed');
  const control = o.agentControl ?? 'full';
  // Turning the connection down drops the choices that only made sense with it, unless they were given in this run.
  if (control !== 'full' && o.agentTag) {
    if (typeof p.values['agent-tag'] === 'string' && p.values['agent-tag'].trim() !== '') throw new UsageError('--agent-tag limits switching, so it is only used with --agent-control full');
    delete o.agentTag;
  }
  if (control === 'off' && o.agentRegions) {
    if (typeof p.values['agent-regions'] === 'string' && p.values['agent-regions'].trim() !== '') throw new UsageError('--agent-regions is not used with --agent-control off');
    delete o.agentRegions;
  }
  return o;
}

/** What the installation will be able to do with AI agents in the AWS account, said before anyone agrees to it. */
export function describeAgentControl(o: InstallOptions, region: string): string {
  const control = o.agentControl ?? 'full';
  if (control === 'off') return 'nothing: the installation is given no permission over AI agents, and every entry stays "declared"';
  const where = (o.agentRegions ?? region).split(',').join(', ');
  if (control === 'read-only') return `find Amazon Bedrock agents and AgentCore runtimes in this account (${where}) and read how often they are used and estimate what that costs at AWS’s list prices. It is given no permission to change anything`;
  return `find Amazon Bedrock agents and AgentCore runtimes in this account (${where}), read how often they are used, estimate what that costs at AWS’s list prices, and switch ${o.agentTag ? `those tagged ${o.agentTag}` : 'them'} off and on when a person pauses, resumes or retires the entry. It cannot run one`;
}

export interface Preflight {
  account: string;
  caller: string;
  bootstrapped: boolean;
  stacks: Record<string, StackInfo | undefined>;
  outputs: Record<string, string>;
  installed: boolean;
}

export async function preflight(deps: Deps, aws: AwsClients, name: string): Promise<Preflight> {
  const nodeProblem = checkNodeVersion(deps.nodeVersion);
  if (nodeProblem) throw new CliError(nodeProblem);
  const id = await callerIdentity(aws);
  assertNotRoot(id);
  const toolkit = await describeStack(aws, 'CDKToolkit');
  const stacks = await installationStacks(aws, name);
  return { account: id.account, caller: id.arn, bootstrapped: Boolean(toolkit && !/DELETE|FAILED/.test(toolkit.status)), stacks, outputs: mergedOutputs(stacks), installed: Object.values(stacks).some(Boolean) };
}

export const RESOURCE_PLAN = [
  'Sign-in: an Amazon Cognito user pool with its sign-in pages, and one small AWS Lambda function that writes the words of the emails Cognito sends (it has no permission to anything). Nobody can sign themselves up; accounts are made by invitation',
  'Data: four Amazon DynamoDB tables (on-demand, with point-in-time recovery) and a private, versioned Amazon S3 bucket for documents',
  'The application: an Amazon API Gateway HTTP API and five AWS Lambda functions (the API, your AWS administrator’s actions, daily housekeeping, and two for AI agents in this account: one that talks to AWS about them and a daily check), with a log group each and three error alarms. With --agent-control off: three functions and two alarms',
  'The console: a private S3 bucket served through an Amazon CloudFront distribution',
  'IAM: one role per function, limited to this installation’s tables, bucket and user pool. One function, which holds none of your data, may list Amazon Bedrock agents and AgentCore runtimes, read their usage and switch them off and on (see "AI agents" above). No IAM users or access keys. Nothing can invoke a model, an agent or a runtime',
];

export const COST_NOTES = [
  'AWS bills your account for what the installation uses: Lambda, API Gateway, DynamoDB, S3, CloudFront, CloudWatch and Cognito. Almost all of it is priced by use; three CloudWatch alarms have a small fixed monthly price.',
  'Nothing in it runs when nobody uses it except two once-a-day functions: housekeeping, and a look at the AI agents in the account (a few AWS list calls and CloudWatch metric reads). We have no verified monthly figure: look at AWS Cost Explorer after a few days.',
  'The maintainers charge nothing and receive nothing: no licence fee, no usage data.',
];

/** The installation's choices as CDK context: what the app in infra/cdk needs before it will build its stacks. */
export function cdkContextArgs(input: { name: string; options: InstallOptions }): string[] {
  const args = ['-c', `installationName=${input.name}`];
  for (const key of INSTALL_OPTION_KEYS) if (input.options[key]) args.push('-c', `${key}=${input.options[key]}`);
  return args;
}

/** `pnpm --filter @acp/infra-cdk exec cdk deploy --all` with the installation's choices as context. */
export function cdkDeployArgs(input: { name: string; options: InstallOptions; profile?: string }): string[] {
  const args = ['--filter', '@acp/infra-cdk', 'exec', 'cdk', 'deploy', '--all', ...cdkContextArgs(input)];
  // The plan and its IAM changes were shown and confirmed above; cdk does not ask a second time.
  args.push('--require-approval', 'never');
  if (input.profile) args.push('--profile', input.profile);
  return args;
}

/**
 * `cdk bootstrap` for one account and region. cdk runs the app in infra/cdk even when the environment is named,
 * so it is given the same choices as the deploy (the app refuses to build without an administrator's address),
 * and it runs after the build, because the app reads the built functions and console.
 */
export function cdkBootstrapArgs(input: { account: string; region: string; name: string; options: InstallOptions; profile?: string }): string[] {
  const args = ['--filter', '@acp/infra-cdk', 'exec', 'cdk', 'bootstrap', `aws://${input.account}/${input.region}`, ...cdkContextArgs(input)];
  if (input.profile) args.push('--profile', input.profile);
  return args;
}

const regionEnv = (region: string) => ({ AWS_REGION: region, AWS_DEFAULT_REGION: region });

async function run(deps: Deps, args: string[], region: string, failure: string): Promise<void> {
  const r = await deps.io.exec('pnpm', args, { cwd: deps.repoRoot, env: regionEnv(region) });
  if (r.code !== 0) throw new CliError(failure);
}

interface AdminResult {
  email: string;
  account: 'created' | 'resent' | 'exists';
  outcome: 'awaiting-setup' | 'invited' | 'made-administrator' | 'already-administrator';
}

/** What to tell the installer about the administrator's account, in plain words. */
export function describeAdmin(r: AdminResult, consoleUrl: string | undefined): string[] {
  const at = consoleUrl ?? 'the console address';
  const emailed = r.account === 'created' ? `Amazon Cognito has emailed ${r.email} a temporary password (good for ${LIMITS.temporaryPasswordDays} days).` : r.account === 'resent' ? `Amazon Cognito has emailed ${r.email} a new temporary password (good for ${LIMITS.temporaryPasswordDays} days).` : `${r.email} already has an account; no email was sent.`;
  const next: Record<AdminResult['outcome'], string> = {
    'awaiting-setup': `They sign in at ${at}, choose their own password and name the organisation. They then invite everyone else from the People page.`,
    invited: `An administrator invitation is waiting for them: they sign in at ${at} and accept it.`,
    'made-administrator': `They are now an administrator of the organisation. This is recorded in its audit trail as done from the AWS account.`,
    'already-administrator': 'They are already an administrator of the organisation; nothing was changed.',
  };
  return [emailed, next[r.outcome]];
}

async function inviteAdministrator(deps: Deps, aws: AwsClients, name: string, email: string, consoleUrl: string | undefined): Promise<void> {
  const r = await invokeOps<AdminResult>(aws, name, { action: 'invite-administrator', email });
  for (const line of describeAdmin(r, consoleUrl)) deps.io.log(`  ${line}`);
}

const repoVersion = (deps: Deps) => (JSON.parse(readFileSync(join(deps.repoRoot, 'package.json'), 'utf8')) as { version: string }).version;

/** `ac install` and `ac upgrade`. An upgrade is an install onto an existing installation, with its choices kept. */
export async function install(deps: Deps, p: ParsedCommand, mode: 'install' | 'upgrade'): Promise<{ consoleUrl?: string }> {
  const { io } = deps;
  const name = p.common.name;
  const region = resolveRegion(deps, p);
  const aws = deps.aws(region, p.common.profile);
  io.log(`Agent Control Plane — ${mode} "${name}"`);
  const pf = await preflight(deps, aws, name);
  if (mode === 'upgrade' && !pf.installed) throw new CliError(`No installation called "${name}" was found in ${region}. Use "pnpm ac install", or check --name and --region.`);

  const stored = storedOptions(pf.outputs);
  const options = resolveOptions(p, stored);
  if (!options.adminEmail) {
    const typed = (await io.ask('Email address of the first administrator (they will set the organisation up): ')).trim().toLowerCase();
    if (!typed) throw new UsageError('--admin-email is required: the first administrator gets an account at this address and sets the organisation up');
    if (typed.length > 254 || !EMAIL_REGEX.test(typed)) throw new UsageError('that is not a valid email address');
    options.adminEmail = typed;
  }
  const version = repoVersion(deps);
  const current = pf.outputs[OUTPUTS.version];

  io.log(`  AWS account:   ${pf.account}`);
  io.log(`  Signed in as:  ${pf.caller}`);
  io.log(`  Region:        ${region} (your data stays in this region; CloudFront serves the console from its edge network)`);
  io.log(`  Version:       ${pf.installed ? `${current ?? 'unknown'} → ${version}` : version}`);
  io.log(`  Administrator: ${options.adminEmail}${stored.adminEmail && stored.adminEmail !== options.adminEmail ? ` (was ${stored.adminEmail})` : ''}`);
  io.log(`  Console at:    ${options.domainName ? `https://${options.domainName} (you point this name at the CloudFront distribution yourself)` : 'a cloudfront.net address, shown at the end'}`);
  io.log(`  Email sender:  ${options.sesFromEmail ? `${options.sesFromEmail} through Amazon SES` : 'the Cognito built-in sender (about 50 emails a day)'}`);
  io.log(`  Second factor: ${options.mfa === 'required' ? 'required for everyone (authenticator app)' : 'optional (each person may turn on an authenticator app)'}`);
  io.log(`  AI agents:     ${describeAgentControl(options, region)}${pf.installed && !stored.agentControl && (options.agentControl ?? 'full') !== 'off' ? '\n                 (new in this version: --agent-control read-only or off turns it down)' : ''}`);
  io.log(pf.installed ? '\nThis installation exists: it will be updated in place. Your data is not touched.' : '\nNothing is installed under this name yet.');
  if (pf.installed) io.log('There is no data migration between versions, and this is a pre-release: a newer version may not read everything an older one stored. Export first (Settings, Export everything).');
  io.log('\nWhat it creates in your account:');
  RESOURCE_PLAN.forEach((r) => io.log(`  - ${r}`));
  io.log('\nWhat it costs:');
  COST_NOTES.forEach((c) => io.log(`  - ${c}`));
  io.log(`\nCDK bootstrap (the CDKToolkit stack CDK deploys through): ${pf.bootstrapped ? 'present; left as it is' : 'missing in this account and region'}`);

  if (p.values['dry-run'] === true) {
    io.log('\n--dry-run: nothing was changed.');
    return {};
  }
  if (!(await confirm(io, `\nGo ahead in account ${pf.account}, region ${region}?`, p.common.yes))) throw new CliError(`${mode} cancelled; nothing was changed`, 2);

  let bootstrap = false;
  if (!pf.bootstrapped) {
    bootstrap = p.values.bootstrap === true || (!p.common.yes && (await confirm(io, 'Prepare this account and region for CDK now (creates the CDKToolkit stack: a bucket and a few roles)?', false)));
    if (!bootstrap) throw new CliError(`This account and region are not prepared for CDK. Run again with --bootstrap to allow "cdk bootstrap aws://${pf.account}/${region}".`);
  }
  if (p.values['skip-build'] !== true) {
    io.log('\nBuilding…');
    for (const args of [['run', 'build:lambdas'], ['--filter', '@acp/console', 'build']]) await run(deps, args, region, `build failed: pnpm ${args.join(' ')}`);
  }
  if (bootstrap) {
    io.log('\nPreparing the account for CDK…');
    await run(deps, cdkBootstrapArgs({ account: pf.account, region, name, options, profile: p.common.profile }), region, 'cdk bootstrap failed; nothing else was changed in your AWS account');
  }
  io.log('\nDeploying (this takes several minutes; CloudFront is the slow part)…');
  await run(deps, cdkDeployArgs({ name, options, profile: p.common.profile }), region, 'cdk deploy failed. CloudFormation rolls a failed stack back and no data is deleted. Fix what it reported and run the same command again.');

  const outputs = mergedOutputs(await installationStacks(aws, name));
  const consoleUrl = outputs[OUTPUTS.consoleUrl];
  io.log(`\n${mode === 'install' ? 'Installed' : 'Upgraded'}. Version ${outputs[OUTPUTS.version] ?? version}.`);
  if (mode === 'install' || stored.adminEmail !== options.adminEmail) {
    io.log('\nFirst administrator:');
    try {
      await inviteAdministrator(deps, aws, name, options.adminEmail, consoleUrl);
    } catch (e) {
      io.warn(`The installation is deployed, but the administrator's account could not be made: ${(e as Error).message}`);
      io.warn(`Try again with: pnpm ac admin --email ${options.adminEmail} --name ${name} --region ${region}`);
    }
  }
  io.log(`\nConsole: ${consoleUrl ?? '(not found in the stack outputs; run "pnpm ac status")'}`);
  if (options.domainName) io.log(`Point ${options.domainName} at ${outputs[OUTPUTS.distributionDomain] ?? 'the CloudFront distribution'} in your DNS (a CNAME or alias record). This tool never changes DNS.`);
  io.log('Give this address to the people you invite. It can take a few minutes before CloudFront serves it.');
  return { consoleUrl };
}

/** `ac admin --email <address>`: an administrator account from the AWS account (lapsed password, or nobody left). */
export async function admin(deps: Deps, p: ParsedCommand): Promise<void> {
  const email = typeof p.values.email === 'string' ? p.values.email.trim().toLowerCase() : '';
  if (!email || !EMAIL_REGEX.test(email)) throw new UsageError('--email <address> is required: the person to give an administrator account to');
  const name = p.common.name;
  const aws = deps.aws(resolveRegion(deps, p), p.common.profile);
  const outputs = mergedOutputs(await installationStacks(aws, name));
  deps.io.log(`Administrator for "${name}":`);
  await inviteAdministrator(deps, aws, name, email, outputs[OUTPUTS.consoleUrl]);
}

/** `ac status`: what is deployed, where the console is, and whether the organisation has been set up. */
export async function status(deps: Deps, p: ParsedCommand): Promise<boolean> {
  const { io } = deps;
  const name = p.common.name;
  const region = resolveRegion(deps, p);
  const aws = deps.aws(region, p.common.profile);
  const stacks = await installationStacks(aws, name);
  io.log(`Installation "${name}" in ${region}`);
  for (const kind of STACKS) io.log(`  ${stackName(name, kind)}: ${stacks[kind]?.status ?? 'not deployed'}`);
  const outputs = mergedOutputs(stacks);
  if (!Object.values(stacks).some(Boolean)) {
    io.log('Nothing is installed under this name here.');
    return false;
  }
  io.log(`  Console: ${outputs[OUTPUTS.consoleUrl] ?? 'unknown'}`);
  const distribution = outputs[OUTPUTS.distributionDomain];
  if (distribution && !(outputs[OUTPUTS.consoleUrl] ?? '').includes(distribution)) io.log(`  Your DNS record for it points at: ${distribution}`);
  io.log(`  Version: ${outputs[OUTPUTS.version] ?? 'unknown'} (this checkout is ${repoVersion(deps)})`);
  if (!stacks.application) return false;
  const s = await invokeOps<{ adminEmail: string | null; organisation: { name: string; status: string; createdAt: string } | null; awaitingErasure: number }>(aws, name, { action: 'status' });
  io.log(`  Administrator named at install: ${s.adminEmail ?? 'unknown'}`);
  io.log(`  Organisation: ${s.organisation ? `${s.organisation.name} (${s.organisation.status}, set up ${s.organisation.createdAt.slice(0, 10)})` : 'not set up yet'}`);
  if (s.awaitingErasure) io.log(`  A deleted organisation is waiting to be erased by the daily housekeeping run.`);
  return true;
}

// ---------------- uninstall ----------------

/** What an uninstall leaves in the account, with the name to look for. Read before the stacks are deleted. */
export function keptResources(name: string, account: string, region: string, outputs: Record<string, string>): { tables: string[]; bucket: string; userPoolId?: string; lines: string[] } {
  const tables = TABLE_NAMES.map((t) => physicalTableName(name, t));
  const bucket = outputs[OUTPUTS.configBucket] ?? `acp-${name}-config-${account}-${region}`;
  const userPoolId = outputs[OUTPUTS.userPoolId];
  return {
    tables,
    bucket,
    userPoolId,
    lines: [
      `DynamoDB tables ${tables.join(', ')}: the list of use cases, its settings, costs and audit trail (storage and backups are billed)`,
      `S3 bucket ${bucket}: every version of every document (storage is billed)`,
      `Cognito user pool acp-${name}${userPoolId ? ` (${userPoolId})` : ''}: the sign-in accounts`,
    ],
  };
}

async function deleteStack(deps: Deps, aws: AwsClients, stack: string): Promise<void> {
  if (!(await describeStack(aws, stack))) return;
  deps.io.log(`  deleting ${stack}…`);
  await aws.cfn.send(new DeleteStackCommand({ StackName: stack }));
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  // CloudFront can take a long time to remove a distribution.
  for (let i = 0; i < 360; i++) {
    const s = await describeStack(aws, stack);
    if (!s || s.status === 'DELETE_COMPLETE') return;
    if (s.status === 'DELETE_FAILED') throw new CliError(`CloudFormation could not delete ${stack}. Open it in the CloudFormation console to see why, fix that, and run the same command again. Your data has not been touched.`);
    await sleep(10_000);
  }
  throw new CliError(`${stack} is still being deleted. Check it in the CloudFormation console and run the same command again when it has gone.`);
}

async function emptyAndDeleteBucket(aws: AwsClients, bucket: string): Promise<void> {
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

const gone = (e: unknown) => /ResourceNotFound|NoSuchBucket|UserPoolNotFound|does not exist|not found/i.test(`${(e as Error).name} ${(e as Error).message}`);

/**
 * DynamoDB answers a delete at once and removes the table a little later. Waits until none of them is listed any
 * more, so that "erased" is true when it is said. Returns the tables AWS was still deleting when it gave up.
 */
async function waitForTablesGone(deps: Deps, aws: AwsClients, tables: readonly string[]): Promise<string[]> {
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  let left = [...tables];
  for (let i = 0; i < 120 && left.length; i++) {
    if (i > 0) await sleep(5_000);
    const still: string[] = [];
    for (const table of left) {
      try {
        await aws.dynamodb.send(new DescribeTableCommand({ TableName: table }));
        still.push(table);
      } catch (e) {
        if (!gone(e)) throw e;
      }
    }
    left = still;
  }
  return left;
}

/**
 * `ac uninstall [--delete-data]`. Typed confirmations, which --yes does not replace: without a terminal, pass
 * --yes together with --confirm-name <name>. Data is erased only with --delete-data and a second confirmation.
 */
export async function uninstall(deps: Deps, p: ParsedCommand): Promise<{ deletedData: boolean }> {
  const { io } = deps;
  const name = p.common.name;
  const region = resolveRegion(deps, p);
  const aws = deps.aws(region, p.common.profile);
  const id = await callerIdentity(aws);
  assertNotRoot(id);
  const stacks = await installationStacks(aws, name);
  const kept = keptResources(name, id.account, region, mergedOutputs(stacks));
  const deleteData = p.values['delete-data'] === true;
  const unattended = p.common.yes;
  if (unattended && p.values['confirm-name'] !== name) throw new CliError('without a terminal, uninstall needs --yes together with --confirm-name matching the installation name', 2);

  io.log(`Uninstalling "${name}" from account ${id.account}, region ${region}.`);
  io.log('This removes the console, the API and the functions. People can no longer sign in or use Agent Control Plane.');
  io.log('The logs of the functions go with them.');
  io.log(deleteData ? '\n--delete-data: the following will then be ERASED FOR GOOD:' : `\nThe following is KEPT, in the stack ${stackName(name, 'foundation')}, so that installing again under the same name brings everything back:`);
  kept.lines.forEach((l) => io.log(`  - ${l}`));
  if (!unattended && !(await confirmTyped(io, '\nThis removes the installation.', name))) throw new CliError('uninstall cancelled; nothing was changed', 2);
  if (deleteData) {
    io.warn('Erasing the data cannot be undone, and point-in-time recovery goes with the tables. Export first if you may want it (Settings, Export everything).');
    if (!unattended && !(await confirmTyped(io, 'Second confirmation, to erase the data.', `DELETE ${name}`))) throw new CliError('not confirmed; nothing was changed', 2);
  }

  // The application uses what the console and foundation stacks export, so it goes first. The foundation stack
  // holds the data and nothing that runs: it stays, so that installing again finds everything, unless the data is
  // to be erased. (Its resources have fixed names; without their stack a new installation could not be created.)
  const kinds = deleteData ? (['application', 'console', 'foundation'] as const) : (['application', 'console'] as const);
  for (const kind of kinds) await deleteStack(deps, aws, stackName(name, kind));
  io.log('The installation has been removed.');

  if (!deleteData) {
    io.log('\nStill in your account (and still billed for storage):');
    kept.lines.forEach((l) => io.log(`  - ${l}`));
    io.log(`To bring it back: pnpm ac install --name ${name} --region ${region} --admin-email <address>`);
    io.log(`To erase it for good: pnpm ac uninstall --name ${name} --region ${region} --delete-data`);
    return { deletedData: false };
  }

  for (const table of kept.tables) {
    try {
      await aws.dynamodb.send(new DeleteTableCommand({ TableName: table }));
      io.log(`  deleted table ${table}`);
    } catch (e) {
      if (!gone(e)) throw e;
    }
  }
  try {
    await emptyAndDeleteBucket(aws, kept.bucket);
    io.log(`  deleted bucket ${kept.bucket}`);
  } catch (e) {
    if (!gone(e)) throw e;
  }
  if (kept.userPoolId) {
    try {
      // The pool is protected against deletion; that is lifted here, keeping registration closed, and the pool removed at once.
      await aws.cognito.send(new UpdateUserPoolCommand({ UserPoolId: kept.userPoolId, DeletionProtection: 'INACTIVE', AdminCreateUserConfig: { AllowAdminCreateUserOnly: true } }));
      await aws.cognito.send(new DeleteUserPoolCommand({ UserPoolId: kept.userPoolId }));
      io.log(`  deleted user pool ${kept.userPoolId}`);
    } catch (e) {
      if (!gone(e)) throw e;
    }
  } else {
    io.warn(`The user pool could not be identified (the foundation stack was already gone). If a pool called acp-${name} is still listed in the Cognito console, turn off its deletion protection and delete it there.`);
  }
  io.log('  waiting for AWS to finish removing the tables…');
  const left = await waitForTablesGone(deps, aws, kept.tables);
  if (left.length) {
    io.warn(`AWS is still removing ${left.length === 1 ? 'a table' : 'tables'}: ${left.join(', ')}. Nothing more needs doing; check that ${left.length === 1 ? 'it has' : 'they have'} gone in the DynamoDB console.`);
    return { deletedData: true };
  }
  io.log('The data has been erased. Nothing of this installation is left in the account except the CDKToolkit stack, which other CDK projects may use.');
  return { deletedData: true };
}
