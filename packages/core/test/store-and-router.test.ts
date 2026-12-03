import { describe, expect, it } from 'vitest';
import { InMemoryTableStore, ConditionFailedError, matchRoute, checkClaims, parseWorkloadCaller, parseRoleArn, resolveHumanPrincipal, can, notExists, revisionIs, ulid } from '../src/index';
import type { RolesDocument } from '@acp/contracts';

describe('InMemoryTableStore', () => {
  it('enforces conditions and all-or-nothing transactions', async () => {
    const s = new InMemoryTableStore();
    await s.put('registry', { pk: 'a', sk: '1', revision: 1 }, notExists);
    await expect(s.put('registry', { pk: 'a', sk: '1', revision: 1 }, notExists)).rejects.toBeInstanceOf(ConditionFailedError);
    await expect(
      s.transact([
        { type: 'put', table: 'registry', item: { pk: 'b', sk: '1' }, condition: notExists },
        { type: 'put', table: 'registry', item: { pk: 'a', sk: '1', revision: 2 }, condition: revisionIs(5) },
      ]),
    ).rejects.toMatchObject({ failedIndex: 1 });
    expect(await s.get('registry', 'b', '1')).toBeUndefined();
  });
  it('queries with prefixes, ranges, indexes and opaque cursors', async () => {
    const s = new InMemoryTableStore();
    for (let i = 0; i < 5; i++) await s.put('runs', { pk: 'P', sk: `ITEM#${i}`, gsi1pk: 'G', gsi1sk: `${4 - i}` });
    const p1 = await s.query('runs', { pk: 'P', skPrefix: 'ITEM#', limit: 2 });
    expect(p1.items.map((i) => i.sk)).toEqual(['ITEM#0', 'ITEM#1']);
    const p2 = await s.query('runs', { pk: 'P', skPrefix: 'ITEM#', limit: 2, cursor: p1.cursor });
    expect(p2.items.map((i) => i.sk)).toEqual(['ITEM#2', 'ITEM#3']);
    const g = await s.query('runs', { index: 'gsi1', pk: 'G', skFrom: '1', skTo: '3', descending: true });
    expect(g.items.map((i) => i.gsi1sk)).toEqual(['3', '2', '1']);
  });
  it('returns copies so callers cannot mutate stored state', async () => {
    const s = new InMemoryTableStore();
    await s.put('registry', { pk: 'a', sk: '1', list: [1] });
    const got = await s.get('registry', 'a', '1');
    (got!.list as number[]).push(2);
    expect((await s.get('registry', 'a', '1'))!.list).toEqual([1]);
  });
});

describe('routing and identity parsing', () => {
  it('matches canonical routes and rejects control characters', () => {
    const m = matchRoute('POST', '/agent/v1/runs/run_x/tools/fixture-invoices');
    expect(m && m !== 'method_not_allowed' && m.params).toEqual({ id: 'run_x', toolId: 'fixture-invoices' });
    expect(matchRoute('DELETE', '/api/v1/me')).toBe('method_not_allowed');
    expect(matchRoute('GET', '/api/v1/agents/%00x')).toBeUndefined();
  });
  it('validates access token claims', () => {
    const now = new Date('2026-12-02T00:00:00Z');
    expect(() => checkClaims({ sub: 'u', token_use: 'access', client_id: 'c', iss: 'i', exp: 2e9, groups: [] }, { clientId: 'c', issuer: 'i', now })).not.toThrow();
    expect(() => checkClaims({ sub: 'u', token_use: 'access', client_id: 'other', groups: [] }, { clientId: 'c', now })).toThrow(/another client/);
    // The optional automation client is accepted alongside the console client; nothing else is.
    expect(() => checkClaims({ sub: 'u', token_use: 'access', client_id: 'auto', groups: [] }, { clientId: ['c', 'auto'], now })).not.toThrow();
    expect(() => checkClaims({ sub: 'u', token_use: 'access', client_id: 'other', groups: [] }, { clientId: ['c', 'auto'], now })).toThrow(/another client/);
    expect(() => checkClaims({ sub: 'u', token_use: 'access', groups: [] }, { clientId: ['c'], now })).toThrow(/another client/);
    expect(() => checkClaims({ sub: 'u', token_use: 'access', iss: 'evil', groups: [] }, { issuer: 'i', now })).toThrow(/issuer/);
  });
  it('parses only assumed-role session callers', () => {
    const p = parseWorkloadCaller({ userArn: 'arn:aws:sts::123456789012:assumed-role/acp-acp-x-prod/session-1', userId: 'AROAABCDEFGHIJKLMNOP:session-1', accountId: '123456789012' });
    expect(p).toMatchObject({ roleName: 'acp-acp-x-prod', roleId: 'AROAABCDEFGHIJKLMNOP', accountId: '123456789012', partition: 'aws' });
    expect(() => parseWorkloadCaller({ userArn: 'arn:aws:iam::123456789012:user/alice' })).toThrow();
    expect(() => parseWorkloadCaller({ userArn: 'arn:aws:sts::123456789012:assumed-role/r/s', accountId: '999999999999' })).toThrow();
    expect(parseRoleArn('arn:aws:iam::123456789012:role/acp/acp/workloads/name')).toMatchObject({ path: '/acp/acp/workloads/', roleName: 'name' });
  });
  it('resolves scoped, additive role grants and admin recovery permissions', () => {
    const roles: RolesDocument = {
      kind: 'Roles', schemaVersion: 1,
      roles: [{ id: 'cto', permissions: ['agents.read'] }, { id: 'agent_owner', ownedAgentsOnly: true, permissions: ['agents.read', 'agents.write'] }],
      groupBindings: [{ group: 'ops-cto', roles: ['cto'], businessUnits: ['operations'] }, { group: 'owners', roles: ['agent_owner'], businessUnits: ['*'] }],
    };
    const p = resolveHumanPrincipal({ sub: 'u1', username: 'u1', token_use: 'access', groups: ['ops-cto', 'owners', 'acp-administrators'] }, roles);
    expect(can(p, 'agents.read', { businessUnitId: 'operations' })).toBe(true);
    expect(can(p, 'agents.read', { businessUnitId: 'finance', ownerUserIds: ['u2'] })).toBe(false);
    expect(can(p, 'agents.write', { businessUnitId: 'finance', ownerUserIds: ['u1'] })).toBe(true);
    expect(p.permissions.has('users.admin')).toBe(true); // non-removable recovery permission
  });
  it('generates sortable ULIDs', () => {
    const a = ulid(1000);
    const b = ulid(2000);
    expect(a < b).toBe(true);
    expect(a).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
  });
});
