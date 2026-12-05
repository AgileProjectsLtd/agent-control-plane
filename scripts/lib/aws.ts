// SPDX-License-Identifier: Apache-2.0
// Thin AWS client factory. Uses the standard credential chain (SSO profiles supported);
// never accepts or stores static keys.
import { CloudFormationClient, DescribeStacksCommand } from '@aws-sdk/client-cloudformation';
import { CognitoIdentityProviderClient } from '@aws-sdk/client-cognito-identity-provider';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { S3Client } from '@aws-sdk/client-s3';
import { LambdaClient, InvokeCommand } from '@aws-sdk/client-lambda';
import { STSClient, GetCallerIdentityCommand } from '@aws-sdk/client-sts';
import { fromNodeProviderChain } from '@aws-sdk/credential-providers';
import { OUTPUTS, STACKS, opsFunctionName, stackName, type OpsAction } from '@acp/contracts';
import { CliError } from './io';

/** Minimal client shape used by commands, so tests can inject fakes. */
export interface Sendable {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- AWS SDK command outputs vary per command
  send(command: unknown): Promise<any>;
}

export interface AwsClients {
  region: string;
  sts: Sendable;
  cfn: Sendable;
  lambda: Sendable;
  /** Used only by `ac uninstall --delete-data`, to remove what an uninstall otherwise keeps. */
  dynamodb: Sendable;
  s3: Sendable;
  cognito: Sendable;
}

export function createAwsClients(region: string, profile?: string): AwsClients {
  const credentials = fromNodeProviderChain(profile ? { profile } : {});
  const cfg = { region, credentials };
  return { region, sts: new STSClient(cfg), cfn: new CloudFormationClient(cfg), lambda: new LambdaClient(cfg), dynamodb: new DynamoDBClient(cfg), s3: new S3Client(cfg), cognito: new CognitoIdentityProviderClient(cfg) };
}

export interface CallerIdentity {
  account: string;
  arn: string;
  userId: string;
}

export async function callerIdentity(aws: Pick<AwsClients, 'sts'>): Promise<CallerIdentity> {
  const r = await aws.sts.send(new GetCallerIdentityCommand({}));
  return { account: r.Account, arn: r.Arn, userId: r.UserId };
}

/** Refuses root account credentials (never require root). */
export function assertNotRoot(id: CallerIdentity): void {
  if (/^arn:aws[a-z-]*:iam::\d{12}:root$/.test(id.arn)) {
    throw new CliError('Refusing to run with AWS account root credentials. Sign in as an administrator through IAM Identity Center (SSO) or an IAM role instead.');
  }
}

export interface StackInfo {
  name: string;
  status: string;
  outputs: Record<string, string>;
}

export async function describeStack(aws: Pick<AwsClients, 'cfn'>, name: string): Promise<StackInfo | undefined> {
  try {
    const r = await aws.cfn.send(new DescribeStacksCommand({ StackName: name }));
    const s = r.Stacks?.[0];
    if (!s) return undefined;
    const outputs: Record<string, string> = {};
    for (const o of s.Outputs ?? []) if (o.OutputKey && o.OutputValue !== undefined) outputs[o.OutputKey] = o.OutputValue;
    return { name, status: s.StackStatus, outputs };
  } catch (e) {
    if (/does not exist/i.test((e as Error).message ?? '')) return undefined;
    throw e;
  }
}

export async function installationStacks(aws: Pick<AwsClients, 'cfn'>, installation: string): Promise<Record<string, StackInfo | undefined>> {
  const out: Record<string, StackInfo | undefined> = {};
  for (const kind of STACKS) out[kind] = await describeStack(aws, stackName(installation, kind));
  return out;
}

export function mergedOutputs(stacks: Record<string, StackInfo | undefined>): Record<string, string> {
  return Object.assign({}, ...Object.values(stacks).map((s) => s?.outputs ?? {}));
}

export const outputOrThrow = (outputs: Record<string, string>, key: keyof typeof OUTPUTS): string => {
  const v = outputs[OUTPUTS[key]];
  if (!v) throw new CliError(`stack output ${OUTPUTS[key]} not found; is the installation deployed?`);
  return v;
};

/** Invokes the installation's ops function (requires lambda:InvokeFunction on it, which the AWS account's administrators have). */
export async function invokeOps<T = Record<string, unknown>>(aws: Pick<AwsClients, 'lambda'>, installation: string, payload: OpsAction): Promise<T> {
  const r = await aws.lambda.send(new InvokeCommand({ FunctionName: opsFunctionName(installation), InvocationType: 'RequestResponse', Payload: new TextEncoder().encode(JSON.stringify(payload)) }));
  const text = r.Payload ? new TextDecoder().decode(r.Payload) : '';
  if (r.FunctionError) throw new CliError(`ops ${payload.action} failed: ${text.slice(0, 1000)}`);
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new CliError(`ops ${payload.action} returned non-JSON output`);
  }
}
