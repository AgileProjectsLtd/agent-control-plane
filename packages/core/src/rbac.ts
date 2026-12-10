// SPDX-License-Identifier: Apache-2.0
// Who is asking and what they may do. Roles are fixed in code (ROLE_DEFINITIONS); a workspace assigns them to
// people. Some permissions are held only for use cases the person is the named owner of.
import { ROLE_DEFINITIONS, type BuiltinRole, type Permission } from '@acp/contracts';
import { notFound, forbidden, unauthenticated } from './errors';

export interface RoleGrant {
  role: BuiltinRole;
  permissions: Set<Permission>;
  /** True when these permissions apply only to use cases the person owns. */
  ownedOnly: boolean;
}

export interface HumanPrincipal {
  kind: 'human';
  userId: string;
  /** Verified email address, lower case. Owner-scoped permissions match on it. */
  email?: string;
  roles: BuiltinRole[];
  grants: RoleGrant[];
  /** Every permission held in any scope (route-level check). */
  permissions: Set<Permission>;
}

/** Verified claims from the Cognito access token (validated by API Gateway + re-checked here). */
export interface VerifiedClaims {
  sub: string;
  username?: string;
  email?: string;
  token_use?: string;
  client_id?: string;
  iss?: string;
  exp?: number;
}

export interface ClaimsExpectation {
  issuer?: string;
  /** App client ID(s) whose access tokens are accepted (the console client, plus the optional automation client). */
  clientId?: string | string[];
  now: Date;
}

/** Re-validates access token claims at the application boundary. */
export function checkClaims(claims: VerifiedClaims, expect: ClaimsExpectation): void {
  if (!claims.sub) throw unauthenticated('missing subject');
  if (claims.token_use !== 'access') throw unauthenticated('access token required');
  const clientIds = [expect.clientId ?? []].flat().filter((c) => c);
  if (clientIds.length > 0 && !clientIds.includes(claims.client_id ?? '')) throw unauthenticated('token issued for another client');
  if (expect.issuer && claims.iss !== expect.issuer) throw unauthenticated('unexpected token issuer');
  if (claims.exp !== undefined && claims.exp * 1000 <= expect.now.getTime()) throw unauthenticated('token expired');
}

/** The stable identifier of the signed-in person. */
export const userIdOf = (claims: VerifiedClaims): string => claims.username ?? claims.sub;

export function principalFor(user: { userId: string; email?: string }, roles: readonly BuiltinRole[]): HumanPrincipal {
  const grants: RoleGrant[] = [];
  for (const role of new Set(roles)) {
    const def = ROLE_DEFINITIONS[role];
    if (!def) continue;
    grants.push({ role, permissions: new Set(def.permissions), ownedOnly: false });
    if (def.ownedPermissions?.length) grants.push({ role, permissions: new Set(def.ownedPermissions), ownedOnly: true });
  }
  const permissions = new Set<Permission>();
  grants.forEach((g) => g.permissions.forEach((p) => permissions.add(p)));
  return { kind: 'human', userId: user.userId, email: user.email?.toLowerCase(), roles: [...new Set(grants.map((g) => g.role))], grants, permissions };
}

/** Something a person can own: a use case, by its owner's email address. */
export interface OwnedResource {
  ownerEmail?: string;
}

const owns = (p: HumanPrincipal, r: OwnedResource): boolean => Boolean(p.email && r.ownerEmail && r.ownerEmail.toLowerCase() === p.email);

/**
 * True when a role grant gives `permission` over the resource. Without a resource it answers the route-level
 * question "is this permission held in any scope?" (owner-scoped grants included); object-level checks must
 * then pass the resource.
 */
export function can(p: HumanPrincipal, permission: Permission, resource?: OwnedResource): boolean {
  return p.grants.some((g) => g.permissions.has(permission) && (!resource || !g.ownedOnly || owns(p, resource)));
}

export function require(p: HumanPrincipal, permission: Permission, resource?: OwnedResource): void {
  if (!can(p, permission, resource)) throw forbidden(`missing permission ${permission}`);
}

/** Like `require`, for objects whose existence should not be revealed to people who cannot read them. */
export function requireOrNotFound(p: HumanPrincipal, permission: Permission, resource: OwnedResource, what = 'resource'): void {
  if (!can(p, permission, resource)) throw notFound(what);
}

export const hasRole = (p: HumanPrincipal, role: BuiltinRole): boolean => p.roles.includes(role);
