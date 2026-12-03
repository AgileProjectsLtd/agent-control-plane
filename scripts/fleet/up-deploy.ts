// SPDX-License-Identifier: Apache-2.0
// `up` steps that touch the example agent: build the artifact, deploy the FleetStack with the CDK CLI (contract
// section 2), then submit deployment evidence and activate each agent.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, isAbsolute, join } from 'node:path';
import { DeleteStackCommand, DescribeStacksCommand } from '@aws-sdk/client-cloudformation';
import { GetRoleCommand } from '@aws-sdk/client-iam';
import { CliError } from '../lib/io';
import { retryUntil, type FleetClients } from './aws';
import { output, type FleetDeps } from './deps';
import { FLEET_MAX_INPUT_TOKENS, FLEET_MAX_OUTPUT_TOKENS, FLEET_MODEL_REF } from './documents';
import { activateAgent, type Humans } from './release';
import { deployers } from './session';
import type { FleetState } from './state';

export const EXAMPLE_DIR = (repoRoot: string) => join(repoRoot, 'examples', 'standalone-lambda-agent');
export const fleetStackName = (name: string) => `${name}-fleet-agents`;
const configPath = (deps: FleetDeps, name: string) => join(deps.stateDir, `${name}-fleet-config.json`);
const outputsPath = (deps: FleetDeps, name: string) => join(deps.stateDir, `${name}-fleet-outputs.json`);

export async function buildArtifact(deps: FleetDeps): Promise<void> {
  const r = await deps.io.exec('pnpm', ['--filter', '@acp/example-standalone-lambda-agent', 'build'], { cwd: deps.repoRoot });
  if (r.code !== 0) throw new CliError('example agent build failed');
}

export function readArtifact(repoRoot: string): { file: string; artifactDigest: string; codeSha256: string } {
  const dist = join(EXAMPLE_DIR(repoRoot), 'dist');
  const a = JSON.parse(readFileSync(join(dist, 'artifact.json'), 'utf8')) as { file: string; artifactDigest: string; codeSha256: string };
  if (!/^[a-f0-9]{64}$/.test(a.artifactDigest) || !/^[A-Za-z0-9+/]{43}=$/.test(a.codeSha256)) throw new CliError('dist/artifact.json has an unexpected format');
  const file = isAbsolute(a.file) ? a.file : join(dist, basename(a.file));
  if (!existsSync(file)) throw new CliError(`artifact ${file} not found`);
  return { ...a, file };
}

export function fleetConfig(s: FleetState) {
  return {
    stackName: fleetStackName(s.name),
    installationName: s.name,
    account: s.account!,
    region: s.region,
    acpEndpoint: output(s, 'apiUrl'),
    model: FLEET_MODEL_REF,
    maxInputTokens: FLEET_MAX_INPUT_TOKENS,
    maxOutputTokens: FLEET_MAX_OUTPUT_TOKENS,
    artifactZipPath: s.artifact!.file,
    agents: s.agents.map((a) => {
      if (!a.prodRoleArn) throw new CliError(`${a.agentId} has no production workload role yet`);
      return { agentId: a.agentId, roleArn: a.prodRoleArn };
    }),
  };
}

export function cdkFleetArgs(s: FleetState, cfg: string, out: string): string[] {
  const args = ['cdk', 'deploy', '--app', 'npx tsx infra/fleet-app.ts', '-c', `fleetConfig=${cfg}`, '--require-approval', 'never', '--outputs-file', out];
  if (s.profile) args.push('--profile', s.profile);
  return args;
}

export interface FleetFunction {
  agentId: string;
  functionName: string;
  functionArn: string;
  version: string;
  aliasArn: string;
}

export function parseStackOutputs(raw: unknown, stackName: string): { functions: FleetFunction[]; schedulerRoleArn: string; scheduleGroupName: string } {
  const o = (raw as Record<string, Record<string, string>>)?.[stackName];
  if (!o?.FleetFunctions || !o.SchedulerRoleArn || !o.ScheduleGroupName) throw new CliError(`fleet stack outputs missing for ${stackName}`);
  return { functions: JSON.parse(o.FleetFunctions) as FleetFunction[], schedulerRoleArn: o.SchedulerRoleArn, scheduleGroupName: o.ScheduleGroupName };
}

export function writeFleetConfig(deps: FleetDeps, s: FleetState): string {
  const p = configPath(deps, s.name);
  writeFileSync(p, `${JSON.stringify(fleetConfig(s), null, 2)}\n`, { mode: 0o600 });
  return p;
}

export async function deployFleetStack(deps: FleetDeps, aws: FleetClients, s: FleetState, save: (s: FleetState) => void): Promise<void> {
  // Lambda rejects an execution role that is not yet assumable: wait until every workload role is visible, then a little longer.
  for (const a of s.agents) {
    const roleName = a.prodRoleArn!.split('/').pop()!;
    await retryUntil(async () => ((await aws.iam.send(new GetRoleCommand({ RoleName: roleName }))).Role ? true : undefined), { timeoutMs: 120_000, label: `workload role ${roleName}`, wait: deps.sleep });
  }
  await deps.sleep(15_000);
  const cfg = writeFleetConfig(deps, s);
  const out = outputsPath(deps, s.name);
  const r = await deps.io.exec('npx', cdkFleetArgs(s, cfg, out), { cwd: EXAMPLE_DIR(deps.repoRoot), env: { AWS_REGION: s.region, AWS_DEFAULT_REGION: s.region } });
  if (r.code !== 0) throw new CliError('fleet stack deployment failed (a just-created workload role can take a minute to be usable by Lambda); re-run "pnpm fleet up"');
  const parsed = parseStackOutputs(JSON.parse(readFileSync(out, 'utf8')), fleetStackName(s.name));
  for (const f of parsed.functions) {
    const a = s.agents.find((x) => x.agentId === f.agentId);
    if (a) Object.assign(a, { functionArn: f.functionArn, functionVersion: String(f.version), aliasArn: f.aliasArn });
  }
  s.stack = { stackName: fleetStackName(s.name), schedulerRoleArn: parsed.schedulerRoleArn, scheduleGroupName: parsed.scheduleGroupName };
  save(s);
}

export async function activateAll(deps: FleetDeps, h: Humans, s: FleetState, save: (s: FleetState) => void): Promise<void> {
  for (const a of s.agents) {
    if (a.activated) continue;
    if (!a.functionArn || !a.functionVersion) throw new CliError(`${a.agentId}: no deployed function recorded`);
    await activateAgent(h, deployers(deps, s, a).prod, a.agentId, { functionArn: a.functionArn, functionVersion: a.functionVersion, codeSha256: s.artifact!.codeSha256 });
    a.activated = true;
    save(s);
    deps.io.log(`    ${a.agentId}: deployment verified, active`);
  }
}

/** Deletes the fleet stack through CloudFormation, only when it is tagged acp:fleet=<name>. Waits until it is gone. */
export async function destroyFleetStack(deps: FleetDeps, aws: FleetClients, s: FleetState): Promise<'deleted' | 'absent'> {
  const name = fleetStackName(s.name);
  const describe = async () => {
    try {
      return (await aws.cfn.send(new DescribeStacksCommand({ StackName: name }))).Stacks?.[0] as { StackStatus: string; Tags?: Array<{ Key: string; Value: string }> } | undefined;
    } catch (e) {
      if (/does not exist/i.test((e as Error).message ?? '')) return undefined;
      throw e;
    }
  };
  const stack = await describe();
  if (!stack || stack.StackStatus === 'DELETE_COMPLETE') return 'absent';
  if (!stack.Tags?.some((t) => t.Key === 'acp:fleet' && t.Value === s.name)) throw new CliError(`stack ${name} is not tagged acp:fleet=${s.name}; refusing to delete it`);
  await aws.cfn.send(new DeleteStackCommand({ StackName: name }));
  await retryUntil(async () => {
    const st = await describe();
    if (st?.StackStatus === 'DELETE_FAILED') throw new CliError(`deleting ${name} failed; see the CloudFormation console`);
    return !st || st.StackStatus === 'DELETE_COMPLETE' ? true : undefined;
  }, { timeoutMs: 20 * 60_000, intervalMs: 10_000, label: `delete ${name}`, wait: deps.sleep });
  return 'deleted';
}
