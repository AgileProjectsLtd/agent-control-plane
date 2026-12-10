// SPDX-License-Identifier: Apache-2.0
// Immutable document content in a private, versioned S3 bucket. Writes are conditional
// (If-None-Match: *): an existing key is never overwritten. The only removal is of a whole
// prefix, every version included, when a workspace is deleted.
import { DeleteObjectsCommand, GetObjectCommand, ListObjectVersionsCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import type { BlobStore } from '@acp/core';
import { StoreUnavailableError } from '@acp/core';

export interface S3ClientLike {
  send(command: object): Promise<Record<string, unknown>>;
}

const KEY_RE = /^[A-Za-z0-9!_.*'()/-]{1,1024}$/;

export class S3BlobStore implements BlobStore {
  private readonly client: S3ClientLike;
  constructor(private readonly bucket: string, client?: S3ClientLike, private readonly kmsKeyId?: string) {
    this.client = client ?? (new S3Client({}) as unknown as S3ClientLike);
  }

  async putImmutable(key: string, body: string, contentType: string): Promise<void> {
    if (!KEY_RE.test(key) || key.includes('..')) throw new Error(`invalid object key ${key}`);
    try {
      await this.client.send(
        new PutObjectCommand({
          Bucket: this.bucket,
          Key: key,
          Body: body,
          ContentType: contentType,
          IfNoneMatch: '*',
          ...(this.kmsKeyId ? { ServerSideEncryption: 'aws:kms', SSEKMSKeyId: this.kmsKeyId } : { ServerSideEncryption: 'AES256' }),
        }),
      );
    } catch (e) {
      const err = e as { name?: string; $metadata?: { httpStatusCode?: number } };
      const status = err.$metadata?.httpStatusCode;
      if (err.name === 'PreconditionFailed' || status === 412 || err.name === 'ConditionalRequestConflict' || status === 409) {
        // Object exists (or a concurrent identical write): accept only identical content.
        const existing = await this.get(key);
        if (existing === body) return;
        throw new Error(`refusing to overwrite immutable object ${key}`, { cause: e });
      }
      if (typeof status === 'number' && status >= 500) throw new StoreUnavailableError(e);
      throw e;
    }
  }

  async get(key: string): Promise<string | undefined> {
    try {
      const out = (await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }))) as { Body?: { transformToString(): Promise<string> } };
      return out.Body ? await out.Body.transformToString() : undefined;
    } catch (e) {
      const err = e as { name?: string; $metadata?: { httpStatusCode?: number } };
      if (err.name === 'NoSuchKey' || err.name === 'NotFound' || err.$metadata?.httpStatusCode === 404) return undefined;
      if ((err.$metadata?.httpStatusCode ?? 0) >= 500) throw new StoreUnavailableError(e);
      throw e;
    }
  }

  /**
   * Permanently removes every version and delete marker under `prefix`. Always lists from the start (what was
   * listed has just been removed), so an interrupted call is simply run again.
   */
  async deletePrefix(prefix: string): Promise<number> {
    if (prefix.length < 8 || !KEY_RE.test(prefix) || prefix.includes('..') || prefix.startsWith('/')) throw new Error('refusing to delete: invalid prefix');
    let deleted = 0;
    for (let round = 0; round < 10_000; round++) {
      let out: { Versions?: Array<{ Key?: string; VersionId?: string }>; DeleteMarkers?: Array<{ Key?: string; VersionId?: string }> };
      try {
        out = await this.client.send(new ListObjectVersionsCommand({ Bucket: this.bucket, Prefix: prefix, MaxKeys: 1000 }));
      } catch (e) {
        if (((e as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode ?? 0) >= 500) throw new StoreUnavailableError(e);
        throw e;
      }
      const objects = [...(out.Versions ?? []), ...(out.DeleteMarkers ?? [])]
        .filter((o): o is { Key: string; VersionId?: string } => typeof o.Key === 'string' && o.Key.startsWith(prefix))
        .map((o) => ({ Key: o.Key, ...(o.VersionId ? { VersionId: o.VersionId } : {}) }));
      if (objects.length === 0) return deleted;
      const res = (await this.client.send(new DeleteObjectsCommand({ Bucket: this.bucket, Delete: { Objects: objects, Quiet: true } }))) as { Errors?: Array<{ Key?: string; Code?: string }> };
      if (res.Errors?.length) throw new Error(`could not delete ${res.Errors.length} object version(s), first: ${res.Errors[0]?.Code ?? 'unknown'}`);
      deleted += objects.length;
    }
    throw new Error('prefix did not empty');
  }
}
