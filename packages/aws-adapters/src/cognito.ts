// SPDX-License-Identifier: Apache-2.0
/* eslint-disable @typescript-eslint/no-explicit-any -- SDK response shapes are read defensively */
// Cognito user pool as the sign-in service's record of a person. Nobody can make their own account (self sign-up
// is off): one is made here when an administrator invites someone, and Cognito emails them a temporary password.
// Which roles a person holds is the product's own data, not Cognito groups.
import { AdminCreateUserCommand, AdminGetUserCommand, CognitoIdentityProviderClient } from '@aws-sdk/client-cognito-identity-provider';
import { CONSOLE_ADDRESS_METADATA, safeConsoleAddress } from '@acp/contracts';
import type { AccountOutcome, DirectoryUser, IdentityDirectory } from '@acp/core';

export interface CognitoClientLike {
  send(command: object): Promise<Record<string, any>>;
}

const attr = (attrs: Array<{ Name?: string; Value?: string }> | undefined, name: string) => attrs?.find((a) => a.Name === name)?.Value;
const named = (e: unknown, name: string) => (e as { name?: string }).name === name;

export class CognitoDirectory implements IdentityDirectory {
  readonly simulated = false;
  private readonly client: CognitoClientLike;
  private readonly consoleAddress: string | undefined;
  /** `consoleAddress`: where the console is, so that the invitation Cognito sends can link to it. */
  constructor(private readonly userPoolId: string, client?: CognitoClientLike, consoleAddress?: string) {
    this.client = client ?? (new CognitoIdentityProviderClient({}) as unknown as CognitoClientLike);
    this.consoleAddress = safeConsoleAddress(consoleAddress);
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
      if (named(e, 'UserNotFoundException')) return undefined;
      throw e;
    }
  }

  /**
   * Makes the account for an invited address. Cognito sends the email, with a temporary password that must be
   * changed at first sign-in; receiving it is what proves the address, so the address is marked verified.
   * An account nobody has signed in to yet is sent a fresh temporary password; one in use is left alone.
   */
  async ensureAccount(email: string): Promise<AccountOutcome> {
    const create = (resend: boolean) =>
      this.client.send(
        new AdminCreateUserCommand({
          UserPoolId: this.userPoolId,
          Username: email,
          DesiredDeliveryMediums: ['EMAIL'],
          // Handed by Cognito to the function that writes the invitation, which makes a "Sign in" button of it.
          ...(this.consoleAddress ? { ClientMetadata: { [CONSOLE_ADDRESS_METADATA]: this.consoleAddress } } : {}),
          ...(resend
            ? { MessageAction: 'RESEND' }
            : {
                UserAttributes: [
                  { Name: 'email', Value: email },
                  { Name: 'email_verified', Value: 'true' },
                ],
              }),
        }),
      );
    try {
      await create(false);
      return 'created';
    } catch (e) {
      if (!named(e, 'UsernameExistsException')) throw e;
    }
    // The pool signs people in by email address, so the address finds the account.
    const existing = await this.client.send(new AdminGetUserCommand({ UserPoolId: this.userPoolId, Username: email }));
    if (existing.UserStatus !== 'FORCE_CHANGE_PASSWORD') return 'exists';
    await create(true);
    return 'resent';
  }
}
