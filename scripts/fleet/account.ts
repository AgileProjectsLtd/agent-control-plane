// SPDX-License-Identifier: Apache-2.0
// `pnpm fleet account`: optionally creates a fresh member account in the caller's AWS Organization for the fleet
// test. The account is real, is not deleted by `down`, and must be closed separately.
import { CreateAccountCommand, DescribeCreateAccountStatusCommand, DescribeOrganizationCommand } from '@aws-sdk/client-organizations';
import { assertNotRoot, callerIdentity } from '../lib/aws';
import { CliError, confirmTyped } from '../lib/io';
import type { FleetArgs } from './args';
import { retryUntil } from './aws';
import type { FleetDeps } from './deps';

export async function account(deps: FleetDeps, a: FleetArgs): Promise<string> {
  const { io } = deps;
  if (!a.email || !a.accountName) throw new CliError('--email and --account-name are required');
  const aws = deps.aws(a.region ?? 'us-east-1', a.profile);
  const id = await callerIdentity(aws);
  assertNotRoot(id);
  let org;
  try {
    org = (await aws.organizations.send(new DescribeOrganizationCommand({}))).Organization;
  } catch (e) {
    if ((e as Error).name === 'AWSOrganizationsNotInUseException') throw new CliError('this account is not in an AWS Organization; create the test account another way');
    throw e;
  }
  if (org?.MasterAccountId !== id.account) throw new CliError(`account ${id.account} is not the organization's management account (${org?.MasterAccountId ?? 'unknown'}); run this with management-account credentials`);
  io.log(`This creates a REAL AWS account "${a.accountName}" (${a.email}) in organization ${org.Id}.`);
  io.log('It is NOT deleted by "pnpm fleet down". Close it yourself afterwards (Organizations console → account → Close); closed accounts stay suspended for 90 days.');
  if (!(await confirmTyped(io, 'Create the account?', `CREATE ${a.accountName}`))) throw new CliError('cancelled; nothing was created', 2);
  const r = await aws.organizations.send(new CreateAccountCommand({ Email: a.email, AccountName: a.accountName, RoleName: 'OrganizationAccountAccessRole', Tags: [{ Key: 'acp:fleet', Value: a.name }] }));
  const requestId = r.CreateAccountStatus?.Id as string;
  io.log(`  request ${requestId}; waiting (usually a few minutes)…`);
  const status = await retryUntil(
    async () => {
      const st = (await aws.organizations.send(new DescribeCreateAccountStatusCommand({ CreateAccountRequestId: requestId }))).CreateAccountStatus;
      if (st?.State === 'FAILED') throw new CliError(`account creation failed: ${st.FailureReason ?? 'unknown reason'}`);
      return st?.State === 'SUCCEEDED' ? st : undefined;
    },
    { timeoutMs: 15 * 60_000, intervalMs: 10_000, label: 'create account', wait: deps.sleep },
  );
  const accountId = status.AccountId as string;
  io.log(`\nCreated account ${accountId}. Add a profile that assumes OrganizationAccountAccessRole in it, e.g. in ~/.aws/config:\n`);
  io.log(`[profile acp-${a.name}]\nsource_profile = ${a.profile ?? 'default'}\nrole_arn = arn:aws:iam::${accountId}:role/OrganizationAccountAccessRole\nregion = ${a.region ?? '<region>'}\n`);
  io.log(`Then: pnpm fleet up --profile acp-${a.name} --region <region> --admin-email <you> --name ${a.name}`);
  io.log('New accounts start with a low Lambda concurrency limit (often 10): request an increase in Service Quotas first.');
  return accountId;
}
