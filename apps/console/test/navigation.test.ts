// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { ROLE_DEFINITIONS, type BuiltinRole, type MeResponse, type Permission } from '@acp/contracts';
import { NAV, navFor } from '../src/nav';
import { makeSession, permissionCheck } from '../src/session';
import { entryFor } from '../src/workspace';

/** Everything a set of roles holds in any scope, as the server lists it in /me. */
const permissionsOf = (...roles: BuiltinRole[]): Permission[] => [...new Set(roles.flatMap((r) => [...ROLE_DEFINITIONS[r].permissions, ...(ROLE_DEFINITIONS[r].ownedPermissions ?? [])]))];
const labels = (...roles: BuiltinRole[]) => navFor(permissionsOf(...roles)).map((n) => n.label);

describe('navigation follows what a person’s roles allow', () => {
  it('shows each role only its own sections', () => {
    expect(labels('ceo')).toEqual(['Overview', 'Use cases', 'Approvals', 'Rules', 'People']);
    expect(labels('cfo')).toEqual(['Overview', 'Use cases', 'Approvals', 'Cost and value', 'Rules', 'People']);
    expect(labels('cto')).toEqual(['Overview', 'Use cases', 'Approvals', 'AWS agents', 'Cost and value', 'Rules', 'Audit', 'People']);
    expect(labels('compliance')).toEqual(['Overview', 'Use cases', 'Approvals', 'Rules', 'Audit', 'People']);
    expect(labels('owner')).toEqual(['Overview', 'Use cases', 'Approvals', 'Cost and value', 'Rules', 'People']);
    // The administrator can do what every other role can, so sees every section.
    expect(labels('administrator')).toEqual(NAV.map((n) => n.label));
  });

  it('shows someone who set the workspace up everything', () => {
    expect(labels('administrator', 'ceo', 'cfo', 'cto', 'compliance')).toEqual(NAV.map((n) => n.label));
  });

  it('shows someone with no permissions only what every member may see', () => {
    expect(navFor([]).map((n) => n.to)).toEqual(['/overview', '/people']);
  });
});

describe('what a person may do to one use case', () => {
  const mine = { ownerEmail: 'Priya.Owner@example.org' };
  const theirs = { ownerEmail: 'someone.else@example.org' };

  it('lets a use-case owner act on their own use cases only', () => {
    const check = permissionCheck(['owner'], 'priya.owner@example.org');
    expect(check.forUseCase('usecases.write', mine)).toBe(true);
    expect(check.forUseCase('usecases.pause', mine)).toBe(true);
    expect(check.forUseCase('usecases.write', theirs)).toBe(false);
    expect(check.forUseCase('usecases.write', {})).toBe(false);
    expect(check.forUseCase('usecases.retire', mine)).toBe(false);
    expect(check.everywhere('usecases.write')).toBe(false);
  });

  it('lets the IT lead act on any use case', () => {
    const check = permissionCheck(['cto'], 'it.lead@example.org');
    expect(check.forUseCase('usecases.write', theirs)).toBe(true);
    expect(check.forUseCase('usecases.retire', theirs)).toBe(true);
    expect(check.everywhere('usecases.pause')).toBe(true);
    expect(check.forUseCase('benefits.write', theirs)).toBe(false);
  });

  it('never allows more than the server listed', () => {
    const me = { userId: 'u1', email: 'priya.owner@example.org', workspaces: [], invitations: [], service: { name: 'x', version: '1', demo: false } } as MeResponse;
    const workspace = { workspaceId: 'w'.repeat(24), name: 'Riverside', roles: ['owner', 'cto'] as BuiltinRole[], permissions: ['usecases.read'] as Permission[], currency: 'AUD' as const, setupComplete: true };
    const s = makeSession(me, workspace, { refresh: () => undefined, local: false, demo: false });
    expect(s.can('usecases.write')).toBe(false);
    expect(s.canFor('usecases.write', mine)).toBe(false);
    expect(s.canEverywhere('usecases.write')).toBe(false);
    expect(s.can('usecases.read')).toBe(true);
    expect(s.hasRole('cto')).toBe(true);
    expect(s.currency).toBe('AUD');
  });
});

describe('where a signed-in person lands', () => {
  const ws = (id: string, name: string) => ({ workspaceId: id.repeat(24), name, roles: ['owner'] as BuiltinRole[] });
  const a = ws('a', 'Riverside Vets');
  const b = ws('b', 'Hillview Bakery');

  it('is the welcome page when they belong to no workspace', () => {
    expect(entryFor({ workspaces: [] }, null)).toEqual({ kind: 'welcome' });
    expect(entryFor({ workspaces: [] }, a.workspaceId)).toEqual({ kind: 'welcome' });
  });

  it('is straight in when they belong to exactly one', () => {
    expect(entryFor({ workspaces: [a] }, null)).toEqual({ kind: 'workspace', workspaceId: a.workspaceId });
    // A remembered workspace they no longer belong to is ignored.
    expect(entryFor({ workspaces: [a] }, b.workspaceId)).toEqual({ kind: 'workspace', workspaceId: a.workspaceId });
  });

  it('never asks them to choose: on the local test server, which can hold several, the remembered one or else the first is entered', () => {
    expect(entryFor({ workspaces: [a, b] }, b.workspaceId)).toEqual({ kind: 'workspace', workspaceId: b.workspaceId });
    expect(entryFor({ workspaces: [a, b] }, null)).toEqual({ kind: 'workspace', workspaceId: a.workspaceId });
    expect(entryFor({ workspaces: [a, b] }, 'c'.repeat(24))).toEqual({ kind: 'workspace', workspaceId: a.workspaceId });
  });

  it('is whichever workspace the server answered for', () => {
    const answered = { ...b, permissions: [] as Permission[], currency: 'USD' as const, setupComplete: false };
    expect(entryFor({ workspaces: [a, b], workspace: answered }, a.workspaceId)).toEqual({ kind: 'workspace', workspaceId: b.workspaceId });
  });
});
