// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { CognitoDirectory, S3BlobStore, claimsFromAuthorizer, installationFromEnv, parseFunctionArn, toHttpRequest } from '../src/index';

type Cmd = { constructor: { name: string }; input: Record<string, any> };
const stub = (fn: (c: Cmd) => unknown) => {
  const calls: Cmd[] = [];
  return {
    calls,
    send: async (c: object) => {
      calls.push(c as Cmd);
      const r = fn(c as Cmd);
      if (r instanceof Error) throw r;
      return (await r) as Record<string, unknown>;
    },
  };
};
const err = (name: string, status?: number) => Object.assign(new Error(name), { name, $metadata: { httpStatusCode: status } });

describe('S3BlobStore', () => {
  it('writes conditionally and accepts identical existing content only', async () => {
    const objects = new Map<string, string>();
    const client = stub((c) => {
      if (c.constructor.name === 'PutObjectCommand') {
        expect(c.input.IfNoneMatch).toBe('*');
        if (objects.has(c.input.Key)) return err('PreconditionFailed', 412);
        objects.set(c.input.Key, c.input.Body);
        return {};
      }
      const v = objects.get(c.input.Key);
      return v === undefined ? err('NoSuchKey', 404) : { Body: { transformToString: async () => v } };
    });
    const s = new S3BlobStore('bucket', client);
    await s.putImmutable('config/a/1.md', 'one', 'text/markdown');
    await s.putImmutable('config/a/1.md', 'one', 'text/markdown');
    await expect(s.putImmutable('config/a/1.md', 'two', 'text/markdown')).rejects.toThrow(/refusing to overwrite/);
    expect(await s.get('config/a/1.md')).toBe('one');
    expect(await s.get('missing')).toBeUndefined();
    await expect(s.putImmutable('../escape', 'x', 'text/plain')).rejects.toThrow(/invalid object key/);
  });
});

describe('Cognito directory', () => {
  it('reads a person and whether their address is verified, and nothing else', async () => {
    const users: Record<string, Record<string, unknown>> = {
      'u-1': { Username: 'u-1', Enabled: true, UserStatus: 'CONFIRMED', UserAttributes: [{ Name: 'email', Value: 'x@example.org' }, { Name: 'email_verified', Value: 'true' }] },
      'u-2': { Username: 'u-2', Enabled: true, UserStatus: 'UNCONFIRMED', UserAttributes: [{ Name: 'email', Value: 'y@example.org' }, { Name: 'email_verified', Value: 'false' }] },
    };
    const client = stub((c) => (c.constructor.name === 'AdminGetUserCommand' ? (users[c.input.Username] ?? err('UserNotFoundException', 400)) : err('Unexpected')));
    const d = new CognitoDirectory('pool', client);
    expect(d.simulated).toBe(false);
    expect(await d.getUser('u-1')).toEqual({ userId: 'u-1', email: 'x@example.org', emailVerified: true, enabled: true });
    expect(await d.getUser('u-2')).toMatchObject({ emailVerified: false });
    expect(await d.getUser('nobody')).toBeUndefined();
    expect(client.calls.map((c) => [c.constructor.name, c.input])).toEqual([
      ['AdminGetUserCommand', { UserPoolId: 'pool', Username: 'u-1' }],
      ['AdminGetUserCommand', { UserPoolId: 'pool', Username: 'u-2' }],
      ['AdminGetUserCommand', { UserPoolId: 'pool', Username: 'nobody' }],
    ]);
    // Looking a person up and making an invited person's account are all it can do: nothing lists, changes or removes people.
    expect(Object.getOwnPropertyNames(CognitoDirectory.prototype).sort()).toEqual(['constructor', 'ensureAccount', 'getUser']);
  });

  it('makes an account for an invited address, and Cognito (not the product) emails the temporary password', async () => {
    const status: Record<string, string> = { 'waiting@example.org': 'FORCE_CHANGE_PASSWORD', 'active@example.org': 'CONFIRMED' };
    const client = stub((c) => {
      const { Username, MessageAction } = c.input as { Username: string; MessageAction?: string };
      if (c.constructor.name === 'AdminGetUserCommand') return { Username: 'sub-1', UserStatus: status[Username] };
      if (c.constructor.name !== 'AdminCreateUserCommand') return err('Unexpected');
      if (Username === 'down@example.org') return err('TooManyRequestsException', 400);
      return status[Username] && MessageAction !== 'RESEND' ? err('UsernameExistsException', 400) : { User: { Username: 'sub-1' } };
    });
    const d = new CognitoDirectory('pool', client);
    expect(await d.ensureAccount('new@example.org')).toBe('created');
    // Receiving the email is what proves the address, so the account is created with it marked verified. No password is set here.
    expect(client.calls.map((c) => [c.constructor.name, c.input])).toEqual([
      ['AdminCreateUserCommand', { UserPoolId: 'pool', Username: 'new@example.org', DesiredDeliveryMediums: ['EMAIL'], UserAttributes: [{ Name: 'email', Value: 'new@example.org' }, { Name: 'email_verified', Value: 'true' }] }],
    ]);
    expect(JSON.stringify(client.calls)).not.toMatch(/TemporaryPassword|SUPPRESS/);

    // Someone who has not signed in yet is sent a fresh temporary password; someone who has is left alone.
    client.calls.length = 0;
    expect(await d.ensureAccount('waiting@example.org')).toBe('resent');
    expect(client.calls.map((c) => [c.constructor.name, (c.input as { MessageAction?: string }).MessageAction])).toEqual([['AdminCreateUserCommand', undefined], ['AdminGetUserCommand', undefined], ['AdminCreateUserCommand', 'RESEND']]);
    client.calls.length = 0;
    expect(await d.ensureAccount('active@example.org')).toBe('exists');
    expect(client.calls.map((c) => c.constructor.name)).toEqual(['AdminCreateUserCommand', 'AdminGetUserCommand']);
    await expect(d.ensureAccount('down@example.org')).rejects.toMatchObject({ name: 'TooManyRequestsException' });
  });

  it('tells Cognito where the console is, for the invitation\'s button, and only an address fit for a link', async () => {
    const client = stub(() => ({ User: { Username: 'sub-1' } }));
    await new CognitoDirectory('pool', client, 'https://d111111abcdef8.cloudfront.net').ensureAccount('new@example.org');
    expect((client.calls[0]!.input as { ClientMetadata?: unknown }).ClientMetadata).toEqual({ consoleAddress: 'https://d111111abcdef8.cloudfront.net' });
    for (const bad of ['http://register.example.org', 'https://user@register.example.org', 'https://register.example.org/?next=x', 'javascript:alert(1)', '']) {
      client.calls.length = 0;
      await new CognitoDirectory('pool', client, bad).ensureAccount('new@example.org');
      expect(client.calls[0]!.input, bad).not.toHaveProperty('ClientMetadata');
    }
  });
});

describe('Lambda HTTP adapter', () => {
  const base = { rawPath: '/api/v1/me', requestContext: { requestId: 'r1', stage: '$default', http: { method: 'GET', path: '/api/v1/me' } } };
  it('reads who the person is from the token and ignores any group claim', () => {
    const claims = claimsFromAuthorizer({ sub: 's', username: 'u', token_use: 'access', exp: '1900000000', 'cognito:groups': '[acp-administrators]', groups: ['acp-administrators'], roles: ['administrator'] });
    expect(claims).toEqual({ sub: 's', username: 'u', email: undefined, token_use: 'access', client_id: undefined, iss: undefined, exp: 1900000000 });
  });
  it('takes identity only from the JWT authorizer context, never from headers or an IAM caller', () => {
    const forged = toHttpRequest({ ...base, headers: { 'x-acp-dev-user': 'admin', 'x-acp-use-case-id': 'invoice-review', 'x-amzn-oidc-identity': 'admin' } });
    expect(forged.claims).toBeUndefined();
    const iam = toHttpRequest({ ...base, requestContext: { ...base.requestContext, authorizer: { iam: { userArn: 'arn:aws:sts::111111111111:assumed-role/some-role/session-1' } } as never } });
    expect(iam.claims).toBeUndefined();
    expect(Object.keys(iam).sort()).toEqual(['headers', 'method', 'path', 'query', 'rawBody', 'requestId']);
    const jwt = toHttpRequest({ ...base, requestContext: { ...base.requestContext, authorizer: { jwt: { claims: { sub: 's-1', username: 'alice', token_use: 'access', 'cognito:groups': '[acp-cto]' } } } } });
    expect(jwt.claims).toMatchObject({ sub: 's-1', username: 'alice' });
    expect(jwt.claims).not.toHaveProperty('groups');
  });
  it('decodes base64 bodies and strips named stages', () => {
    const r = toHttpRequest({ ...base, rawPath: '/v1stage/api/v1/me', body: Buffer.from('{"a":1}').toString('base64'), isBase64Encoded: true, requestContext: { ...base.requestContext, stage: 'v1stage' } });
    expect(r.path).toBe('/api/v1/me');
    expect(r.rawBody).toBe('{"a":1}');
  });
  it('derives installation info from the function ARN', () => {
    expect(parseFunctionArn('arn:aws-us-gov:lambda:us-gov-west-1:123456789012:function:f')).toEqual({ partition: 'aws-us-gov', region: 'us-gov-west-1', accountId: '123456789012' });
    const i = installationFromEnv({ ACP_INSTALLATION_NAME: 'acp', ACP_TABLE_PREFIX: 'acp-acp-', ACP_ADMIN_EMAIL: 'admin@example.org' }, 'arn:aws:lambda:eu-west-1:123456789012:function:f');
    expect(i).toMatchObject({ accountId: '123456789012', region: 'eu-west-1', local: false, tablePrefix: 'acp-acp-' });
    expect(i.sourceCommit).toBeUndefined();
    expect(installationFromEnv({ ACP_INSTALLATION_NAME: 'acp', ACP_TABLE_PREFIX: 'acp-acp-', ACP_ADMIN_EMAIL: 'admin@example.org', ACP_SOURCE_COMMIT: 'a'.repeat(40) }).sourceCommit).toBe('a'.repeat(40));
    expect(installationFromEnv({ ACP_INSTALLATION_NAME: 'acp', ACP_TABLE_PREFIX: 'acp-acp-', ACP_ADMIN_EMAIL: 'admin@example.org', ACP_SOURCE_COMMIT: 'main' }).sourceCommit).toBeUndefined();
    expect(() => installationFromEnv({})).toThrow(/ACP_INSTALLATION_NAME/);
  });
});
