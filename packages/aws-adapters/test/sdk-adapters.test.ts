// SPDX-License-Identifier: Apache-2.0
// Branch coverage for the thin AWS SDK adapters, using injected fake clients (no network access).
import { describe, expect, it } from 'vitest';
import { StoreUnavailableError } from '@acp/core';
import { BedrockLoggingConfigInspector, BedrockModelInspector, CognitoDirectory, LambdaDeploymentVerifier, S3BlobStore, SesEmailSender, SqsQueuePublisher, readS3Object } from '../src/index';

type Cmd = { constructor: { name: string }; input: Record<string, any> };
const stub = (fn: (c: Cmd) => unknown) => {
  const calls: Cmd[] = [];
  return {
    calls,
    names: () => calls.map((c) => c.constructor.name),
    send: async (c: object) => {
      calls.push(c as Cmd);
      const r = fn(c as Cmd);
      if (r instanceof Error) throw r;
      return (await r) as Record<string, any>;
    },
  };
};
const err = (name: string, status?: number) => Object.assign(new Error(name), { name, $metadata: { httpStatusCode: status } });

describe('default SDK clients', () => {
  it('construct lazily without contacting AWS', () => {
    expect(() => new S3BlobStore('b')).not.toThrow();
    expect(() => new SesEmailSender()).not.toThrow();
    expect(() => new SqsQueuePublisher({})).not.toThrow();
    expect(() => new LambdaDeploymentVerifier()).not.toThrow();
    expect(() => new CognitoDirectory('pool')).not.toThrow();
    expect(() => new BedrockLoggingConfigInspector('b')).not.toThrow();
    expect(() => new BedrockModelInspector()).not.toThrow();
    // The default per-region client factory only constructs a client.
    const factory = (new BedrockModelInspector() as unknown as { clientFor: (r: string) => { send: unknown } }).clientFor;
    expect(typeof factory('eu-west-1').send).toBe('function');
  });
});

describe('S3BlobStore', () => {
  it('uses SSE-KMS when a key is configured and AES256 otherwise', async () => {
    const kms = stub(() => ({}));
    await new S3BlobStore('b', kms, 'arn:aws:kms:us-east-1:111111111111:key/k').putImmutable('config/x.md', 'x', 'text/markdown');
    expect(kms.calls[0]!.input).toMatchObject({ Bucket: 'b', Key: 'config/x.md', ContentType: 'text/markdown', IfNoneMatch: '*', ServerSideEncryption: 'aws:kms', SSEKMSKeyId: 'arn:aws:kms:us-east-1:111111111111:key/k' });
    const plain = stub(() => ({}));
    await new S3BlobStore('b', plain).putImmutable('config/x.md', 'x', 'text/markdown');
    expect(plain.calls[0]!.input.ServerSideEncryption).toBe('AES256');
    expect(plain.calls[0]!.input.SSEKMSKeyId).toBeUndefined();
  });

  it('rejects invalid keys before calling S3', async () => {
    const client = stub(() => ({}));
    const s = new S3BlobStore('b', client);
    for (const key of ['', 'a b', 'a/../b', 'x'.repeat(1025), 'a?b']) await expect(s.putImmutable(key, 'x', 'text/plain')).rejects.toThrow(/invalid object key/);
    expect(client.calls).toHaveLength(0);
  });

  it('treats a concurrent conflicting write (409) like an existing object', async () => {
    const same = stub((c) => (c.constructor.name === 'PutObjectCommand' ? err('ConditionalRequestConflict', 409) : { Body: { transformToString: async () => 'x' } }));
    await expect(new S3BlobStore('b', same).putImmutable('k', 'x', 't')).resolves.toBeUndefined();
    const statusOnly = stub((c) => (c.constructor.name === 'PutObjectCommand' ? err('Unknown', 412) : { Body: { transformToString: async () => 'other' } }));
    const e = await new S3BlobStore('b', statusOnly).putImmutable('k', 'x', 't').catch((x) => x);
    expect(e.message).toMatch(/refusing to overwrite immutable object k/);
    expect(e.cause).toMatchObject({ name: 'Unknown' });
    const gone = stub((c) => (c.constructor.name === 'PutObjectCommand' ? err('PreconditionFailed', 412) : err('NoSuchKey', 404)));
    await expect(new S3BlobStore('b', gone).putImmutable('k', 'x', 't')).rejects.toThrow(/refusing to overwrite/);
  });

  it('fails closed on S3 server errors and rethrows client errors', async () => {
    await expect(new S3BlobStore('b', stub(() => err('InternalError', 500))).putImmutable('k', 'x', 't')).rejects.toBeInstanceOf(StoreUnavailableError);
    await expect(new S3BlobStore('b', stub(() => err('AccessDenied', 403))).putImmutable('k', 'x', 't')).rejects.toMatchObject({ name: 'AccessDenied' });
    await expect(new S3BlobStore('b', stub(() => new Error('socket hang up'))).putImmutable('k', 'x', 't')).rejects.toThrow('socket hang up');
    await expect(new S3BlobStore('b', stub(() => err('SlowDown', 503))).get('k')).rejects.toBeInstanceOf(StoreUnavailableError);
    await expect(new S3BlobStore('b', stub(() => err('AccessDenied', 403))).get('k')).rejects.toMatchObject({ name: 'AccessDenied' });
    await expect(new S3BlobStore('b', stub(() => new Error('offline'))).get('k')).rejects.toThrow('offline');
  });

  it('get maps not-found variants and empty bodies to undefined', async () => {
    expect(await new S3BlobStore('b', stub(() => err('NotFound'))).get('k')).toBeUndefined();
    expect(await new S3BlobStore('b', stub(() => err('Other', 404))).get('k')).toBeUndefined();
    expect(await new S3BlobStore('b', stub(() => ({}))).get('k')).toBeUndefined();
  });

  it('readS3Object returns bytes, or an empty array for an empty body', async () => {
    const bytes = new Uint8Array([1, 2, 3]);
    const client = stub(() => ({ Body: { transformToByteArray: async () => bytes } }));
    expect(await readS3Object('logs', 'a/b.json.gz', client)).toBe(bytes);
    expect(client.calls[0]!.input).toEqual({ Bucket: 'logs', Key: 'a/b.json.gz' });
    expect(await readS3Object('logs', 'k', stub(() => ({})))).toEqual(new Uint8Array());
  });
});

describe('BedrockModelInspector', () => {
  const foundation = (d: Record<string, unknown>) => ({ modelDetails: d });
  const active = { modelId: 'anthropic.m', providerName: 'Anthropic', modelLifecycle: { status: 'ACTIVE' }, inputModalities: ['TEXT', 'IMAGE'], outputModalities: ['TEXT'], inferenceTypesSupported: ['ON_DEMAND'] };

  it('checks a cross-region inference profile id without a foundation model lookup', async () => {
    const client = stub(() => ({ inferenceProfileId: 'us.anthropic.m', status: 'ACTIVE', models: [{ modelArn: 'arn:aws:bedrock:us-east-1::foundation-model/m' }, { modelArn: 'arn:aws:bedrock:us-west-2::foundation-model/m' }, { modelArn: 'arn:aws:bedrock:us-east-1::foundation-model/m' }, {}] }));
    const r = await new BedrockModelInspector(() => client, 'us-east-1').preflight('us.anthropic.m', 'us-east-1');
    expect(client.names()).toEqual(['GetInferenceProfileCommand']);
    expect(client.calls[0]!.input).toEqual({ inferenceProfileIdentifier: 'us.anthropic.m' });
    expect(r.ok).toBe(true);
    expect(r.checks.find((c) => c.name === 'routing')!.detail).toBe('profile may route to: us-east-1, us-west-2');
  });

  it('reports inactive or unreadable profiles and unknown routing', async () => {
    const inactive = stub(() => ({ status: 'DISABLED' }));
    const r = await new BedrockModelInspector(() => inactive, 'us-east-1').preflight('eu.anthropic.m', 'us-east-1');
    expect(r.ok).toBe(false);
    expect(r.checks).toEqual(expect.arrayContaining([{ name: 'inference-profile', ok: false, detail: 'profile eu.anthropic.m status DISABLED' }, { name: 'routing', ok: true, detail: 'profile may route to: unknown' }]));
    const denied = stub(() => err('AccessDeniedException', 403));
    const d = await new BedrockModelInspector(() => denied, 'us-east-1').preflight('global.anthropic.m', 'us-east-1');
    expect(d.checks).toEqual([expect.objectContaining({ name: 'region' }), { name: 'inference-profile', ok: false, detail: 'GetInferenceProfile failed: AccessDeniedException' }]);
  });

  it('accepts a provisioned-only model invoked through an explicit inference profile ARN', async () => {
    const profileArn = 'arn:aws:bedrock:us-east-1:111111111111:application-inference-profile/p1';
    const client = stub((c) => (c.constructor.name === 'GetInferenceProfileCommand' ? { inferenceProfileId: 'p1', status: 'ACTIVE', models: [] } : foundation({ ...active, inferenceTypesSupported: ['PROVISIONED'] })));
    const r = await new BedrockModelInspector(() => client, 'us-east-1').preflight('anthropic.m', 'us-east-1', profileArn);
    expect(client.names()).toEqual(['GetInferenceProfileCommand', 'GetFoundationModelCommand']);
    expect(client.calls[0]!.input.inferenceProfileIdentifier).toBe(profileArn);
    expect(r.ok).toBe(true);
    expect(r.checks.find((c) => c.name === 'invocation')!.detail).toBe('inference types PROVISIONED (via inference profile)');
    // Without the profile the same model cannot be invoked on demand.
    const noProfile = stub(() => foundation({ ...active, inferenceTypesSupported: ['PROVISIONED'] }));
    expect((await new BedrockModelInspector(() => noProfile, 'us-east-1').preflight('anthropic.m', 'us-east-1')).ok).toBe(false);
  });

  it('flags region mismatch, non-text modalities and missing details; skips the region check when unknown', async () => {
    const regionFor: string[] = [];
    const client = stub(() => foundation(active));
    const mismatch = await new BedrockModelInspector((region) => (regionFor.push(region), client), 'us-east-1').preflight('anthropic.m', 'eu-west-1');
    expect(regionFor).toEqual(['eu-west-1']);
    expect(mismatch.checks[0]).toEqual({ name: 'region', ok: false, detail: 'inference region eu-west-1 differs from installation region us-east-1' });
    expect((await new BedrockModelInspector(() => client, '').preflight('anthropic.m', 'eu-west-1')).checks[0]!.ok).toBe(true);
    const image = stub(() => foundation({ ...active, outputModalities: ['IMAGE'] }));
    expect((await new BedrockModelInspector(() => image, 'us-east-1').preflight('stability.m', 'us-east-1')).checks.find((c) => c.name === 'modality')).toEqual({ name: 'modality', ok: false, detail: 'input TEXT/IMAGE, output IMAGE' });
    const empty = await new BedrockModelInspector(() => stub(() => ({})), 'us-east-1').preflight('x.m', 'us-east-1');
    expect(empty.ok).toBe(false);
    expect(empty.checks.map((c) => [c.name, c.ok])).toEqual([['region', true], ['exists', true], ['lifecycle', false], ['modality', false], ['invocation', false], ['access', true]]);
    expect(empty.checks.find((c) => c.name === 'invocation')!.detail).toBe('inference types none');
  });
});

describe('BedrockLoggingConfigInspector', () => {
  it('reports a missing configuration and mismatched delivery', async () => {
    expect(await new BedrockLoggingConfigInspector('acp-logs', stub(() => ({}))).status()).toMatchObject({ enabled: false, detail: 'model invocation logging is not enabled in this region' });
    const r = await new BedrockLoggingConfigInspector('acp-logs', stub(() => ({ loggingConfig: { cloudWatchConfig: {}, videoDataDeliveryEnabled: true } }))).status();
    expect(r).toEqual({ enabled: true, deliveredToAcp: false, contentDelivery: true, simulated: false, detail: 'logs go to no S3 bucket, not s3://acp-logs; prompt or response content is delivered (ACP expects metadata only)' });
    const ok = await new BedrockLoggingConfigInspector('acp-logs', stub(() => ({ loggingConfig: { s3Config: { bucketName: 'acp-logs' } } }))).status();
    expect(ok.detail).toBe('metadata-only logs delivered to s3://acp-logs');
  });
});

describe('SesEmailSender', () => {
  const msg = { sender: 'a@x.org', recipient: 'b@x.org', subject: 'Subject', body: 'Body', idempotencyKey: 'apr_1/act:2' };
  it('omits the configuration set when none is configured and tolerates a missing message id', async () => {
    const client = stub(() => ({}));
    expect(await new SesEmailSender(client).send(msg)).toEqual({ messageId: 'unknown' });
    const input = client.calls[0]!.input;
    expect(input).not.toHaveProperty('ConfigurationSetName');
    expect(input).toMatchObject({ FromEmailAddress: 'a@x.org', Destination: { ToAddresses: ['b@x.org'] }, Content: { Simple: { Subject: { Data: 'Subject', Charset: 'UTF-8' }, Body: { Text: { Data: 'Body', Charset: 'UTF-8' } } } } });
    expect(input.EmailTags).toEqual([{ Name: 'acp-action', Value: 'apr_1_act_2' }]);
  });
  it('maps every definitive rejection to a 422 provider error and rethrows ambiguous failures unchanged', async () => {
    for (const name of ['MailFromDomainNotVerifiedException', 'AccountSuspendedException', 'SendingPausedException', 'BadRequestException', 'NotFoundException', 'AccessDeniedException', 'LimitExceededException', 'TooManyRequestsException']) {
      await expect(new SesEmailSender(stub(() => err(name, 400))).send(msg)).rejects.toMatchObject({ code: 'provider_error', status: 422, message: `SES rejected the message (${name})` });
    }
    const raw = { message: 'no name' };
    await expect(new SesEmailSender({ send: async () => Promise.reject(raw) }).send(msg)).rejects.toBe(raw);
    const timeout = err('TimeoutError');
    await expect(new SesEmailSender(stub(() => timeout)).send(msg)).rejects.toBe(timeout);
  });
});

describe('SqsQueuePublisher', () => {
  it('sends the message JSON with a type attribute', async () => {
    const client = stub(() => ({}));
    await new SqsQueuePublisher({ telemetry: 'https://sqs/t' }, client).publish('telemetry', { type: 'telemetry.event', id: 'e1', payload: { runId: 'r' } });
    expect(client.calls[0]!.input).toEqual({ QueueUrl: 'https://sqs/t', MessageBody: JSON.stringify({ type: 'telemetry.event', id: 'e1', payload: { runId: 'r' } }), MessageAttributes: { type: { DataType: 'String', StringValue: 'telemetry.event' } } });
    await expect(new SqsQueuePublisher({}, client).publish('approvals', { type: 'approval.dispatch', id: 'x', payload: {} })).rejects.toThrow('queue approvals is not configured');
    expect(client.calls).toHaveLength(1);
  });
});

describe('LambdaDeploymentVerifier', () => {
  const fn = 'arn:aws:lambda:us-east-1:111111111111:function:f';
  it('returns undefined for incomplete configurations and keeps the requested ARN when none is returned', async () => {
    for (const Configuration of [undefined, { Role: 'r', Version: '1' }, { CodeSha256: 'h', Version: '1' }, { CodeSha256: 'h', Role: 'r' }]) {
      expect(await new LambdaDeploymentVerifier(stub(() => ({ Configuration }))).observeLambda(fn, '1')).toBeUndefined();
    }
    const client = stub(() => ({ Configuration: { CodeSha256: 'h', Role: 'arn:aws:iam::111111111111:role/r', Version: '7', LastModified: 't' } }));
    expect(await new LambdaDeploymentVerifier(client).observeLambda(fn, '7')).toEqual({ functionArn: fn, version: '7', codeSha256: 'h', roleArn: 'arn:aws:iam::111111111111:role/r', state: undefined, lastModified: 't' });
    expect(client.calls[0]!.input).toEqual({ FunctionName: fn, Qualifier: '7' });
  });
  it('rethrows errors other than not-found', async () => {
    await expect(new LambdaDeploymentVerifier(stub(() => err('AccessDeniedException', 403))).observeLambda(fn, '1')).rejects.toMatchObject({ name: 'AccessDeniedException' });
  });
});

describe('CognitoDirectory', () => {
  it('pages through groups and users, applying defaults for missing attributes', async () => {
    const client = stub((c) => {
      switch (c.constructor.name) {
        case 'AdminListGroupsForUserCommand':
          return c.input.NextToken ? { Groups: [{ GroupName: 'acp-a' }, {}] } : { Groups: [{ GroupName: 'acp-z' }], NextToken: 'g2' };
        case 'ListUsersCommand':
          return c.input.PaginationToken ? { Users: [{ Username: 'u2', Enabled: false }] } : { Users: [{ Username: 'u1', Attributes: [{ Name: 'email', Value: 'u1@x.org' }], UserStatus: 'CONFIRMED' }], PaginationToken: 'p2' };
      }
      return err('Unexpected');
    });
    const users = await new CognitoDirectory('pool', client).listUsers();
    expect(users).toEqual([
      { userId: 'u1', email: 'u1@x.org', enabled: true, status: 'CONFIRMED', groups: ['acp-a', 'acp-z'] },
      { userId: 'u2', email: '', enabled: false, status: 'UNKNOWN', groups: ['acp-a', 'acp-z'] },
    ]);
    expect(client.calls.filter((c) => c.constructor.name === 'ListUsersCommand').map((c) => c.input)).toEqual([
      { UserPoolId: 'pool', PaginationToken: undefined, Limit: 60 },
      { UserPoolId: 'pool', PaginationToken: 'p2', Limit: 60 },
    ]);
  });

  it('tolerates responses without Groups or Users', async () => {
    const client = stub((c) => (c.constructor.name === 'AdminGetUserCommand' ? { Username: 'u', Enabled: false } : {}));
    const d = new CognitoDirectory('pool', client);
    expect(await d.listUsers()).toEqual([]);
    expect(await d.getUser('u')).toEqual({ userId: 'u', email: '', enabled: false, status: 'UNKNOWN', groups: [] });
  });

  it('stops listing at the configured user cap', async () => {
    const client = stub((c) => (c.constructor.name === 'ListUsersCommand' ? { Users: [{ Username: `u-${c.input.PaginationToken ?? 0}` }], PaginationToken: String(Number(c.input.PaginationToken ?? 0) + 1) } : { Groups: [] }));
    expect((await new CognitoDirectory('pool', client, 3).listUsers()).map((u) => u.userId)).toEqual(['u-0', 'u-1', 'u-2']);
  });

  it('rethrows unexpected lookup errors and fails setGroups when the user vanishes', async () => {
    await expect(new CognitoDirectory('pool', stub(() => err('TooManyRequestsException', 400))).getUser('u')).rejects.toMatchObject({ name: 'TooManyRequestsException' });
    const vanishing = stub((c) => (c.constructor.name === 'AdminGetUserCommand' ? err('UserNotFoundException', 400) : c.constructor.name === 'AdminListGroupsForUserCommand' ? { Groups: [{ GroupName: 'acp-ceo' }] } : {}));
    await expect(new CognitoDirectory('pool', vanishing).setGroups('u', ['acp-ceo'])).rejects.toThrow('user not found');
    expect(vanishing.names()).toEqual(['AdminListGroupsForUserCommand', 'AdminGetUserCommand']); // no membership change was needed
  });

  it('invite falls back to FORCE_CHANGE_PASSWORD and sorts groups', async () => {
    const client = stub((c) => (c.constructor.name === 'AdminCreateUserCommand' ? { User: { Username: 'sub-1' } } : {}));
    expect(await new CognitoDirectory('pool', client).invite('new@x.org', ['acp-z', 'acp-a'])).toEqual({ userId: 'sub-1', email: 'new@x.org', enabled: true, status: 'FORCE_CHANGE_PASSWORD', groups: ['acp-a', 'acp-z'] });
    expect(client.calls[0]!.input.UserAttributes).toEqual([
      { Name: 'email', Value: 'new@x.org' },
      { Name: 'email_verified', Value: 'true' },
    ]);
    expect(client.calls.slice(1).map((c) => c.input.GroupName)).toEqual(['acp-z', 'acp-a']);
  });
});
