// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { CognitoDirectory, S3BlobStore, claimsFromAuthorizer, installationFromEnv, parseFunctionArn, parseGroups, toHttpRequest } from '../src/index';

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
  it('invites by email without resend and manages groups', async () => {
    const groups = new Map<string, string[]>([['u-1', ['acp-ceo']]]);
    const client = stub((c) => {
      switch (c.constructor.name) {
        case 'AdminCreateUserCommand':
          expect(c.input.MessageAction).toBeUndefined();
          expect(c.input.DesiredDeliveryMediums).toEqual(['EMAIL']);
          groups.set('u-2', []);
          return { User: { Username: 'u-2', UserStatus: 'FORCE_CHANGE_PASSWORD' } };
        case 'AdminAddUserToGroupCommand':
          groups.get(c.input.Username)!.push(c.input.GroupName);
          return {};
        case 'AdminRemoveUserFromGroupCommand':
          groups.set(c.input.Username, groups.get(c.input.Username)!.filter((g) => g !== c.input.GroupName));
          return {};
        case 'AdminListGroupsForUserCommand':
          return { Groups: (groups.get(c.input.Username) ?? []).map((GroupName) => ({ GroupName })) };
        case 'AdminGetUserCommand':
          return groups.has(c.input.Username) ? { Username: c.input.Username, Enabled: true, UserStatus: 'CONFIRMED', UserAttributes: [{ Name: 'email', Value: 'x@y.org' }] } : err('UserNotFoundException', 400);
        case 'ListUsersCommand':
          return { Users: [...groups.keys()].map((Username) => ({ Username, Enabled: true, Attributes: [{ Name: 'email', Value: `${Username}@y.org` }] })) };
      }
      return err('Unexpected');
    });
    const d = new CognitoDirectory('pool', client);
    const u = await d.invite('new@y.org', ['acp-compliance']);
    expect(u).toMatchObject({ userId: 'u-2', groups: ['acp-compliance'] });
    expect((await d.setGroups('u-1', ['acp-cfo'])).groups).toEqual(['acp-cfo']);
    expect(await d.getUser('nobody')).toBeUndefined();
    expect((await d.listUsers()).length).toBe(2);
  });
});

describe('Lambda HTTP adapter', () => {
  const base = { rawPath: '/api/v1/me', requestContext: { requestId: 'r1', stage: '$default', http: { method: 'GET', path: '/api/v1/me' } } };
  it('parses Cognito group claim formats', () => {
    expect(parseGroups('[acp-cto acp-cfo]')).toEqual(['acp-cto', 'acp-cfo']);
    expect(parseGroups(['acp-cto'])).toEqual(['acp-cto']);
    expect(parseGroups('acp-cto')).toEqual(['acp-cto']);
    expect(parseGroups(undefined)).toEqual([]);
    expect(claimsFromAuthorizer({ sub: 's', username: 'u', token_use: 'access', exp: '1900000000', 'cognito:groups': '[a b]' })).toMatchObject({ username: 'u', exp: 1900000000, groups: ['a', 'b'] });
  });
  it('takes identity only from the JWT authorizer context, never from headers or an IAM caller', () => {
    const forged = toHttpRequest({ ...base, headers: { 'x-acp-dev-user': 'admin', 'x-acp-agent-id': 'invoice-review', 'x-amzn-oidc-identity': 'admin' } });
    expect(forged.claims).toBeUndefined();
    const iam = toHttpRequest({ ...base, requestContext: { ...base.requestContext, authorizer: { iam: { userArn: 'arn:aws:sts::111111111111:assumed-role/some-role/session-1' } } as never } });
    expect(iam.claims).toBeUndefined();
    expect(Object.keys(iam).sort()).toEqual(['headers', 'method', 'path', 'query', 'rawBody', 'requestId']);
    const jwt = toHttpRequest({ ...base, requestContext: { ...base.requestContext, authorizer: { jwt: { claims: { sub: 's-1', username: 'alice', token_use: 'access', 'cognito:groups': '[acp-cto]' } } } } });
    expect(jwt.claims).toMatchObject({ sub: 's-1', username: 'alice', groups: ['acp-cto'] });
  });
  it('decodes base64 bodies and strips named stages', () => {
    const r = toHttpRequest({ ...base, rawPath: '/v1stage/api/v1/me', body: Buffer.from('{"a":1}').toString('base64'), isBase64Encoded: true, requestContext: { ...base.requestContext, stage: 'v1stage' } });
    expect(r.path).toBe('/api/v1/me');
    expect(r.rawBody).toBe('{"a":1}');
  });
  it('derives installation info from the function ARN', () => {
    expect(parseFunctionArn('arn:aws-us-gov:lambda:us-gov-west-1:123456789012:function:f')).toEqual({ partition: 'aws-us-gov', region: 'us-gov-west-1', accountId: '123456789012' });
    const i = installationFromEnv({ ACP_INSTALLATION_NAME: 'acp', ACP_TABLE_PREFIX: 'acp-acp-' }, 'arn:aws:lambda:eu-west-1:123456789012:function:f');
    expect(i).toMatchObject({ accountId: '123456789012', region: 'eu-west-1', local: false, tablePrefix: 'acp-acp-' });
    expect(() => installationFromEnv({})).toThrow(/ACP_INSTALLATION_NAME/);
  });
});
