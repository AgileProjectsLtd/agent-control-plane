// SPDX-License-Identifier: Apache-2.0
// Builds the AWS application context for a Lambda from LAMBDA_ENV variables. Each service
// requests only the adapters it is permitted to use (IAM grants mirror these choices).
import { LAMBDA_ENV, secretPrefix } from '@acp/contracts';
import { SyntheticModelProvider, consoleLogger, systemClock, type AppContext, type InstallationInfo } from '@acp/core';
import { DynamoDbTableStore } from './dynamodb-store';
import { S3BlobStore } from './s3-blob-store';
import { BedrockConverseProvider, BedrockModelInspector } from './bedrock';
import { SesEmailSender } from './ses';
import { SqsQueuePublisher } from './sqs';
import { IamControllerClient } from './iam';
import { LambdaDeploymentVerifier } from './lambda-verifier';
import { CognitoDirectory } from './cognito';

export interface AwsContextOptions {
  /** Real Bedrock inference (model gateway only). The synthetic demo provider is always available. */
  bedrock?: boolean;
  modelInspector?: boolean;
  email?: boolean;
  iam?: boolean;
  deployments?: boolean;
  directory?: boolean;
  queues?: Array<'approvals' | 'telemetry'>;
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

export function installationFromEnv(env: Env, invokedFunctionArn?: string): InstallationInfo {
  const parsed = parseFunctionArn(invokedFunctionArn);
  const installationName = required(env, LAMBDA_ENV.installationName);
  return {
    installationName,
    region: parsed?.region ?? env.AWS_REGION ?? 'us-east-1',
    accountId: parsed?.accountId ?? env.ACP_ACCOUNT_ID ?? '000000000000',
    partition: parsed?.partition ?? 'aws',
    agentApiId: env[LAMBDA_ENV.agentApiId] ?? 'unknown',
    tablePrefix: required(env, LAMBDA_ENV.tablePrefix),
    secretPrefix: secretPrefix(installationName),
    version: env[LAMBDA_ENV.version] ?? '0.0.0',
    local: false,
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
    models: { 'synthetic-demo': new SyntheticModelProvider() },
  };
  if (opts.bedrock) ctx.models['aws-bedrock'] = new BedrockConverseProvider();
  if (opts.modelInspector) ctx.modelInspector = new BedrockModelInspector();
  if (opts.email) ctx.email = new SesEmailSender(undefined, env[LAMBDA_ENV.sesConfigurationSet] || undefined);
  if (opts.iam) ctx.iam = new IamControllerClient(required(env, LAMBDA_ENV.iamControllerFunction));
  if (opts.deployments) ctx.deployments = new LambdaDeploymentVerifier();
  if (opts.directory) ctx.directory = new CognitoDirectory(required(env, LAMBDA_ENV.userPoolId));
  if (opts.queues?.length) {
    ctx.queue = new SqsQueuePublisher({
      approvals: opts.queues.includes('approvals') ? env[LAMBDA_ENV.approvalsQueueUrl] : undefined,
      telemetry: opts.queues.includes('telemetry') ? env[LAMBDA_ENV.telemetryQueueUrl] : undefined,
    });
  }
  return ctx;
}
