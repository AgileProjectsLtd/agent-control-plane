// SPDX-License-Identifier: Apache-2.0
// `pnpm ac install`: preflight → plan → confirm → (bootstrap) → build → deploy → seed → admin → smoke.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { OUTPUTS, STACKS, stackName, tablePrefix } from '@acp/contracts';
import { requireOption, requireRegion, type ParsedCommand, tagsFrom } from './lib/args';
import { assertNotRoot, callerIdentity, describeStack, installationStacks, invokeOps, mergedOutputs, type AwsClients } from './lib/aws';
import { CliError, confirm } from './lib/io';
import { stateDir, type Deps } from './lib/context';

export const MIN_NODE = [22, 13];

export function checkNodeVersion(version: string): string | null {
  const [maj, min] = version.replace(/^v/, '').split('.').map(Number);
  if (maj! < MIN_NODE[0]! || (maj === MIN_NODE[0] && min! < MIN_NODE[1]!)) return `Node.js ${MIN_NODE.join('.')}+ required (found ${version})`;
  return null;
}

export const RESOURCE_PLAN = [
  'foundation: DynamoDB tables (on-demand, PITR, retained on uninstall), versioned private S3 configuration bucket, Cognito user pool (admin invitation only, MFA), workload permissions boundary policy',
  'application: API Gateway HTTP API (JWT human routes, IAM/SigV4 agent and deploy routes), Lambda functions per service with scoped roles, SQS queues with dead-letter queues, EventBridge schedules, IAM controller scoped to ACP-owned role paths',
  'console: private S3 bucket + CloudFront distribution (origin access control) serving the console',
];

export const COST_CATEGORIES = [
  'Model inference (Amazon Bedrock) — billed by AWS per token; usually the largest cost at meaningful usage; none until you enable a live model',
  'AWS Lambda requests and duration; API Gateway requests',
  'DynamoDB on-demand reads/writes, storage, PITR backups',
  'S3 storage and requests; CloudFront data transfer',
  'Cognito monthly active users (and MFA SMS if used)',
  'CloudWatch Logs ingestion/retention, metrics and alarms',
  'Optional: SES email, Secrets Manager secrets, customer-managed KMS keys',
  'No always-on databases, containers or NAT gateways are created by default',
];

export const MODEL_PREREQUISITES = [
  'Installation succeeds without any model; the synthetic demo model is available immediately.',
  'ACP never calls a model. Agents call Amazon Bedrock themselves under an ACP permit; a model becomes usable once it is available in your region, any provider-specific access steps are completed by you in the AWS console, pricing is verified in models.md, budgets are confirmed and preflight passes.',
  'This installer never accepts model EULAs, never subscribes to Marketplace offers and never enables cross-region inference.',
];

export const IAM_CHANGES = [
  'Creates named IAM roles for each ACP Lambda (least privilege, separate model/tool/control roles)',
  'Creates a workload permissions boundary managed policy under /acp/<name>/ that caps workload roles: synchronous Bedrock invocation only (each role is then limited to its approved models), no SES, IAM changes or ACP internal state',
  'Creates an IAM controller role limited to roles/policies under the /acp/<name>/workloads/ path with ACP ownership tags; it must attach the boundary and cannot modify itself',
  'Does not create IAM users, access keys, or organisation SCPs',
];

export interface InstallInput {
  name: string;
  region: string;
  profile?: string;
  adminEmail: string;
  yes: boolean;
  bootstrap: boolean;
  skipBuild: boolean;
  dryRun: boolean;
  context: Record<string, string>;
  /** Tags applied to every stack (e.g. acp:test-run=<id> for disposable validation installs). */
  tags?: Record<string, string>;
}

export function installInputFrom(p: ParsedCommand): InstallInput {
  const v = p.values;
  const context: Record<string, string> = {};
  const map: Array<[string, string]> = [
    ['stage-label', 'stageLabel'],
    ['log-retention-days', 'logRetentionDays'],
    ['domain', 'customDomain'],
    ['certificate-arn', 'certificateArn'],
    ['kms-key-arn', 'kmsKeyArn'],
    ['user-pool-id', 'existingUserPoolId'],
  ];
  for (const [flag, key] of map) if (typeof v[flag] === 'string') context[key] = v[flag] as string;
  if (v['automation-client'] === true) context.automationClient = 'true';
  if ((context.customDomain && !context.certificateArn) || (!context.customDomain && context.certificateArn)) throw new CliError('--domain and --certificate-arn must be supplied together');
  return {
    name: p.common.name,
    region: requireRegion(p),
    profile: p.common.profile,
    adminEmail: requireOption(p, 'admin-email', 'the first administrator receives a Cognito invitation'),
    yes: p.common.yes,
    bootstrap: v.bootstrap === true,
    skipBuild: v['skip-build'] === true,
    dryRun: v['dry-run'] === true,
    context,
    tags: tagsFrom(p),
  };
}

export async function preflight(deps: Deps, aws: AwsClients, input: { name: string; region: string }) {
  const nodeProblem = checkNodeVersion(deps.nodeVersion);
  if (nodeProblem) throw new CliError(nodeProblem);
  const id = await callerIdentity(aws);
  assertNotRoot(id);
  const bootstrap = await describeStack(aws, 'CDKToolkit');
  const stacks = await installationStacks(aws, input.name);
  return { identity: id, bootstrapped: Boolean(bootstrap && !/DELETE|FAILED/.test(bootstrap.status)), existing: stacks };
}

export function deploymentMarkdown(input: InstallInput, accountId: string, outputs: Record<string, string>, now: Date): string {
  const fm = [
    '---',
    'kind: DeploymentSettings',
    'schemaVersion: 1',
    `installationName: ${input.name}`,
    `region: ${input.region}`,
    `stageLabel: ${input.context.stageLabel ?? 'prod'}`,
    'inferenceMode: demo',
    'demoMode: false',
    'sesEnabled: false',
    `logRetentionDays: ${input.context.logRetentionDays ?? 30}`,
    'retention:',
    '  runSummaryDays: 90',
    '  temporaryPayloadDays: 7',
    '  approvalPayloadDaysAfterClosure: 30',
    '  auditDays: 365',
    'aggregationIntervalMinutes: 5',
    'staleRunMinutes: 30',
    '---',
  ].join('\n');
  const outs = Object.entries(outputs)
    .filter(([k]) => Object.values(OUTPUTS).includes(k as never))
    .map(([k, v]) => `| ${k} | ${v} |`)
    .join('\n');
  return `${fm}
# Deployment settings — ${input.name}

Recorded by \`pnpm ac install\` on ${now.toISOString()}. This file contains **no credentials**.

- AWS account: ${accountId}
- Region: ${input.region}
- Stacks: ${STACKS.map((k) => stackName(input.name, k)).join(', ')}
- Table prefix: ${tablePrefix(input.name)}
- Optional settings: ${Object.keys(input.context).length ? Object.entries(input.context).map(([k, v]) => `${k}=${v}`).join(', ') : 'none'}

| Output | Value |
|---|---|
${outs || '| (none recorded) | |'}
`;
}

export function cdkArgs(command: 'deploy' | 'diff' | 'destroy', input: { name: string; region: string; profile?: string; yes: boolean; context?: Record<string, string>; adminEmail?: string; tags?: Record<string, string> }): string[] {
  const args = ['--filter', '@acp/infra-cdk', 'exec', 'cdk', command, '--all'];
  const ctx: Record<string, string> = { installationName: input.name, region: input.region, ...(input.adminEmail ? { adminEmail: input.adminEmail } : {}), ...(input.context ?? {}) };
  for (const [k, v] of Object.entries(ctx)) args.push('-c', `${k}=${v}`);
  args.push('--region', input.region);
  if (command !== 'destroy') for (const [k, v] of Object.entries(input.tags ?? {})) args.push('--tags', `${k}=${v}`);
  if (input.profile) args.push('--profile', input.profile);
  if (command === 'deploy') args.push('--require-approval', input.yes ? 'never' : 'broadening', '--outputs-file', join('..', '..', '.acp', input.name, 'cdk-outputs.json'));
  if (command === 'destroy') args.push('--force');
  return args;
}

export async function install(deps: Deps, input: InstallInput): Promise<{ consoleUrl?: string; outputs: Record<string, string> }> {
  const { io } = deps;
  const aws = deps.aws(input.region, input.profile);
  io.log(`Agent Control Plane installation "${input.name}" — preflight`);
  const pf = await preflight(deps, aws, input);
  io.log(`  AWS account: ${pf.identity.account}`);
  io.log(`  Caller:      ${pf.identity.arn}`);
  io.log(`  Region:      ${input.region} (your explicit choice; not a residency recommendation)`);
  io.log(`  CDK bootstrap (CDKToolkit): ${pf.bootstrapped ? 'present (will not be modified)' : 'MISSING'}`);
  const existing = Object.entries(pf.existing).filter(([, s]) => s);
  io.log(existing.length ? `  Existing stacks: ${existing.map(([, s]) => `${s!.name} (${s!.status})`).join(', ')} — re-running is an idempotent update; customer configuration is preserved` : '  Existing stacks: none (fresh installation)');
  io.log('\nResources to create or update:');
  RESOURCE_PLAN.forEach((r) => io.log(`  - ${r}`));
  if (input.context.automationClient === 'true') io.log('  - automation client: an extra Cognito app client allowing only admin-initiated password sign-in for scripted test users (users still need TOTP MFA); use only for test installations');
  io.log('\nPotential AWS charges (paid directly to AWS; no Agent Control Plane subscription):');
  COST_CATEGORIES.forEach((c) => io.log(`  - ${c}`));
  io.log('\nModel prerequisites:');
  MODEL_PREREQUISITES.forEach((m) => io.log(`  - ${m}`));
  io.log('\nIAM changes:');
  IAM_CHANGES.forEach((m) => io.log(`  - ${m}`));
  io.log(`\nFirst administrator: ${input.adminEmail} (an existing invitation is reused, never reset)`);
  if (input.dryRun) {
    io.log('\n--dry-run: stopping before any change.');
    return { outputs: {} };
  }
  if (!(await confirm(io, '\nProceed with installation?', input.yes))) throw new CliError('installation cancelled', 2);

  if (!pf.bootstrapped) {
    if (!input.bootstrap) throw new CliError(`This account/region is not CDK-bootstrapped. Re-run with --bootstrap to allow "cdk bootstrap aws://${pf.identity.account}/${input.region}" (creates the CDKToolkit stack; existing bootstrap resources are never replaced).`);
    io.log('Bootstrapping CDK (explicitly permitted by --bootstrap)…');
    const args = ['--filter', '@acp/infra-cdk', 'exec', 'cdk', 'bootstrap', `aws://${pf.identity.account}/${input.region}`];
    if (input.profile) args.push('--profile', input.profile);
    const r = await io.exec('pnpm', args, { cwd: deps.repoRoot });
    if (r.code !== 0) throw new CliError('cdk bootstrap failed');
  }
  if (!input.skipBuild) {
    for (const args of [['run', 'build:lambdas'], ['--filter', '@acp/console', 'build']]) {
      const r = await io.exec('pnpm', args, { cwd: deps.repoRoot });
      if (r.code !== 0) throw new CliError(`build failed: pnpm ${args.join(' ')}`);
    }
  }
  mkdirSync(stateDir(input.name), { recursive: true });
  const deploy = await io.exec('pnpm', cdkArgs('deploy', input), { cwd: deps.repoRoot });
  if (deploy.code !== 0) throw new CliError('cdk deploy failed; no data was deleted. Fix the reported error and re-run (installation is idempotent).');
  const outputs = mergedOutputs(await installationStacks(aws, input.name));
  io.log('\nSeeding missing default configuration (existing documents are never overwritten)…');
  const seed = await invokeOps<{ seeded: string[]; skipped: string[] }>(aws, input.name, { action: 'seed' });
  io.log(`  seeded: ${seed.seeded?.join(', ') || 'none'}; preserved: ${seed.skipped?.length ?? 0}`);
  const admin = await invokeOps<{ created: boolean; userId: string }>(aws, input.name, { action: 'create-admin', email: input.adminEmail });
  io.log(admin.created ? `  invited administrator ${input.adminEmail}` : `  administrator ${input.adminEmail} already exists; invitation reused`);
  writeFileSync(join(stateDir(input.name), 'deployment.md'), deploymentMarkdown(input, pf.identity.account, outputs, deps.now()));
  io.log('\nSmoke test (ops doctor)…');
  const doctor = await invokeOps<{ ok: boolean; checks: Array<{ name: string; ok: boolean; detail: string }> }>(aws, input.name, { action: 'doctor' });
  for (const c of doctor.checks ?? []) io.log(`  ${c.ok ? 'ok  ' : 'WARN'} ${c.name}: ${c.detail}`);
  const consoleUrl = outputs[OUTPUTS.consoleUrl];
  io.log(`\nConsole: ${consoleUrl ?? '(output not found)'}\nSetup wizard: ${consoleUrl ? `${consoleUrl}/setup` : 'n/a'}`);
  io.log('Provisioning time varies; CloudFront may take several minutes to serve the console after deployment.');
  return { consoleUrl, outputs };
}

export async function runInstall(deps: Deps, p: ParsedCommand): Promise<void> {
  await install(deps, installInputFrom(p));
}

export type { AwsClients };
