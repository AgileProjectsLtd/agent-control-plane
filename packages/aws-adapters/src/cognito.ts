// SPDX-License-Identifier: Apache-2.0
/* eslint-disable @typescript-eslint/no-explicit-any -- SDK response shapes are read defensively */
// Cognito user pool directory: administrator invitation only (no self-registration).
import {
  AdminAddUserToGroupCommand,
  AdminCreateUserCommand,
  AdminGetUserCommand,
  AdminListGroupsForUserCommand,
  AdminRemoveUserFromGroupCommand,
  CognitoIdentityProviderClient,
  ListUsersCommand,
} from '@aws-sdk/client-cognito-identity-provider';
import type { DirectoryUser, IdentityDirectory } from '@acp/core';

export interface CognitoClientLike {
  send(command: object): Promise<Record<string, any>>;
}

const attr = (attrs: Array<{ Name?: string; Value?: string }> | undefined, name: string) => attrs?.find((a) => a.Name === name)?.Value;

export class CognitoDirectory implements IdentityDirectory {
  readonly simulated = false;
  private readonly client: CognitoClientLike;
  constructor(private readonly userPoolId: string, client?: CognitoClientLike, private readonly maxUsers = 2000) {
    this.client = client ?? (new CognitoIdentityProviderClient({}) as unknown as CognitoClientLike);
  }

  private async groupsFor(username: string): Promise<string[]> {
    const groups: string[] = [];
    let token: string | undefined;
    do {
      const out = await this.client.send(new AdminListGroupsForUserCommand({ UserPoolId: this.userPoolId, Username: username, NextToken: token, Limit: 60 }));
      for (const g of out.Groups ?? []) if (g.GroupName) groups.push(g.GroupName);
      token = out.NextToken;
    } while (token);
    return groups.sort();
  }

  async getUser(userId: string): Promise<DirectoryUser | undefined> {
    try {
      const out = await this.client.send(new AdminGetUserCommand({ UserPoolId: this.userPoolId, Username: userId }));
      return { userId: out.Username, email: attr(out.UserAttributes, 'email') ?? '', enabled: out.Enabled !== false, status: String(out.UserStatus ?? 'UNKNOWN'), groups: await this.groupsFor(out.Username) };
    } catch (e) {
      if ((e as { name?: string }).name === 'UserNotFoundException') return undefined;
      throw e;
    }
  }

  async listUsers(): Promise<DirectoryUser[]> {
    const users: DirectoryUser[] = [];
    let token: string | undefined;
    do {
      const out = await this.client.send(new ListUsersCommand({ UserPoolId: this.userPoolId, PaginationToken: token, Limit: 60 }));
      for (const u of out.Users ?? []) {
        users.push({ userId: u.Username, email: attr(u.Attributes, 'email') ?? '', enabled: u.Enabled !== false, status: String(u.UserStatus ?? 'UNKNOWN'), groups: await this.groupsFor(u.Username) });
      }
      token = out.PaginationToken;
    } while (token && users.length < this.maxUsers);
    return users;
  }

  async invite(email: string, groups: string[]): Promise<DirectoryUser> {
    const out = await this.client.send(
      new AdminCreateUserCommand({
        UserPoolId: this.userPoolId,
        Username: email,
        UserAttributes: [
          { Name: 'email', Value: email },
          { Name: 'email_verified', Value: 'true' },
        ],
        DesiredDeliveryMediums: ['EMAIL'],
      }),
    );
    const username = out.User?.Username as string;
    for (const g of groups) await this.client.send(new AdminAddUserToGroupCommand({ UserPoolId: this.userPoolId, Username: username, GroupName: g }));
    return { userId: username, email, enabled: true, status: String(out.User?.UserStatus ?? 'FORCE_CHANGE_PASSWORD'), groups: [...groups].sort() };
  }

  async setGroups(userId: string, groups: string[]): Promise<DirectoryUser> {
    const current = await this.groupsFor(userId);
    for (const g of groups) if (!current.includes(g)) await this.client.send(new AdminAddUserToGroupCommand({ UserPoolId: this.userPoolId, Username: userId, GroupName: g }));
    for (const g of current) if (!groups.includes(g)) await this.client.send(new AdminRemoveUserFromGroupCommand({ UserPoolId: this.userPoolId, Username: userId, GroupName: g }));
    const u = await this.getUser(userId);
    if (!u) throw new Error('user not found');
    return u;
  }
}
