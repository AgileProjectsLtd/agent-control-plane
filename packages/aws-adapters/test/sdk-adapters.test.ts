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

describe('S3BlobStore.deletePrefix', () => {
  const PREFIX = `workspaces/WS_${'a'.repeat(24)}_1_`;
  /** A versioned bucket: every key has versions and may have delete markers. */
  const bucket = (entries: Array<{ Key: string; VersionId: string; marker?: boolean }>, pageSize = 1000) => {
    let live = [...entries];
    const client = stub((c) => {
      if (c.constructor.name === 'ListObjectVersionsCommand') {
        const page = live.filter((e) => e.Key.startsWith(c.input.Prefix)).slice(0, Math.min(pageSize, c.input.MaxKeys));
        return { Versions: page.filter((e) => !e.marker).map(({ Key, VersionId }) => ({ Key, VersionId })), DeleteMarkers: page.filter((e) => e.marker).map(({ Key, VersionId }) => ({ Key, VersionId })) };
      }
      if (c.constructor.name === 'DeleteObjectsCommand') {
        const gone = new Set((c.input.Delete.Objects as Array<{ Key: string; VersionId: string }>).map((o) => `${o.Key}@${o.VersionId}`));
        live = live.filter((e) => !gone.has(`${e.Key}@${e.VersionId}`));
        return {};
      }
      return err('Unexpected');
    });
    return { client, remaining: () => live };
  };

  it('removes every version and delete marker under the prefix, and nothing else', async () => {
    const other = `workspaces/WS_${'b'.repeat(24)}_1_config/x.md`;
    const b = bucket([
      { Key: `${PREFIX}config/x.md`, VersionId: 'v1' },
      { Key: `${PREFIX}config/x.md`, VersionId: 'v2' },
      { Key: `${PREFIX}config/y.md`, VersionId: 'v1' },
      { Key: `${PREFIX}config/y.md`, VersionId: 'm1', marker: true },
      { Key: other, VersionId: 'v1' },
    ]);
    expect(await new S3BlobStore('b', b.client).deletePrefix(PREFIX)).toBe(4);
    expect(b.remaining()).toEqual([{ Key: other, VersionId: 'v1' }]);
    const del = b.client.calls.find((c) => c.constructor.name === 'DeleteObjectsCommand')!;
    expect(del.input).toMatchObject({ Bucket: 'b', Delete: { Quiet: true } });
    expect(del.input.Delete.Objects).toContainEqual({ Key: `${PREFIX}config/y.md`, VersionId: 'm1' });
    expect(b.client.calls.filter((c) => c.constructor.name === 'ListObjectVersionsCommand').every((c) => c.input.Prefix === PREFIX && c.input.Bucket === 'b')).toBe(true);
    // Nothing left: a second call lists once and deletes nothing.
    expect(await new S3BlobStore('b', b.client).deletePrefix(PREFIX)).toBe(0);
  });

  it('keeps going page by page until the prefix is empty', async () => {
    const b = bucket(Array.from({ length: 7 }, (_, n) => ({ Key: `${PREFIX}k${n}`, VersionId: 'v1' })), 3);
    expect(await new S3BlobStore('b', b.client).deletePrefix(PREFIX)).toBe(7);
    expect(b.client.names().filter((n) => n === 'DeleteObjectsCommand')).toHaveLength(3);
    expect(b.remaining()).toEqual([]);
  });

  it('never deletes a key outside the prefix, even if the listing returns one', async () => {
    const client = stub((c) => (c.constructor.name === 'ListObjectVersionsCommand' ? { Versions: [{ Key: 'config/shared.md', VersionId: 'v1' }, { VersionId: 'v2' }] } : err('Unexpected')));
    expect(await new S3BlobStore('b', client).deletePrefix(PREFIX)).toBe(0);
    expect(client.names()).toEqual(['ListObjectVersionsCommand']);
  });

  it('refuses empty, short or malformed prefixes before calling S3', async () => {
    const client = stub(() => ({}));
    for (const prefix of ['', 'w', 'config/', 'workspaces/../x', '/workspaces/abc', 'work spaces/abc']) await expect(new S3BlobStore('b', client).deletePrefix(prefix)).rejects.toThrow('refusing to delete: invalid prefix');
    expect(client.calls).toHaveLength(0);
  });

  it('fails on partial deletes and fails closed on server errors', async () => {
    const partial = stub((c) => (c.constructor.name === 'ListObjectVersionsCommand' ? { Versions: [{ Key: `${PREFIX}a`, VersionId: 'v1' }] } : { Errors: [{ Key: `${PREFIX}a`, Code: 'AccessDenied' }] }));
    await expect(new S3BlobStore('b', partial).deletePrefix(PREFIX)).rejects.toThrow(/could not delete 1 object version\(s\), first: AccessDenied/);
    await expect(new S3BlobStore('b', stub(() => err('SlowDown', 503))).deletePrefix(PREFIX)).rejects.toBeInstanceOf(StoreUnavailableError);
    await expect(new S3BlobStore('b', stub(() => err('AccessDenied', 403))).deletePrefix(PREFIX)).rejects.toMatchObject({ name: 'AccessDenied' });
  });
});

describe('CognitoDirectory', () => {
  it('applies safe defaults for missing attributes', async () => {
    const client = stub((c) => (c.constructor.name === 'AdminGetUserCommand' ? { Username: 'u', Enabled: false } : {}));
    expect(await new CognitoDirectory('pool', client).getUser('u')).toEqual({ userId: 'u', email: '', emailVerified: false, enabled: false });
    // Only the literal attribute value "true" counts as verified.
    for (const value of ['True', 'TRUE', '1', 'yes', '']) {
      const odd = stub(() => ({ Username: 'u', UserAttributes: [{ Name: 'email', Value: 'u@example.org' }, { Name: 'email_verified', Value: value }] }));
      expect((await new CognitoDirectory('pool', odd).getUser('u'))!.emailVerified).toBe(false);
    }
  });

  it('rethrows unexpected lookup errors', async () => {
    await expect(new CognitoDirectory('pool', stub(() => err('TooManyRequestsException', 400))).getUser('u')).rejects.toMatchObject({ name: 'TooManyRequestsException' });
  });
});
