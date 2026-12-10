// SPDX-License-Identifier: Apache-2.0
// Builds the AWS application context for a Lambda from LAMBDA_ENV variables. Each service
// requests only the adapters it is permitted to use (IAM grants mirror these choices).
import { EMAIL_REGEX, LAMBDA_ENV } from '@acp/contracts';
import { consoleLogger, systemClock, type AppContext, type InstallationInfo } from '@acp/core';
import { DynamoDbTableStore } from './dynamodb-store';
import { S3BlobStore } from './s3-blob-store';
import { CognitoDirectory } from './cognito';
import { RemoteAgentConnector, agentControlFromEnv } from './agents-function';

export interface AwsContextOptions {
  /** The Cognito user pool: a person's verified email address, and the account made for someone who is invited. */
  directory?: boolean;
  /** The connection to AWS agents, when the installation has one: requests go to the agents function. */
  agents?: boolean;
}

export type Env = Record<string, string | undefined>;

/** Parses partition/account/region from a Lambda function ARN (no STS call needed). */
export function parseFunctionArn(arn: string | undefined): { partition: string; region: string; accountId: string } | undefined {
  const m = /^arn:(aws|aws-cn|aws-us-gov):lambda:([a-z0-9-]+):(\d{12}):function:/.exec(arn ?? '');
  return m ? { partition: m[1]!, region: m[2]!, accountId: m[3]! } : undefined;
}

function required(env: Env, key: string): string {
  const v = env[key];
  if (!v) throw new Error(`missing environment variable ${key}`);
  return v;
}

/**
 * Every installation is one organisation's own: it must say who its first administrator is. Without that nobody
 * could be told apart from a stranger, so a function that is not told refuses to start.
 */
function adminEmail(env: Env): string {
  const email = required(env, LAMBDA_ENV.adminEmail).trim().toLowerCase();
  if (email.length > 254 || !EMAIL_REGEX.test(email)) throw new Error(`${LAMBDA_ENV.adminEmail} is not an email address`);
  return email;
}

export function installationFromEnv(env: Env, invokedFunctionArn?: string): InstallationInfo {
  const parsed = parseFunctionArn(invokedFunctionArn);
  const installationName = required(env, LAMBDA_ENV.installationName);
  return {
    singleOrganisation: { adminEmail: adminEmail(env) },
    installationName,
    region: parsed?.region ?? env.AWS_REGION ?? 'us-east-1',
    accountId: parsed?.accountId ?? env.ACP_ACCOUNT_ID ?? '000000000000',
    partition: parsed?.partition ?? 'aws',
    tablePrefix: required(env, LAMBDA_ENV.tablePrefix),
    version: env[LAMBDA_ENV.version] ?? '0.0.0',
    local: false,
    ...(/^[0-9a-f]{40}$/.test(env.ACP_SOURCE_COMMIT ?? '') ? { sourceCommit: env.ACP_SOURCE_COMMIT } : {}),
  };
}

export function createAwsContext(env: Env, opts: AwsContextOptions, invokedFunctionArn?: string): AppContext {
  const installation = installationFromEnv(env, invokedFunctionArn);
  const ctx: AppContext = {
    store: new DynamoDbTableStore({ tablePrefix: installation.tablePrefix }),
    blobs: new S3BlobStore(required(env, LAMBDA_ENV.configBucket)),
    clock: systemClock,
    log: consoleLogger,
    installation,
  };
  if (opts.directory) ctx.directory = new CognitoDirectory(required(env, LAMBDA_ENV.userPoolId), undefined, env[LAMBDA_ENV.consoleAddress]);
  if (opts.agents) {
    // Installed with agentControl=off: no setting, no function, no connection. Every entry stays declared.
    const settings = agentControlFromEnv(env);
    if (settings) ctx.agents = new RemoteAgentConnector(required(env, LAMBDA_ENV.agentsFunction), settings);
  }
  return ctx;
}
