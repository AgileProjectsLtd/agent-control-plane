// SPDX-License-Identifier: Apache-2.0
// `pnpm fleet down`: removes everything `up` created for this installation, and nothing else: schedules, the fleet
// stack, fleet deployer and ACP workload roles, the ACP installation (uninstall --purge), the retained Cognito
// user pool, the Region's Bedrock logging setting when it still points at this installation, and local state.
import { DeleteUserPoolCommand, DeleteUserPoolDomainCommand, DescribeUserPoolCommand, UpdateUserPoolCommand } from '@aws-sdk/client-cognito-identity-provider';
import { DeleteModelInvocationLoggingConfigurationCommand, GetModelInvocationLoggingConfigurationCommand } from '@aws-sdk/client-bedrock';
import { bedrockLogBucketName, OUTPUTS } from '@acp/contracts';
import { callerIdentity } from '../lib/aws';
import { CliError, confirmTyped } from '../lib/io';
import type { FleetArgs } from './args';
import type { FleetClients } from './aws';
import { ac, refreshOutputs, stateFor, type FleetDeps } from './deps';
import { deleteInstallationRoles } from './iam';
import { stop } from './run';
import { removeState, type FleetState } from './state';
import { destroyFleetStack } from './up-deploy';

export async function deleteUserPool(aws: FleetClients, name: string, poolId: string): Promise<'deleted' | 'absent'> {
  let pool;
  try {
    pool = (await aws.cognito.send(new DescribeUserPoolCommand({ UserPoolId: poolId }))).UserPool;
  } catch (e) {
    if ((e as Error).name === 'ResourceNotFoundException') return 'absent';
    throw e;
  }
  if (pool?.Name !== `acp-${name}`) throw new CliError(`user pool ${poolId} is named ${pool?.Name ?? '?'}, not acp-${name}; refusing to delete it`);
  if (pool.Domain) {
    try {
      await aws.cognito.send(new DeleteUserPoolDomainCommand({ UserPoolId: poolId, Domain: pool.Domain }));
    } catch (e) {
      if ((e as Error).name !== 'ResourceNotFoundException' && (e as Error).name !== 'InvalidParameterException') throw e;
    }
  }
  if (pool.DeletionProtection === 'ACTIVE') await aws.cognito.send(new UpdateUserPoolCommand({ UserPoolId: poolId, DeletionProtection: 'INACTIVE', MfaConfiguration: 'OFF' }));
  await aws.cognito.send(new DeleteUserPoolCommand({ UserPoolId: poolId }));
  return 'deleted';
}

async function clearLogging(aws: FleetClients, s: FleetState, account: string): Promise<string> {
  const bucket = bedrockLogBucketName(s.name, account, s.region);
  const cfg = (await aws.bedrock.send(new GetModelInvocationLoggingConfigurationCommand({}))).loggingConfig;
  if (cfg?.s3Config?.bucketName !== bucket) return `left as is (${cfg ? 'points elsewhere' : 'not configured'})`;
  await aws.bedrock.send(new DeleteModelInvocationLoggingConfigurationCommand({}));
  return `deleted (it delivered to ${bucket})${s.loggingReplaced ? '; the configuration that "up" replaced is NOT restored: set it again yourself' : ''}`;
}

export async function down(deps: FleetDeps, a: FleetArgs): Promise<void> {
  const { io } = deps;
  const s = stateFor(deps, a);
  const aws = deps.aws(s.region, a.profile ?? s.profile);
  const id = await callerIdentity(aws);
  if (s.account && id.account !== s.account) throw new CliError(`fleet "${s.name}" is in account ${s.account}; current credentials are for ${id.account}`);
  io.log(`This deletes the fleet "${s.name}" in ${s.account ?? id.account} / ${s.region}: schedules, fleet functions, fleet and workload IAM roles, the ACP installation with ALL its data (--purge), its Cognito user pool and its Bedrock logging setting.`);
  if (a.yes) {
    if (a.confirmName !== s.name) throw new CliError('non-interactive down requires --yes --confirm-name <name>', 2);
  } else if (!(await confirmTyped(io, 'Delete the fleet installation?', s.name))) throw new CliError('cancelled; nothing was changed', 2);

  try {
    await refreshOutputs(aws, s);
  } catch (e) {
    io.warn(`could not read installation outputs: ${(e as Error).message}`);
  }
  const poolId = s.outputs?.[OUTPUTS.userPoolId];
  const leftovers: string[] = [];
  try {
    await stop(deps, a, s);
  } catch (e) {
    io.warn(`stop: ${(e as Error).message}`);
  }
  io.log(`Fleet stack: ${await destroyFleetStack(deps, aws, s)}`);
  const roles = await deleteInstallationRoles(aws.iam, s.name, (m) => io.log(m));
  io.log(`IAM: deleted ${roles.deleted.length} roles`);
  roles.skipped.forEach((r) => leftovers.push(`IAM role ${r} (on the installation's path but without its tag; not touched)`));
  io.log(`Bedrock invocation logging in ${s.region}: ${await clearLogging(aws, s, id.account)}`);
  await ac(deps, ['uninstall', '--name', s.name, '--region', s.region, '--purge', '--yes', '--confirm-name', s.name], a.profile ?? s.profile, 'ACP uninstall');
  if (poolId) io.log(`Cognito user pool ${poolId}: ${await deleteUserPool(aws, s.name, poolId)}`);
  else leftovers.push(`Cognito user pool acp-${s.name} (id unknown; delete it in the Cognito console after turning off deletion protection)`);
  leftovers.push(
    'CloudWatch log groups of the ACP Lambda functions and API (retained with their retention period; billed until they expire)',
    'The CDKToolkit bootstrap stack and its staging bucket, if "up" created them with --bootstrap (shared by any CDK app in the account/Region)',
    'Customer-managed KMS keys, if configured for the installation (schedule deletion manually)',
  );
  if (s.loggingReplaced) leftovers.push('Your previous Bedrock invocation logging destination (replaced with --replace-logging; restore it yourself)');
  removeState(s.name, deps.stateDir);
  io.log('\nRemoved local fleet state. Possibly left behind (check and delete if unwanted):');
  leftovers.forEach((l) => io.log(`  - ${l}`));
  io.log('An AWS account created with "pnpm fleet account" is not deleted: close it in AWS Organizations.');
}
