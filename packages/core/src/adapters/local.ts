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
}

export class InMemoryDirectory implements IdentityDirectory {
  readonly simulated = true;
  readonly users = new Map<string, DirectoryUser>();
  add(userId: string, email: string, groups: string[]) {
    const u = { userId, email, enabled: true, status: 'CONFIRMED', groups };
    this.users.set(userId, u);
    return u;
  }
  async getUser(userId: string) {
    return this.users.get(userId);
  }
  async listUsers() {
    return [...this.users.values()];
  }
  async invite(email: string, groups: string[]) {
    const userId = `user-${this.users.size + 1}`;
    const u = { userId, email, enabled: true, status: 'FORCE_CHANGE_PASSWORD', groups };
    this.users.set(userId, u);
    return u;
  }
  async setGroups(userId: string, groups: string[]) {
    const u = this.users.get(userId);
    if (!u) throw new Error('user not found');
    u.groups = [...groups];
    return u;
  }
}
