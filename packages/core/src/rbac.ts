// SPDX-License-Identifier: Apache-2.0
// Human principals, role resolution from roles.md, and object-level scope checks.
import { ADMIN_GROUP, ADMIN_RECOVERY_PERMISSIONS, type BuiltinRole, type Permission, type RolesDocument, type Stage } from '@acp/contracts';
import { AcpError, invalid, notFound, forbidden, unauthenticated } from './errors';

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

export interface WorkloadPrincipal {
  kind: 'workload';
  accountId: string;
  partition: string;
  roleName: string;
  /** Role unique ID (AROA...) from the authenticated caller ID, if present. */
  roleId?: string;
  sourceArn: string;
}

export type Principal = HumanPrincipal | WorkloadPrincipal;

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

/**
 * Parses an authenticated assumed-role caller from the API Gateway IAM context.
 * Never trusts caller-supplied agent ID, stage or ARNs.
 */
export function parseWorkloadCaller(iam: { userArn?: string; userId?: string; accountId?: string; callerId?: string }): WorkloadPrincipal {
  const arn = iam.userArn ?? '';
  const m = /^arn:(aws|aws-cn|aws-us-gov):sts::(\d{12}):assumed-role\/([\w+=,.@-]{1,64})\/([\w+=,.@-]{2,64})$/.exec(arn);
  if (!m) throw new AcpError('unregistered_principal', 'caller is not an assumed IAM role session');
  const [, partition, accountId, roleName] = m;
  if (iam.accountId && iam.accountId !== accountId) throw new AcpError('unregistered_principal', 'caller account mismatch');
  const caller = iam.userId ?? iam.callerId;
  const roleId = caller && /^AROA[A-Z0-9]{8,}:/.test(caller) ? caller.split(':')[0] : undefined;
  return { kind: 'workload', partition: partition!, accountId: accountId!, roleName: roleName!, roleId, sourceArn: arn };
}

/** Parses an IAM role ARN (with optional path) into account, name and partition. */
export function parseRoleArn(roleArn: string): { partition: string; accountId: string; roleName: string; path: string } {
  const m = /^arn:(aws|aws-cn|aws-us-gov):iam::(\d{12}):role(\/(?:[\w+=,.@-]+\/)*)?([\w+=,.@-]{1,64})$/.exec(roleArn);
  if (!m) throw invalid(`invalid IAM role ARN ${roleArn}`);
  return { partition: m[1]!, accountId: m[2]!, path: m[3] ?? '/', roleName: m[4]! };
}

export const stageShort = (s: Stage) => (s === 'production' ? 'prod' : 'sbx');
