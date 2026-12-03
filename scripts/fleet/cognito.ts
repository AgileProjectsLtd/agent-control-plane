// SPDX-License-Identifier: Apache-2.0
// Fleet test users in the installation's Cognito user pool (email username, TOTP MFA required): create with a
// suppressed invitation, permanent random password, enrol TOTP, and sign in through the automation app client
// (ADMIN_USER_PASSWORD_AUTH only). The ACP userId is the Cognito username (a UUID).
import { randomBytes, randomInt } from 'node:crypto';
import {
  AdminAddUserToGroupCommand,
  AdminCreateUserCommand,
  AdminInitiateAuthCommand,
  AdminRespondToAuthChallengeCommand,
  AdminSetUserPasswordCommand,
  AssociateSoftwareTokenCommand,
  ListUsersCommand,
  VerifySoftwareTokenCommand,
} from '@aws-sdk/client-cognito-identity-provider';
import type { Sendable } from '../lib/aws';
import { CliError } from '../lib/io';
import { TotpGenerator } from './totp';
import type { FleetUser } from './state';

export const userEmail = (role: string, installation: string) => `${role}+${installation}@example.com`;

/** 32 characters with every character class Cognito's default password policy may require. */
export function strongPassword(): string {
  const sets = ['ABCDEFGHJKLMNPQRSTUVWXYZ', 'abcdefghijkmnopqrstuvwxyz', '23456789', '!#%+-=@^_'];
  const chars = sets.map((s) => s[randomInt(s.length)]!);
  const all = sets.join('');
  for (const b of randomBytes(28)) chars.push(all[b % all.length]!);
  for (let i = chars.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [chars[i], chars[j]] = [chars[j]!, chars[i]!];
  }
  return chars.join('');
}

export async function findUserByEmail(cognito: Sendable, poolId: string, email: string): Promise<string | undefined> {
  const r = await cognito.send(new ListUsersCommand({ UserPoolId: poolId, Filter: `email = "${email.replace(/"/g, '')}"`, Limit: 2 }));
  return r.Users?.[0]?.Username;
}

/** Creates (or finds) the user, sets a permanent password and group membership. */
export async function ensureUser(cognito: Sendable, poolId: string, u: { email: string; groups: string[]; password: string }): Promise<string> {
  let userId: string | undefined;
  try {
    const r = await cognito.send(
      new AdminCreateUserCommand({ UserPoolId: poolId, Username: u.email, MessageAction: 'SUPPRESS', UserAttributes: [{ Name: 'email', Value: u.email }, { Name: 'email_verified', Value: 'true' }] }),
    );
    userId = r.User?.Username;
  } catch (e) {
    if ((e as Error).name !== 'UsernameExistsException') throw e;
    userId = await findUserByEmail(cognito, poolId, u.email);
  }
  if (!userId) throw new CliError(`could not create or find Cognito user ${u.email}`);
  await cognito.send(new AdminSetUserPasswordCommand({ UserPoolId: poolId, Username: userId, Password: u.password, Permanent: true }));
  for (const g of u.groups) await cognito.send(new AdminAddUserToGroupCommand({ UserPoolId: poolId, Username: userId, GroupName: g }));
  return userId;
}

export interface Tokens {
  accessToken: string;
  expiresAt: number;
}

const tokensFrom = (r: { AuthenticationResult?: { AccessToken?: string; ExpiresIn?: number } }, now: number): Tokens => {
  const t = r.AuthenticationResult;
  if (!t?.AccessToken) throw new CliError('Cognito sign-in returned no access token');
  return { accessToken: t.AccessToken, expiresAt: now + (t.ExpiresIn ?? 3600) * 1000 };
};

/**
 * Signs a fleet user in. First sign-in enrols TOTP (MFA_SETUP → AssociateSoftwareToken → VerifySoftwareToken) and
 * stores the secret on `user`; later sign-ins answer SOFTWARE_TOKEN_MFA.
 */
export async function signIn(cognito: Sendable, poolId: string, clientId: string, user: FleetUser, totp: (secret: string) => TotpGenerator, now: () => number = Date.now): Promise<Tokens> {
  const start = await cognito.send(new AdminInitiateAuthCommand({ UserPoolId: poolId, ClientId: clientId, AuthFlow: 'ADMIN_USER_PASSWORD_AUTH', AuthParameters: { USERNAME: user.userId, PASSWORD: user.password } }));
  if (start.AuthenticationResult) return tokensFrom(start, now());
  if (start.ChallengeName === 'MFA_SETUP') {
    const assoc = await cognito.send(new AssociateSoftwareTokenCommand({ Session: start.Session }));
    if (!assoc.SecretCode) throw new CliError('Cognito returned no TOTP secret');
    user.totpSecret = assoc.SecretCode;
    const verified = await cognito.send(new VerifySoftwareTokenCommand({ Session: assoc.Session, UserCode: await totp(assoc.SecretCode).next(), FriendlyDeviceName: 'acp-fleet' }));
    if (verified.Status !== 'SUCCESS') throw new CliError(`TOTP enrolment failed for ${user.email}`);
    const done = await cognito.send(new AdminRespondToAuthChallengeCommand({ UserPoolId: poolId, ClientId: clientId, ChallengeName: 'MFA_SETUP', Session: verified.Session, ChallengeResponses: { USERNAME: user.userId } }));
    return tokensFrom(done, now());
  }
  if (start.ChallengeName === 'SOFTWARE_TOKEN_MFA') {
    if (!user.totpSecret) throw new CliError(`${user.email} has MFA enrolled but no TOTP secret in the fleet state; delete the user in Cognito and re-run up`);
    const done = await cognito.send(
      new AdminRespondToAuthChallengeCommand({ UserPoolId: poolId, ClientId: clientId, ChallengeName: 'SOFTWARE_TOKEN_MFA', Session: start.Session, ChallengeResponses: { USERNAME: user.userId, SOFTWARE_TOKEN_MFA_CODE: await totp(user.totpSecret).next() } }),
    );
    return tokensFrom(done, now());
  }
  throw new CliError(`unexpected Cognito challenge ${start.ChallengeName ?? 'none'} for ${user.email}`);
}

/** Caches one access token per user and one TOTP generator per secret (never reuses a code in a 30-second step). */
export class SessionPool {
  private readonly tokens = new Map<string, Tokens>();
  private readonly generators = new Map<string, TotpGenerator>();
  constructor(
    private readonly cognito: Sendable,
    private readonly poolId: string,
    private readonly clientId: string,
    private readonly onEnrol: () => void = () => undefined,
    private readonly now: () => number = Date.now,
  ) {}

  private generator = (secret: string) => {
    let g = this.generators.get(secret);
    if (!g) this.generators.set(secret, (g = new TotpGenerator(secret, this.now)));
    return g;
  };

  async token(user: FleetUser, force = false): Promise<string> {
    const cached = this.tokens.get(user.userId);
    if (!force && cached && cached.expiresAt - this.now() > 5 * 60_000) return cached.accessToken;
    const hadSecret = Boolean(user.totpSecret);
    let t: Tokens;
    try {
      t = await signIn(this.cognito, this.poolId, this.clientId, user, this.generator, this.now);
    } finally {
      // Persist a newly issued TOTP secret even if a later step failed: the device may already be enrolled.
      if (!hadSecret && user.totpSecret) this.onEnrol();
    }
    this.tokens.set(user.userId, t);
    return t.accessToken;
  }
}
