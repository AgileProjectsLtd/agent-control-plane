// SPDX-License-Identifier: Apache-2.0
// Human principals, role resolution from roles.md, and object-level scope checks.
import { ADMIN_GROUP, ADMIN_RECOVERY_PERMISSIONS, type BuiltinRole, type Permission, type RolesDocument } from '@acp/contracts';
import { notFound, forbidden, unauthenticated } from './errors';

export interface RoleGrant {
  role: BuiltinRole;
  permissions: Set<Permission>;
  businessUnits: '*' | Set<string>;
  ownedAgentsOnly: boolean;
}

export interface HumanPrincipal {
  kind: 'human';
  userId: string;
  email?: string;
  groups: string[];
  grants: RoleGrant[];
  roles: BuiltinRole[];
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
  groups: string[];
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

export function resolveHumanPrincipal(claims: VerifiedClaims, roles: RolesDocument): HumanPrincipal {
  const grants: RoleGrant[] = [];
  const roleDefs = new Map(roles.roles.map((r) => [r.id, r]));
  for (const binding of roles.groupBindings) {
    if (!claims.groups.includes(binding.group)) continue;
    for (const roleId of binding.roles) {
      const def = roleDefs.get(roleId);
      if (!def) continue;
      grants.push({
        role: roleId,
        permissions: new Set(def.permissions as Permission[]),
        businessUnits: binding.businessUnits.includes('*') ? '*' : new Set(binding.businessUnits),
        ownedAgentsOnly: def.ownedAgentsOnly === true,
      });
    }
  }
  // Non-removable minimum administrator recovery permissions.
  if (claims.groups.includes(ADMIN_GROUP)) {
    grants.push({ role: 'administrator', permissions: new Set(ADMIN_RECOVERY_PERMISSIONS), businessUnits: '*', ownedAgentsOnly: false });
  }
  const permissions = new Set<Permission>();
  grants.forEach((g) => g.permissions.forEach((p) => permissions.add(p)));
  return {
    kind: 'human',
    userId: claims.username ?? claims.sub,
    email: claims.email,
    groups: claims.groups,
    grants,
    roles: [...new Set(grants.map((g) => g.role))],
    permissions,
  };
}

export interface ScopedResource {
  businessUnitId: string;
  ownerUserIds?: Array<string | undefined>;
}

/**
 * True when any role grant gives `permission` over the resource's scope. Without a resource it
 * answers the route-level question "is this permission held in any scope?" (owner-scoped grants
 * included); object-level checks must then pass the resource.
 */
export function can(p: HumanPrincipal, permission: Permission, resource?: ScopedResource): boolean {
  return p.grants.some((g) => {
    if (!g.permissions.has(permission)) return false;
    if (!resource) return true;
    if (g.businessUnits !== '*' && !g.businessUnits.has(resource.businessUnitId)) return false;
    if (g.ownedAgentsOnly && !(resource.ownerUserIds ?? []).includes(p.userId)) return false;
    return true;
  });
}

export function require(p: HumanPrincipal, permission: Permission, resource?: ScopedResource): void {
  if (!can(p, permission, resource)) {
    // Do not reveal existence of out-of-scope resources.
    throw resource ? notFound('resource') : forbidden(`missing permission ${permission}`);
  }
}

export function hasRole(p: HumanPrincipal, role: BuiltinRole, resource?: ScopedResource): boolean {
  return p.grants.some((g) => g.role === role && (!resource || g.businessUnits === '*' || g.businessUnits.has(resource.businessUnitId)));
}

/** Business units visible for a permission (for list filtering). */
export function visibleUnits(p: HumanPrincipal, permission: Permission): '*' | Set<string> {
  const units = new Set<string>();
  for (const g of p.grants) {
    if (!g.permissions.has(permission)) continue;
    if (g.businessUnits === '*' && !g.ownedAgentsOnly) return '*';
    if (g.businessUnits === '*') units.add('*owned');
    else g.businessUnits.forEach((u) => units.add(u));
  }
  return units;
}
