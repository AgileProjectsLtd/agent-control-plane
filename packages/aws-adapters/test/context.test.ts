// SPDX-License-Identifier: Apache-2.0
// AWS context wiring. SDK clients are constructed but never called: no network access occurs.
import { describe, expect, it } from 'vitest';
import { LAMBDA_ENV } from '@acp/contracts';
import { consoleLogger, systemClock } from '@acp/core';
import {
  BedrockLoggingConfigInspector,
  BedrockModelInspector,
  CognitoDirectory,
  DynamoDbTableStore,
  IamControllerClient,
  LambdaDeploymentVerifier,
  S3BlobStore,
  SesEmailSender,
  SqsQueuePublisher,
  createAwsContext,
  installationFromEnv,
  parseFunctionArn,
  type Env,
} from '../src/index';

const BASE: Env = { [LAMBDA_ENV.installationName]: 'acp', [LAMBDA_ENV.tablePrefix]: 'acp-acp-', [LAMBDA_ENV.configBucket]: 'acp-acp-config' };
const FULL: Env = {
  ...BASE,
  [LAMBDA_ENV.bedrockLogBucket]: 'acp-acp-mlogs',
  [LAMBDA_ENV.sesConfigurationSet]: 'acp-set',
  [LAMBDA_ENV.iamControllerFunction]: 'acp-acp-iam-controller',
  [LAMBDA_ENV.userPoolId]: 'eu-west-1_abc',
  [LAMBDA_ENV.approvalsQueueUrl]: 'https://sqs.example/approvals',
  [LAMBDA_ENV.telemetryQueueUrl]: 'https://sqs.example/telemetry',
};
const ARN = 'arn:aws-cn:lambda:cn-north-1:123456789012:function:acp-acp-x:live';
const priv = (o: unknown, k: string) => (o as Record<string, unknown>)[k];

describe('parseFunctionArn', () => {
  it('accepts the commercial, China and GovCloud partitions only', () => {
    expect(parseFunctionArn('arn:aws:lambda:eu-west-1:123456789012:function:f')).toEqual({ partition: 'aws', region: 'eu-west-1', accountId: '123456789012' });
    expect(parseFunctionArn(ARN)).toEqual({ partition: 'aws-cn', region: 'cn-north-1', accountId: '123456789012' });
    expect(parseFunctionArn('arn:aws-iso:lambda:us-iso-east-1:123456789012:function:f')).toBeUndefined();
    expect(parseFunctionArn('arn:aws:lambda:eu-west-1:1234:function:f')).toBeUndefined();
    expect(parseFunctionArn('arn:aws:iam::123456789012:role/f')).toBeUndefined();
    expect(parseFunctionArn('')).toBeUndefined();
    expect(parseFunctionArn(undefined)).toBeUndefined();
  });
});

describe('installationFromEnv', () => {
  it('falls back to AWS_REGION / ACP_ACCOUNT_ID, then to placeholders, when no ARN is given', () => {
    expect(installationFromEnv({ ...BASE, AWS_REGION: 'ap-southeast-2', ACP_ACCOUNT_ID: '210987654321', [LAMBDA_ENV.agentApiId]: 'api123', [LAMBDA_ENV.version]: '1.4.0' })).toEqual({
      installationName: 'acp',
      region: 'ap-southeast-2',
      accountId: '210987654321',
      partition: 'aws',
      agentApiId: 'api123',
      tablePrefix: 'acp-acp-',
      secretPrefix: 'acp/acp/',
      version: '1.4.0',
      local: false,
    });
    expect(installationFromEnv(BASE)).toMatchObject({ region: 'us-east-1', accountId: '000000000000', partition: 'aws', agentApiId: 'unknown', version: '0.0.0' });
  });

  it('prefers the function ARN over environment fallbacks and requires the table prefix', () => {
    expect(installationFromEnv({ ...BASE, AWS_REGION: 'us-west-2', ACP_ACCOUNT_ID: '210987654321' }, ARN)).toMatchObject({ partition: 'aws-cn', region: 'cn-north-1', accountId: '123456789012' });
    expect(() => installationFromEnv({ [LAMBDA_ENV.installationName]: 'acp' })).toThrow(`missing environment variable ${LAMBDA_ENV.tablePrefix}`);
    expect(() => installationFromEnv({ ...BASE, [LAMBDA_ENV.installationName]: '' })).toThrow(LAMBDA_ENV.installationName);
  });
});

describe('createAwsContext', () => {
  it('builds only the base adapters when no options are requested', () => {
    const ctx = createAwsContext(BASE, {}, ARN);
    expect(ctx.store).toBeInstanceOf(DynamoDbTableStore);
    expect((ctx.store as DynamoDbTableStore).tableName('registry')).toBe('acp-acp-registry');
    expect(ctx.blobs).toBeInstanceOf(S3BlobStore);
    expect(priv(ctx.blobs, 'bucket')).toBe('acp-acp-config');
    expect(ctx.clock).toBe(systemClock);
    expect(ctx.log).toBe(consoleLogger);
    expect(ctx.installation).toMatchObject({ accountId: '123456789012', local: false });
    for (const k of ['bedrockLogging', 'modelInspector', 'email', 'iam', 'deployments', 'directory', 'queue'] as const) expect(ctx[k]).toBeUndefined();
    expect(createAwsContext(BASE, { queues: [] }).queue).toBeUndefined();
  });

  it('wires every optional adapter from its environment variable', () => {
    const ctx = createAwsContext(FULL, { bedrockLogging: true, modelInspector: true, email: true, iam: true, deployments: true, directory: true, queues: ['approvals', 'telemetry'] });
    expect(ctx.bedrockLogging).toBeInstanceOf(BedrockLoggingConfigInspector);
    expect(priv(ctx.bedrockLogging, 'logBucket')).toBe('acp-acp-mlogs');
    expect(ctx.modelInspector).toBeInstanceOf(BedrockModelInspector);
    expect(ctx.email).toBeInstanceOf(SesEmailSender);
    expect(priv(ctx.email, 'configurationSet')).toBe('acp-set');
    expect(ctx.iam).toBeInstanceOf(IamControllerClient);
    expect(priv(ctx.iam, 'functionName')).toBe('acp-acp-iam-controller');
    expect(ctx.deployments).toBeInstanceOf(LambdaDeploymentVerifier);
    expect(ctx.directory).toBeInstanceOf(CognitoDirectory);
    expect(priv(ctx.directory, 'userPoolId')).toBe('eu-west-1_abc');
    expect(ctx.queue).toBeInstanceOf(SqsQueuePublisher);
    expect(priv(ctx.queue, 'urls')).toEqual({ approvals: 'https://sqs.example/approvals', telemetry: 'https://sqs.example/telemetry' });
  });

  it('exposes only the queues a function asked for', () => {
    expect(priv(createAwsContext(FULL, { queues: ['approvals'] }).queue, 'urls')).toEqual({ approvals: 'https://sqs.example/approvals', telemetry: undefined });
    expect(priv(createAwsContext(FULL, { queues: ['telemetry'] }).queue, 'urls')).toEqual({ approvals: undefined, telemetry: 'https://sqs.example/telemetry' });
  });

  it('treats an empty SES configuration set as none', () => {
    expect(priv(createAwsContext({ ...FULL, [LAMBDA_ENV.sesConfigurationSet]: '' }, { email: true }).email, 'configurationSet')).toBeUndefined();
  });

  it('fails fast when a requested adapter is not configured', () => {
    expect(() => createAwsContext({ ...BASE, [LAMBDA_ENV.configBucket]: undefined }, {})).toThrow(LAMBDA_ENV.configBucket);
    expect(() => createAwsContext(BASE, { bedrockLogging: true })).toThrow(LAMBDA_ENV.bedrockLogBucket);
    expect(() => createAwsContext(BASE, { iam: true })).toThrow(LAMBDA_ENV.iamControllerFunction);
    expect(() => createAwsContext(BASE, { directory: true })).toThrow(LAMBDA_ENV.userPoolId);
    expect(() => createAwsContext({ ...BASE, [LAMBDA_ENV.tablePrefix]: 'bad prefix!' }, {})).toThrow(/invalid table prefix/);
  });
});
