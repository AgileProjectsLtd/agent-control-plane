// SPDX-License-Identifier: Apache-2.0
// Test users and authenticated API handles for a real installation.
import { AdminAddUserToGroupCommand } from '@aws-sdk/client-cognito-identity-provider';
import { CliError } from '../lib/io';
import type { FleetClients } from './aws';
import { ensureUser, findUserByEmail, SessionPool, strongPassword, userEmail } from './cognito';
import { output, type FleetDeps } from './deps';
import { bearerApi } from './http';
import { deployerClient } from './aws';
import type { DeployApi, Humans } from './release';
import type { FleetState, UserRole } from './state';

export const USER_SPECS: Array<{ role: UserRole; label: string; groups: string[] }> = [
  { role: 'owner', label: 'fleet-owner', groups: ['acp-agent-owners'] },
  { role: 'reviewer', label: 'fleet-reviewer', groups: ['acp-cto'] },
  { role: 'admin', label: 'fleet-admin', groups: ['acp-administrators'] },
];

/** Creates the three test users (idempotent), enrols TOTP by signing each in, and gives the installer's admin CTO+CFO views. */
export async function ensureUsers(deps: FleetDeps, aws: FleetClients, s: FleetState, save: (s: FleetState) => void): Promise<void> {
  const poolId = output(s, 'userPoolId');
  for (const spec of USER_SPECS) {
    const email = userEmail(spec.label, s.name);
    const existing = s.users[spec.role];
    const password = existing?.password ?? strongPassword();
    const userId = await ensureUser(aws.cognito, poolId, { email, groups: spec.groups, password });
    s.users[spec.role] = { ...existing, role: spec.role, email, userId, password, groups: spec.groups };
    save(s);
    deps.io.log(`  ${spec.label}: ${email} (userId ${userId}; groups ${spec.groups.join(', ')})`);
  }
  const sessions = sessionPool(aws, s, save);
  for (const spec of USER_SPECS) await sessions.token(s.users[spec.role]!);
  if (s.adminEmail) {
    const adminId = await findUserByEmail(aws.cognito, poolId, s.adminEmail);
    if (!adminId) throw new CliError(`installer administrator ${s.adminEmail} not found in the user pool`);
    for (const g of ['acp-cto', 'acp-cfo']) await aws.cognito.send(new AdminAddUserToGroupCommand({ UserPoolId: poolId, Username: adminId, GroupName: g }));
    deps.io.log(`  ${s.adminEmail}: added to acp-cto and acp-cfo (dashboards and runs in the console)`);
  }
}

export function sessionPool(aws: FleetClients, s: FleetState, save: (s: FleetState) => void): SessionPool {
  return new SessionPool(aws.cognito, output(s, 'userPoolId'), output(s, 'automationClientId'), () => save(s));
}

export function humans(aws: FleetClients, s: FleetState, save: (s: FleetState) => void): Humans {
  const pool = sessionPool(aws, s, save);
  const api = (role: UserRole) => {
    const u = s.users[role];
    if (!u) throw new CliError(`test user ${role} missing from the fleet state; re-run "pnpm fleet up"`);
    return bearerApi(output(s, 'apiUrl'), (force) => pool.token(u, force));
  };
  return { owner: api('owner'), reviewer: api('reviewer'), admin: api('admin') };
}

/** Wraps a deployer client: API Gateway may reject a just-created role for a short while (IAM propagation). */
export function patientDeployer(d: DeployApi, wait: (ms: number) => Promise<void>, attempts = 6): DeployApi {
  const retry = <A extends unknown[], R>(fn: (...a: A) => Promise<R>) => async (...a: A): Promise<R> => {
    for (let i = 0; ; i++) {
      try {
        return await fn(...a);
      } catch (e) {
        const status = (e as { status?: number }).status;
        if (status !== 403 || i >= attempts - 1) throw e;
        await wait(5000);
      }
    }
  };
  return { submitEvaluations: retry(d.submitEvaluations.bind(d)), getReleaseManifest: retry(d.getReleaseManifest.bind(d)), submitDeploymentEvidence: retry(d.submitDeploymentEvidence.bind(d)) };
}

export function deployers(deps: FleetDeps, s: FleetState, agent: { sbxDeployerArn?: string; prodDeployerArn?: string }): { sbx: DeployApi; prod: DeployApi } {
  if (!agent.sbxDeployerArn || !agent.prodDeployerArn) throw new CliError('deployer roles missing from the fleet state; re-run "pnpm fleet up"');
  const make = (arn: string) => patientDeployer(deployerClient(output(s, 'apiUrl'), s.region, arn, s.profile), deps.sleep);
  return { sbx: make(agent.sbxDeployerArn), prod: make(agent.prodDeployerArn) };
}
