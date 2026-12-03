// SPDX-License-Identifier: Apache-2.0
// Deployer roles for the fleet (one per agent and stage: ACP rejects binding one role to two agent stages) and
// teardown of IAM roles that belong to this installation only.
import {
  CreateRoleCommand,
  DeleteRoleCommand,
  DeleteRolePolicyCommand,
  DetachRolePolicyCommand,
  GetRoleCommand,
  ListAttachedRolePoliciesCommand,
  ListRolePoliciesCommand,
  ListRolesCommand,
  ListRoleTagsCommand,
  PutRolePolicyCommand,
} from '@aws-sdk/client-iam';
import { AssumeRoleCommand } from '@aws-sdk/client-sts';
import type { Sendable } from '../lib/aws';
import { CliError } from '../lib/io';

export const FLEET_TAG = 'acp:fleet';
export const deployerPath = (installation: string) => `/acp-fleet/${installation}/`;
export const workloadPath = (installation: string) => `/acp/${installation}/workloads/`;

export function deployerRoleName(installation: string, agentId: string, stage: 'sandbox' | 'production'): string {
  const name = `acp-${installation}-${agentId}-${stage === 'sandbox' ? 'sbx' : 'prod'}-deployer`;
  if (name.length > 64) throw new CliError(`deployer role name ${name} exceeds 64 characters`);
  return name;
}

/**
 * The principal allowed to assume deployer roles. For an assumed-role session (SSO or role) this is the ROLE ARN
 * (with its path, from GetRole), never the session ARN; for an IAM user it is the user ARN.
 */
export async function trustedPrincipalArn(iam: Sendable, callerArn: string): Promise<string> {
  const m = /^arn:(aws[a-z-]*):sts::(\d{12}):assumed-role\/([^/]+)\/.+$/.exec(callerArn);
  if (!m) return callerArn;
  const r = await iam.send(new GetRoleCommand({ RoleName: m[3] }));
  if (!r.Role?.Arn) throw new CliError(`cannot resolve role ARN for ${callerArn}`);
  return r.Role.Arn as string;
}

export function deployerTrustPolicy(account: string, partition: string, principalArn: string) {
  return {
    Version: '2012-10-17',
    Statement: [{ Sid: 'FleetDriverOnly', Effect: 'Allow', Principal: { AWS: `arn:${partition}:iam::${account}:root` }, Action: 'sts:AssumeRole', Condition: { ArnEquals: { 'aws:PrincipalArn': principalArn } } }],
  };
}

export function deployerPolicy(partition: string, region: string, account: string, apiId: string, agentId: string) {
  return {
    Version: '2012-10-17',
    Statement: [{ Sid: 'AcpDeployApiOnly', Effect: 'Allow', Action: 'execute-api:Invoke', Resource: `arn:${partition}:execute-api:${region}:${account}:${apiId}/*/*/deploy/v1/agents/${agentId}/*` }],
  };
}

export interface DeployerInput {
  installation: string;
  agentId: string;
  stage: 'sandbox' | 'production';
  account: string;
  partition: string;
  region: string;
  apiId: string;
  principalArn: string;
}

async function tagsOf(iam: Sendable, roleName: string): Promise<Record<string, string>> {
  const r = await iam.send(new ListRoleTagsCommand({ RoleName: roleName }));
  return Object.fromEntries(((r.Tags ?? []) as Array<{ Key: string; Value: string }>).map((t) => [t.Key, t.Value]));
}

/** Creates (or adopts its own earlier) deployer role and sets its single inline policy. Returns the ARN. */
export async function ensureDeployerRole(iam: Sendable, d: DeployerInput): Promise<string> {
  const RoleName = deployerRoleName(d.installation, d.agentId, d.stage);
  let arn: string;
  try {
    const r = await iam.send(
      new CreateRoleCommand({
        RoleName,
        Path: deployerPath(d.installation),
        AssumeRolePolicyDocument: JSON.stringify(deployerTrustPolicy(d.account, d.partition, d.principalArn)),
        Description: `ACP fleet test ${d.stage} deployer for ${d.agentId} (deploy API only)`,
        MaxSessionDuration: 3600,
        Tags: [{ Key: FLEET_TAG, Value: d.installation }, { Key: 'Application', Value: 'acp-fleet-test' }],
      }),
    );
    arn = r.Role.Arn;
  } catch (e) {
    if ((e as Error).name !== 'EntityAlreadyExistsException') throw e;
    if ((await tagsOf(iam, RoleName))[FLEET_TAG] !== d.installation) throw new CliError(`role ${RoleName} exists but is not tagged ${FLEET_TAG}=${d.installation}; refusing to use it`);
    arn = (await iam.send(new GetRoleCommand({ RoleName }))).Role.Arn;
  }
  await iam.send(new PutRolePolicyCommand({ RoleName, PolicyName: 'acp-fleet-deploy-api', PolicyDocument: JSON.stringify(deployerPolicy(d.partition, d.region, d.account, d.apiId, d.agentId)) }));
  return arn;
}

/** Waits until the caller can assume the role (new roles take seconds to propagate). */
export async function canAssume(sts: Sendable, roleArn: string): Promise<boolean> {
  try {
    await sts.send(new AssumeRoleCommand({ RoleArn: roleArn, RoleSessionName: 'acp-fleet-probe', DurationSeconds: 900 }));
    return true;
  } catch (e) {
    if ((e as Error).name === 'AccessDenied' || (e as Error).name === 'AccessDeniedException') return false;
    throw e;
  }
}

async function listRoles(iam: Sendable, pathPrefix: string): Promise<Array<{ RoleName: string; Arn: string }>> {
  const out: Array<{ RoleName: string; Arn: string }> = [];
  let Marker: string | undefined;
  do {
    const r = await iam.send(new ListRolesCommand({ PathPrefix: pathPrefix, Marker }));
    out.push(...((r.Roles ?? []) as Array<{ RoleName: string; Arn: string }>));
    Marker = r.IsTruncated ? r.Marker : undefined;
  } while (Marker);
  return out;
}

async function deleteRole(iam: Sendable, roleName: string): Promise<void> {
  const inline = await iam.send(new ListRolePoliciesCommand({ RoleName: roleName }));
  for (const p of (inline.PolicyNames ?? []) as string[]) await iam.send(new DeleteRolePolicyCommand({ RoleName: roleName, PolicyName: p }));
  const attached = await iam.send(new ListAttachedRolePoliciesCommand({ RoleName: roleName }));
  for (const p of (attached.AttachedPolicies ?? []) as Array<{ PolicyArn: string }>) await iam.send(new DetachRolePolicyCommand({ RoleName: roleName, PolicyArn: p.PolicyArn }));
  await iam.send(new DeleteRoleCommand({ RoleName: roleName }));
}

/**
 * Deletes this installation's roles only: fleet deployer roles (path /acp-fleet/<name>/, tag acp:fleet=<name>) and
 * ACP workload roles (path /acp/<name>/workloads/, tag acp:installation=<name>). Returns deleted and skipped names.
 */
export async function deleteInstallationRoles(iam: Sendable, installation: string, log: (m: string) => void): Promise<{ deleted: string[]; skipped: string[] }> {
  const deleted: string[] = [];
  const skipped: string[] = [];
  const groups: Array<[string, string, string]> = [
    [deployerPath(installation), FLEET_TAG, installation],
    [workloadPath(installation), 'acp:installation', installation],
  ];
  for (const [path, key, value] of groups) {
    for (const r of await listRoles(iam, path)) {
      if ((await tagsOf(iam, r.RoleName))[key] !== value) {
        skipped.push(r.RoleName);
        continue;
      }
      await deleteRole(iam, r.RoleName);
      log(`  deleted role ${r.Arn}`);
      deleted.push(r.RoleName);
    }
  }
  return { deleted, skipped };
}
