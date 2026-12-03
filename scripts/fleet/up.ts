// SPDX-License-Identifier: Apache-2.0
// `pnpm fleet up`: preflight → install → Bedrock logging → configuration → users → deployer roles → model preflight
// → artifact → per-agent release → FleetStack → deployment evidence and activation. Each step is recorded in the
// state file and skipped on re-run.
import { GetAccountSettingsCommand } from '@aws-sdk/client-lambda';
import { GetModelInvocationLoggingConfigurationCommand } from '@aws-sdk/client-bedrock';
import { bedrockLogBucketName } from '@acp/contracts';
import { checkNodeVersion } from '../install';
import { assertNotRoot, callerIdentity } from '../lib/aws';
import { CliError, confirm } from '../lib/io';
import type { FleetArgs } from './args';
import { canAssume, ensureDeployerRole, trustedPrincipalArn } from './iam';
import { ac, opsConfig, output, persist, refreshOutputs, type FleetDeps } from './deps';
import { FLEET_MAX_INPUT_TOKENS, FLEET_MAX_OUTPUT_TOKENS } from './documents';
import { jurisdictionsFor, presetFor, resolveModel } from './models';
import { fetchTokenPrices, PRICE_LIST_INDEX_URL } from './pricing';
import { applyConfiguration, businessUnits, preflightModel, releaseAgent } from './release';
import { deployers, ensureUsers, humans } from './session';
import { loadState, newState, step, type FleetState } from './state';
import { readArtifact, buildArtifact, deployFleetStack, activateAll } from './up-deploy';
import { retryUntil, type FleetClients } from './aws';
import { MAX_MINUTES } from './schedule';

export const agentIds = (n: number) => Array.from({ length: n }, (_, i) => `fleet-${String(i + 1).padStart(2, '0')}`);

async function preflight(deps: FleetDeps, aws: FleetClients, a: FleetArgs, s: FleetState): Promise<void> {
  const { io } = deps;
  const node = checkNodeVersion(deps.nodeVersion);
  if (node) throw new CliError(node);
  const id = await callerIdentity(aws);
  assertNotRoot(id);
  if (s.account && s.account !== id.account) throw new CliError(`fleet "${s.name}" was set up in account ${s.account}; current credentials are for ${id.account}`);
  s.account = id.account;
  s.partition = /^arn:(aws[a-z-]*):/.exec(id.arn)?.[1] ?? 'aws';
  s.callerArn = id.arn;
  const settings = await aws.lambda.send(new GetAccountSettingsCommand({}));
  const limit = Number(settings.AccountLimit?.ConcurrentExecutions ?? 0);
  if (!s.model) {
    const m = await resolveModel(aws.bedrock, { model: a.model, region: s.region, account: id.account, partition: s.partition, allowCrossRegion: a.allowCrossRegion });
    let prices: { inputMicroUsdPerMillionTokens: number; outputMicroUsdPerMillionTokens: number; sourceUrl: string | null } | null = null;
    if (a.inputPriceMicroUsd !== undefined && a.outputPriceMicroUsd !== undefined) prices = { inputMicroUsdPerMillionTokens: a.inputPriceMicroUsd, outputMicroUsdPerMillionTokens: a.outputPriceMicroUsd, sourceUrl: null };
    else if (m.priceListModel) prices = await fetchTokenPrices(s.region, m.priceListModel, deps.fetchJson);
    if (!prices) throw new CliError(`no on-demand price for ${m.modelId} in ${s.region} in the AWS Price List (${PRICE_LIST_INDEX_URL}). Pass --input-price-per-mtok and --output-price-per-mtok (USD per million tokens) from the Amazon Bedrock pricing page.`);
    s.model = { ...m, pricing: { ...prices, effectiveDate: deps.now().toISOString().slice(0, 10) } };
  }
  const m = s.model;
  if (presetFor(a.model).modelId !== m.modelId) io.warn(`this fleet already uses ${m.modelId}; --model ${a.model} is ignored (run "pnpm fleet down" to change the model)`);
  const worstCall = (FLEET_MAX_INPUT_TOKENS * m.pricing.inputMicroUsdPerMillionTokens + FLEET_MAX_OUTPUT_TOKENS * m.pricing.outputMicroUsdPerMillionTokens) / 1e6;
  const maxCalls = a.agents * 3 * (MAX_MINUTES + 2);
  io.log(`Fleet "${s.name}" — preflight`);
  io.log(`  AWS account ${id.account}, caller ${id.arn}, Region ${s.region}`);
  io.log(`  Lambda concurrency limit: ${limit || 'unknown'}`);
  if (limit && limit < 50) io.warn(`the account's Lambda concurrency limit is ${limit}. New accounts often start at 10, which leaves almost nothing once 10 are kept unreserved. Request "Concurrent executions" ≥ 100 in Service Quotas (AWS Lambda) before "pnpm fleet start"; approval can take hours.`);
  io.log(`  Model: ${m.modelId} (${m.displayName}) ${m.crossRegionInference ? `via cross-Region profile ${m.inferenceProfileId} → ${m.crossRegionDestinations.join(', ')}` : `on demand in ${m.inferenceRegion}`}`);
  io.log(`  Price: ${m.pricing.inputMicroUsdPerMillionTokens} / ${m.pricing.outputMicroUsdPerMillionTokens} micro-USD per million input/output tokens (${m.pricing.sourceUrl ?? 'from flags'})`);
  m.notes.forEach((n) => io.log(`  NOTE: ${n}`));
  io.log('\nPlan:');
  io.log(`  1. pnpm ac install --name ${s.name} --automation-client --bootstrap --tag acp:fleet=${s.name} (ACP stacks; CDK bootstrap if missing)`);
  io.log(`  2. Bedrock model invocation logging for ${s.region} → the installation's bucket (metadata only; account-wide setting)`);
  io.log('  3. Live inference, confirmed fleet budgets (organisation 50 USD/month, 5 USD per agent), fleet-model, fleet-basic evaluation');
  io.log('  4. Three Cognito test users (owner, CTO reviewer, administrator) with TOTP MFA; your admin joins acp-cto and acp-cfo');
  io.log(`  5. ${a.agents * 2} deployer roles under /acp-fleet/${s.name}/ (deploy API only, assumable only by ${id.arn.replace(/\/[^/]+$/, '/…')})`);
  io.log(`  6. ${a.agents} agents released through the governed flow, ${a.agents} Lambda functions (fleet stack), activation`);
  io.log('\nCost note: ACP serverless resources (Lambda, API Gateway, DynamoDB on demand, S3, CloudFront, CloudWatch) cost little while idle;');
  io.log(`  a ${MAX_MINUTES}-minute run makes at most ~${maxCalls} model calls, worst case ~$${((maxCalls * worstCall) / 1e6).toFixed(4)} in tokens. Run "pnpm fleet down" when finished.`);
  if (!(await confirm(io, '\nProceed?', a.yes))) throw new CliError('cancelled; nothing was changed', 2);
}

async function bedrockLogging(deps: FleetDeps, aws: FleetClients, a: FleetArgs, s: FleetState): Promise<void> {
  const bucket = bedrockLogBucketName(s.name, s.account!, s.region);
  const cfg = (await aws.bedrock.send(new GetModelInvocationLoggingConfigurationCommand({}))).loggingConfig;
  const current = cfg?.s3Config?.bucketName as string | undefined;
  if (cfg && current !== bucket) {
    if (!a.replaceLogging) throw new CliError(`Bedrock invocation logging in ${s.region} already delivers to ${current ? `s3://${current}` : 'another destination'}. It is an account-wide setting; re-run with --replace-logging to point it at this installation (and restore it yourself after "down").`);
    s.loggingReplaced = true;
    deps.io.warn(`replacing the existing Bedrock invocation logging destination ${current ?? '(CloudWatch)'} in ${s.region}`);
  }
  await ac(deps, ['bedrock-logging', '--name', s.name, '--region', s.region, '--enable', '--yes'], s.profile, 'Bedrock invocation logging');
}

async function deployerRoles(deps: FleetDeps, aws: FleetClients, s: FleetState, save: (s: FleetState) => void): Promise<void> {
  const principalArn = (s.trustedPrincipalArn ??= await trustedPrincipalArn(aws.iam, s.callerArn!));
  const apiId = output(s, 'agentApiId');
  for (const agent of s.agents) {
    const base = { installation: s.name, agentId: agent.agentId, account: s.account!, partition: s.partition!, region: s.region, apiId, principalArn };
    agent.sbxDeployerArn = await ensureDeployerRole(aws.iam, { ...base, stage: 'sandbox' });
    agent.prodDeployerArn = await ensureDeployerRole(aws.iam, { ...base, stage: 'production' });
    save(s);
  }
  deps.io.log(`  ${s.agents.length * 2} deployer roles; waiting for IAM propagation…`);
  for (const agent of s.agents) {
    for (const arn of [agent.sbxDeployerArn!, agent.prodDeployerArn!]) await retryUntil(async () => ((await canAssume(aws.sts, arn)) ? true : undefined), { timeoutMs: 180_000, intervalMs: 5000, label: `assume ${arn}`, wait: deps.sleep });
  }
}

export async function up(deps: FleetDeps, a: FleetArgs): Promise<void> {
  const existing = loadState(a.name, deps.stateDir);
  const region = a.region ?? existing?.region;
  if (!region) throw new CliError('--region is required (choose it explicitly; check model availability there)');
  const s = existing ?? newState(a.name, region, a.profile);
  if (a.region && existing && existing.region !== a.region) throw new CliError(`fleet "${a.name}" is in ${existing.region}`);
  s.profile = a.profile ?? s.profile;
  s.adminEmail = a.adminEmail ?? s.adminEmail;
  if (!s.adminEmail) throw new CliError('--admin-email is required: the installation invites this administrator');
  if (s.steps.deployers && s.agentsCount !== a.agents) throw new CliError(`fleet "${a.name}" was set up with ${s.agentsCount} agents; run "pnpm fleet down" to change the number`);
  s.agentsCount = a.agents;
  if (s.agents.length !== a.agents) s.agents = agentIds(a.agents).map((agentId, i) => s.agents.find((x) => x.agentId === agentId) ?? { agentId, businessUnitId: i % 2 ? 'operations' : 'finance' });
  const save = persist(deps);
  const log = (m: string) => deps.io.log(m);
  const aws = deps.aws(region, s.profile);

  await preflight(deps, aws, a, s);
  save(s);
  await step(s, 'install', log, () => ac(deps, ['install', '--name', s.name, '--region', s.region, '--admin-email', s.adminEmail!, '--automation-client', '--bootstrap', '--tag', `acp:fleet=${s.name}`, '--yes'], s.profile, 'ACP install'), save);
  await refreshOutputs(aws, s);
  output(s, 'automationClientId');
  save(s);
  await step(s, 'bedrock-logging', log, () => bedrockLogging(deps, aws, a, s), save);
  await step(s, 'config', log, async () => {
    const ops = opsConfig(aws, s.name);
    const units = businessUnits(await ops.exportConfig());
    s.agents.forEach((x, i) => (x.businessUnitId = units[i % units.length]!));
    await applyConfiguration(ops, { ...s.model!, hostingJurisdictions: jurisdictionsFor([s.model!.inferenceRegion, ...s.model!.crossRegionDestinations]) });
  }, save);
  await step(s, 'users', log, () => ensureUsers(deps, aws, s, save), save);
  await step(s, 'deployers', log, () => deployerRoles(deps, aws, s, save), save);
  const h = humans(aws, s, save);
  await step(s, 'model-preflight', log, async () => void (await preflightModel(h.reviewer)), save);
  await step(s, 'artifact', log, async () => {
    await buildArtifact(deps);
    s.artifact = readArtifact(deps.repoRoot);
  }, save);
  await step(s, 'release', log, async () => {
    const sourceCommit = await gitCommit(deps, s.artifact!.artifactDigest);
    for (const agent of s.agents) {
      if (agent.released) continue;
      const r = await releaseAgent(h, deployers(deps, s, agent), { agentId: agent.agentId, businessUnitId: agent.businessUnitId, ownerUserId: s.users.owner!.userId, artifactDigest: s.artifact!.artifactDigest, sourceCommit, sbxDeployerArn: agent.sbxDeployerArn!, prodDeployerArn: agent.prodDeployerArn! });
      Object.assign(agent, r, { released: true });
      save(s);
      log(`    ${agent.agentId}: approved (${agent.businessUnitId}); workload role ${r.prodRoleArn}`);
    }
  }, save);
  await step(s, 'fleet-stack', log, () => deployFleetStack(deps, aws, s, save), save);
  await step(s, 'activate', log, () => activateAll(deps, h, s, save), save);
  const consoleUrl = s.outputs?.ConsoleUrl;
  log(`\nFleet "${s.name}" is ready: ${s.agents.length} active agents using ${s.model!.modelId}.`);
  log(`Console: ${consoleUrl ?? '(see the installation outputs)'}`);
  log(`Sign in as ${s.adminEmail} with the temporary password from the Cognito invitation email sent by the installer (you set a new password and enrol TOTP MFA on first sign-in). You are in acp-administrators, acp-cto and acp-cfo.`);
  log('Test users (owner, reviewer, admin) are for the driver; their credentials stay in the fleet state file.');
  log(`Next: pnpm fleet start --name ${s.name}${s.profile ? ` --profile ${s.profile}` : ''}`);
}

async function gitCommit(deps: FleetDeps, fallback: string): Promise<string> {
  try {
    const r = await deps.io.exec('git', ['rev-parse', 'HEAD'], { cwd: deps.repoRoot });
    const sha = r.stdout.trim();
    if (r.code === 0 && /^[a-f0-9]{40}$/.test(sha)) return sha;
  } catch {
    // not a git checkout
  }
  return fallback.slice(0, 40);
}
