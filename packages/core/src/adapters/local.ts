// SPDX-License-Identifier: Apache-2.0
// In-memory adapters for tests and the explicitly labelled local demo.
import type { BlobStore, DirectoryUser, IdentityDirectory } from '../ports';

export class InMemoryBlobStore implements BlobStore {
  readonly objects = new Map<string, string>();
  async putImmutable(key: string, body: string): Promise<void> {
    const existing = this.objects.get(key);
    if (existing !== undefined && existing !== body) throw new Error(`refusing to overwrite immutable object ${key}`);
    this.objects.set(key, body);
  }
  async get(key: string): Promise<string | undefined> {
    return this.objects.get(key);
  }
  async deletePrefix(prefix: string): Promise<number> {
    if (prefix.length === 0) throw new Error('refusing to delete with an empty prefix');
    let n = 0;
    for (const key of [...this.objects.keys()]) if (key.startsWith(prefix) && this.objects.delete(key)) n++;
    return n;
  }
}

/** A stand-in for the sign-in service: the people it knows and whether their address is verified. */
export class InMemoryDirectory implements IdentityDirectory {
  readonly simulated = true;
  readonly users = new Map<string, DirectoryUser>();
  add(userId: string, email: string, emailVerified = true): DirectoryUser {
    const u: DirectoryUser = { userId, email, emailVerified, enabled: true };
    this.users.set(userId, u);
    return u;
  }
  async getUser(userId: string) {
    const u = this.users.get(userId);
    return u ? { ...u } : undefined;
  }
}
