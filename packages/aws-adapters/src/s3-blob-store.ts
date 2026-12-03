// SPDX-License-Identifier: Apache-2.0
// Immutable configuration content in a private, versioned S3 bucket. Writes are
// conditional (If-None-Match: *): an existing key is never overwritten.
import { GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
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
}

/** Reads one object as bytes (Bedrock invocation log objects are gzipped JSON lines). */
export async function readS3Object(bucket: string, key: string, client: S3ClientLike = new S3Client({}) as unknown as S3ClientLike): Promise<Uint8Array> {
  const out = (await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }))) as { Body?: { transformToByteArray(): Promise<Uint8Array> } };
  if (!out.Body) return new Uint8Array();
  return out.Body.transformToByteArray();
}
