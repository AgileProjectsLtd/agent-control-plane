// SPDX-License-Identifier: Apache-2.0
// Branch coverage for the thin AWS SDK adapters, using injected fake clients (no network access).
import { describe, expect, it } from 'vitest';
import { StoreUnavailableError } from '@acp/core';
import { CognitoDirectory, S3BlobStore } from '../src/index';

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
    expect(() => new CognitoDirectory('pool')).not.toThrow();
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
