// Fleet driver AWS-facing helpers with fake clients: Cognito MFA sign-in, teardown safety (only this installation's
// roles and user pool), deployer role adoption, and the CLI entry point. Real AWS behaviour is not verified here.
import { describe, expect, it } from 'vitest';
import { mkdtempSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Sendable } from '../lib/aws';
import type { Io } from '../lib/io';
import { signIn, strongPassword } from '../fleet/cognito';
import { TotpGenerator, totp, base32Decode } from '../fleet/totp';
import { deleteInstallationRoles, ensureDeployerRole, trustedPrincipalArn } from '../fleet/iam';
import { deleteUserPool } from '../fleet/down';
import { fleetMain } from '../fleet/fleet';
import { loadState, newState, saveState, statePath, step, type FleetUser } from '../fleet/state';
import { bearerApi } from '../fleet/http';
import type { FleetDeps } from '../fleet/deps';
import type { FleetClients } from '../fleet/aws';

type Call = { name: string; input: Record<string, any> };
function fake(handler: (c: Call) => unknown): Sendable & { calls: Call[] } {
  const calls: Call[] = [];
  return {
    calls,
    async send(cmd: unknown) {
      const c = { name: (cmd as object).constructor.name.replace(/Command$/, ''), input: (cmd as { input: Record<string, any> }).input };
      calls.push(c);
      const r = handler(c);
      if (r instanceof Error) throw r;
      return r;
    },
  };
}
const err = (name: string) => Object.assign(new Error(name), { name });
const SECRET = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';

describe('Cognito sign-in with TOTP', () => {
  const user = (): FleetUser => ({ role: 'owner', email: 'fleet-owner+fleet@example.com', userId: 'uuid-1', password: strongPassword(), groups: ['acp-agent-owners'] });
  it('enrols TOTP on first sign-in (MFA_SETUP) and answers SOFTWARE_TOKEN_MFA afterwards', async () => {
    let enrolled = false;
    const cognito = fake((c) => {
      if (c.name === 'AdminInitiateAuth') return enrolled ? { ChallengeName: 'SOFTWARE_TOKEN_MFA', Session: 's2' } : { ChallengeName: 'MFA_SETUP', Session: 's0' };
      if (c.name === 'AssociateSoftwareToken') return { SecretCode: SECRET, Session: 's1' };
      if (c.name === 'VerifySoftwareToken') return { Status: c.input.UserCode === totp(base32Decode(SECRET), 1_000_000) ? 'SUCCESS' : 'ERROR', Session: 's1b' };
      if (c.name === 'AdminRespondToAuthChallenge') {
        enrolled = true;
        return { AuthenticationResult: { AccessToken: `tok-${c.input.ChallengeName}`, ExpiresIn: 3600 } };
      }
      throw new Error(c.name);
    });
    const u = user();
    const gen = (s: string) => new TotpGenerator(s, () => 1_000_000);
    expect((await signIn(cognito, 'pool', 'client', u, gen, () => 0)).accessToken).toBe('tok-MFA_SETUP');
    expect(u.totpSecret).toBe(SECRET);
    expect(cognito.calls.find((c) => c.name === 'AdminInitiateAuth')!.input).toMatchObject({ AuthFlow: 'ADMIN_USER_PASSWORD_AUTH', ClientId: 'client', AuthParameters: { USERNAME: 'uuid-1' } });
    expect((await signIn(cognito, 'pool', 'client', u, gen, () => 0)).accessToken).toBe('tok-SOFTWARE_TOKEN_MFA');
    expect(cognito.calls.at(-1)!.input.ChallengeResponses.SOFTWARE_TOKEN_MFA_CODE).toMatch(/^\d{6}$/);
  });
  it('generates passwords meeting the pool policy', () => {
    for (let i = 0; i < 20; i++) expect(strongPassword()).toMatch(/^(?=.*[A-Z])(?=.*[a-z])(?=.*\d)(?=.*[^A-Za-z0-9]).{32}$/);
  });
});

describe('teardown touches only this installation', () => {
  it('deletes tagged deployer and workload roles (policies first) and skips untagged ones', async () => {
    const roles: Record<string, Array<{ RoleName: string; Arn: string; tags: Record<string, string> }>> = {
      '/acp-fleet/fleet/': [{ RoleName: 'acp-fleet-fleet-01-sbx-deployer', Arn: 'arn:aws:iam::111111111111:role/acp-fleet/fleet/acp-fleet-fleet-01-sbx-deployer', tags: { 'acp:fleet': 'fleet' } }, { RoleName: 'intruder', Arn: 'arn:x', tags: {} }],
      '/acp/fleet/workloads/': [{ RoleName: 'acp-fleet-fleet-01-prod', Arn: 'arn:aws:iam::111111111111:role/acp/fleet/workloads/acp-fleet-fleet-01-prod', tags: { 'acp:installation': 'fleet' } }],
    };
    const all = Object.values(roles).flat();
    const iam = fake((c) => {
      if (c.name === 'ListRoles') return { Roles: roles[c.input.PathPrefix] ?? [] };
      if (c.name === 'ListRoleTags') return { Tags: Object.entries(all.find((r) => r.RoleName === c.input.RoleName)!.tags).map(([Key, Value]) => ({ Key, Value })) };
      if (c.name === 'ListRolePolicies') return { PolicyNames: ['p1'] };
      if (c.name === 'ListAttachedRolePolicies') return { AttachedPolicies: [{ PolicyArn: 'arn:aws:iam::aws:policy/x' }] };
      return {};
    });
    const r = await deleteInstallationRoles(iam, 'fleet', () => undefined);
    expect(r).toEqual({ deleted: ['acp-fleet-fleet-01-sbx-deployer', 'acp-fleet-fleet-01-prod'], skipped: ['intruder'] });
    expect(iam.calls.filter((c) => c.name === 'DeleteRole').map((c) => c.input.RoleName)).toEqual(['acp-fleet-fleet-01-sbx-deployer', 'acp-fleet-fleet-01-prod']);
    const seq = iam.calls.filter((c) => c.input.RoleName === 'acp-fleet-fleet-01-prod').map((c) => c.name);
    expect(seq).toEqual(['ListRoleTags', 'ListRolePolicies', 'DeleteRolePolicy', 'ListAttachedRolePolicies', 'DetachRolePolicy', 'DeleteRole']);
    expect(iam.calls.filter((c) => c.input.RoleName === 'intruder').map((c) => c.name)).toEqual(['ListRoleTags']);
    expect(iam.calls.some((c) => c.name === 'ListRoles' && c.input.PathPrefix === '/acp/fleet/workloads/')).toBe(true);
  });

  it('deletes only the installation\'s user pool, turning deletion protection off first', async () => {
    const cognito = fake((c) => (c.name === 'DescribeUserPool' ? { UserPool: { Name: c.input.UserPoolId === 'p-ok' ? 'acp-fleet' : 'acp-other', Domain: 'acp-fleet-111111111111', DeletionProtection: 'ACTIVE' } } : {}));
    const aws = { cognito } as unknown as FleetClients;
    await expect(deleteUserPool(aws, 'fleet', 'p-other')).rejects.toThrow(/refusing/);
    expect(await deleteUserPool(aws, 'fleet', 'p-ok')).toBe('deleted');
    expect(cognito.calls.map((c) => c.name)).toEqual(['DescribeUserPool', 'DescribeUserPool', 'DeleteUserPoolDomain', 'UpdateUserPool', 'DeleteUserPool']);
    expect(await deleteUserPool({ cognito: fake(() => err('ResourceNotFoundException')) } as unknown as FleetClients, 'fleet', 'gone')).toBe('absent');
  });

  it('refuses to adopt an existing deployer role that is not tagged for this installation', async () => {
    const iam = fake((c) => (c.name === 'CreateRole' ? err('EntityAlreadyExistsException') : c.name === 'ListRoleTags' ? { Tags: [] } : {}));
    await expect(ensureDeployerRole(iam, { installation: 'fleet', agentId: 'fleet-01', stage: 'sandbox', account: '111111111111', partition: 'aws', region: 'us-east-1', apiId: 'abc123', principalArn: 'arn:aws:iam::111111111111:user/me' })).rejects.toThrow(/not tagged/);
  });

  it('trusts the role ARN (with path), not the SSO session ARN', async () => {
    const iam = fake((c) => ({ Role: { Arn: `arn:aws:iam::111111111111:role/aws-reserved/sso.amazonaws.com/eu-west-1/${c.input.RoleName}` } }));
    expect(await trustedPrincipalArn(iam, 'arn:aws:sts::111111111111:assumed-role/AWSReservedSSO_Admin_0123/me@example.com')).toBe('arn:aws:iam::111111111111:role/aws-reserved/sso.amazonaws.com/eu-west-1/AWSReservedSSO_Admin_0123');
    expect(await trustedPrincipalArn(iam, 'arn:aws:iam::111111111111:user/ci')).toBe('arn:aws:iam::111111111111:user/ci');
  });
});

describe('state and entry point', () => {
  it('stores state with mode 0600 and skips completed steps', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'fleet-'));
    const s = newState('fleet', 'us-east-1');
    saveState(s, dir);
    expect(statSync(statePath('fleet', dir)).mode & 0o777).toBe(0o600);
    let runs = 0;
    const save = (x: typeof s) => saveState(x, dir);
    await step(s, 'install', () => undefined, async () => void runs++, save);
    await step(s, 'install', () => undefined, async () => void runs++, save);
    expect(runs).toBe(1);
    expect(loadState('fleet', dir)!.steps.install).toBeDefined();
  });

  it('prints help, rejects bad usage, and reports a missing state as a user-facing error', async () => {
    const out: string[] = [];
    const io: Io = { log: (m = '') => void out.push(m), warn: (m) => void out.push(`WARN ${m}`), ask: async () => '', exec: async () => ({ code: 0, stdout: '' }) };
    const deps = { io, stateDir: mkdtempSync(join(tmpdir(), 'fleet-')) } as unknown as FleetDeps;
    expect(await fleetMain(['help'], deps)).toBe(0);
    expect(out.join('\n')).toMatch(/pnpm fleet <command>/);
    expect(await fleetMain(['start', '--minutes', '30'], deps)).toBe(64);
    expect(await fleetMain(['status', '--name', 'nothing'], deps)).toBe(1);
    expect(out.at(-1)).toMatch(/no fleet state/);
  });

  it('bearer API retries throttling and refreshes the token once on 401', async () => {
    const seen: string[] = [];
    let n = 0;
    const api = bearerApi('https://api.example.com/', async (force) => (force ? 'fresh' : 'stale'), async (url, init) => {
      seen.push(`${init.method} ${url} ${init.headers.authorization}`);
      n++;
      return { status: n === 1 ? 401 : n === 2 ? 429 : 200, text: async () => JSON.stringify({ data: { ok: true } }) };
    }, async () => undefined);
    const r = await api.get('/api/v1/me');
    expect(r).toMatchObject({ status: 200, body: { data: { ok: true } } });
    expect(seen).toEqual(['GET https://api.example.com/api/v1/me Bearer stale', 'GET https://api.example.com/api/v1/me Bearer fresh', 'GET https://api.example.com/api/v1/me Bearer fresh']);
  });
});
