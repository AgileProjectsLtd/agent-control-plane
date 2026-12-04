// SPDX-License-Identifier: Apache-2.0
/* eslint-disable @typescript-eslint/no-explicit-any -- SDK response shapes are read defensively */
// Cognito user pool as the sign-in service's record of a person. Read-only: people sign themselves up, and
// which workspaces they belong to is the product's own data, not Cognito groups.
import { AdminGetUserCommand, CognitoIdentityProviderClient } from '@aws-sdk/client-cognito-identity-provider';
import type { DirectoryUser, IdentityDirectory } from '@acp/core';

export interface CognitoClientLike {
  send(command: object): Promise<Record<string, any>>;
}

const attr = (attrs: Array<{ Name?: string; Value?: string }> | undefined, name: string) => attrs?.find((a) => a.Name === name)?.Value;

export class CognitoDirectory implements IdentityDirectory {
  readonly simulated = false;
  private readonly client: CognitoClientLike;
  constructor(private readonly userPoolId: string, client?: CognitoClientLike) {
    this.client = client ?? (new CognitoIdentityProviderClient({}) as unknown as CognitoClientLike);
  }

  async getUser(userId: string): Promise<DirectoryUser | undefined> {
    try {
      const out = await this.client.send(new AdminGetUserCommand({ UserPoolId: this.userPoolId, Username: userId }));
      return {
        userId: out.Username,
        email: attr(out.UserAttributes, 'email') ?? '',
        // Only the pool's own statement counts; a missing attribute is "not verified".
        emailVerified: attr(out.UserAttributes, 'email_verified') === 'true',
        enabled: out.Enabled !== false,
      };
    } catch (e) {
      if ((e as { name?: string }).name === 'UserNotFoundException') return undefined;
      throw e;
    }
  }
}
