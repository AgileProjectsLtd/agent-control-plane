// SPDX-License-Identifier: Apache-2.0
// AWS context wiring. SDK clients are constructed but never called: no network access occurs.
import { describe, expect, it } from 'vitest';
import { LAMBDA_ENV } from '@acp/contracts';
import { consoleLogger, systemClock } from '@acp/core';
import { CognitoDirectory, DynamoDbTableStore, S3BlobStore, createAwsContext, installationFromEnv, parseFunctionArn, type Env } from '../src/index';

const BASE: Env = { [LAMBDA_ENV.installationName]: 'acp', [LAMBDA_ENV.tablePrefix]: 'acp-acp-', [LAMBDA_ENV.configBucket]: 'acp-acp-config', [LAMBDA_ENV.adminEmail]: 'Admin@Example.org' };
const FULL: Env = { ...BASE, [LAMBDA_ENV.userPoolId]: 'eu-west-1_abc' };
const ARN = 'arn:aws-cn:lambda:cn-north-1:123456789012:function:acp-acp-x:live';
const priv = (o: unknown, k: string) => (o as Record<string, unknown>)[k];

describe('parseFunctionArn', () => {
  it('accepts the commercial, China and GovCloud partitions only', () => {
    expect(parseFunctionArn('arn:aws:lambda:eu-west-1:123456789012:function:f')).toEqual({ partition: 'aws', region: 'eu-west-1', accountId: '123456789012' });
    expect(parseFunctionArn(ARN)).toEqual({ partition: 'aws-cn', region: 'cn-north-1', accountId: '123456789012' });
    expect(parseFunctionArn('arn:aws-us-gov:lambda:us-gov-west-1:123456789012:function:f')).toEqual({ partition: 'aws-us-gov', region: 'us-gov-west-1', accountId: '123456789012' });
    expect(parseFunctionArn('arn:aws-iso:lambda:us-iso-east-1:123456789012:function:f')).toBeUndefined();
    expect(parseFunctionArn('arn:aws:lambda:eu-west-1:1234:function:f')).toBeUndefined();
    expect(parseFunctionArn('arn:aws:iam::123456789012:role/f')).toBeUndefined();
    expect(parseFunctionArn('')).toBeUndefined();
    expect(parseFunctionArn(undefined)).toBeUndefined();
  });
});

describe('installationFromEnv', () => {
  it('falls back to AWS_REGION / ACP_ACCOUNT_ID, then to placeholders, when no ARN is given', () => {
    expect(installationFromEnv({ ...BASE, AWS_REGION: 'ap-southeast-2', ACP_ACCOUNT_ID: '222222222222', [LAMBDA_ENV.version]: '1.4.0' })).toEqual({
      installationName: 'acp',
      region: 'ap-southeast-2',
      accountId: '222222222222',
      partition: 'aws',
      tablePrefix: 'acp-acp-',
      version: '1.4.0',
      local: false,
      singleOrganisation: { adminEmail: 'admin@example.org' },
    });
    expect(installationFromEnv(BASE)).toMatchObject({ region: 'us-east-1', accountId: '000000000000', partition: 'aws', version: '0.0.0' });
  });

  it('prefers the function ARN over environment fallbacks and requires the name and table prefix', () => {
    expect(installationFromEnv({ ...BASE, AWS_REGION: 'us-west-2', ACP_ACCOUNT_ID: '222222222222' }, ARN)).toMatchObject({ partition: 'aws-cn', region: 'cn-north-1', accountId: '123456789012' });
    expect(() => installationFromEnv({ [LAMBDA_ENV.installationName]: 'acp', [LAMBDA_ENV.adminEmail]: 'admin@example.org' })).toThrow(`missing environment variable ${LAMBDA_ENV.tablePrefix}`);
    expect(() => installationFromEnv({ ...BASE, [LAMBDA_ENV.installationName]: '' })).toThrow(LAMBDA_ENV.installationName);
    expect(() => installationFromEnv({})).toThrow(LAMBDA_ENV.installationName);
  });
});

describe('an installation is one organisation\'s own', () => {
  it('refuses to start without the administrator named at install, or with something that is not an address', () => {
    expect(() => installationFromEnv({ ...BASE, [LAMBDA_ENV.adminEmail]: undefined })).toThrow(`missing environment variable ${LAMBDA_ENV.adminEmail}`);
    expect(() => installationFromEnv({ ...BASE, [LAMBDA_ENV.adminEmail]: '' })).toThrow(LAMBDA_ENV.adminEmail);
    expect(() => installationFromEnv({ ...BASE, [LAMBDA_ENV.adminEmail]: 'everyone' })).toThrow('is not an email address');
    expect(() => createAwsContext({ ...FULL, [LAMBDA_ENV.adminEmail]: undefined }, { directory: true })).toThrow(LAMBDA_ENV.adminEmail);
  });
});

describe('createAwsContext', () => {
  it('builds only the store, blob store, clock and logger when no options are requested', () => {
    const ctx = createAwsContext(BASE, {}, ARN);
    expect(ctx.store).toBeInstanceOf(DynamoDbTableStore);
    expect((ctx.store as DynamoDbTableStore).tableName('registry')).toBe('acp-acp-registry');
    expect(ctx.blobs).toBeInstanceOf(S3BlobStore);
    expect(priv(ctx.blobs, 'bucket')).toBe('acp-acp-config');
    expect(ctx.clock).toBe(systemClock);
    expect(ctx.log).toBe(consoleLogger);
    expect(ctx.installation).toMatchObject({ accountId: '123456789012', local: false });
    expect(ctx.directory).toBeUndefined();
    expect(Object.keys(ctx).sort()).toEqual(['blobs', 'clock', 'installation', 'log', 'store']);
  });

  it('wires the Cognito directory from its environment variable', () => {
    const ctx = createAwsContext(FULL, { directory: true });
    expect(ctx.directory).toBeInstanceOf(CognitoDirectory);
    expect(priv(ctx.directory, 'userPoolId')).toBe('eu-west-1_abc');
    expect(createAwsContext(FULL, {}).directory).toBeUndefined();
  });

  it('fails fast when a requested adapter is not configured', () => {
    expect(() => createAwsContext({ ...BASE, [LAMBDA_ENV.configBucket]: undefined }, {})).toThrow(LAMBDA_ENV.configBucket);
    expect(() => createAwsContext(BASE, { directory: true })).toThrow(LAMBDA_ENV.userPoolId);
    expect(() => createAwsContext({ ...BASE, [LAMBDA_ENV.tablePrefix]: 'bad prefix!' }, {})).toThrow(/invalid table prefix/);
  });
});
