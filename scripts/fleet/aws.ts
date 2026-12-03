// SPDX-License-Identifier: Apache-2.0
// AWS clients for the fleet driver (fakeable `Sendable`s) and the deployer-role SDK clients.
import { BedrockClient } from '@aws-sdk/client-bedrock';
import { CloudWatchLogsClient } from '@aws-sdk/client-cloudwatch-logs';
import { CognitoIdentityProviderClient } from '@aws-sdk/client-cognito-identity-provider';
import { IAMClient } from '@aws-sdk/client-iam';
import { OrganizationsClient } from '@aws-sdk/client-organizations';
import { SchedulerClient } from '@aws-sdk/client-scheduler';
import { fromNodeProviderChain, fromTemporaryCredentials } from '@aws-sdk/credential-providers';
import { AgentControlPlaneDeployClient } from '@acp/sdk-js';
import { createAwsClients, type AwsClients, type Sendable } from '../lib/aws';
import { CliError } from '../lib/io';
import type { DeployApi } from './release';

export interface FleetClients extends AwsClients {
  bedrock: Sendable;
  iam: Sendable;
  cognito: Sendable;
  scheduler: Sendable;
  logs: Sendable;
  organizations: Sendable;
}

export function createFleetClients(region: string, profile?: string): FleetClients {
  const credentials = fromNodeProviderChain(profile ? { profile } : {});
  const cfg = { region, credentials };
  return {
    ...createAwsClients(region, profile),
    bedrock: new BedrockClient(cfg),
    iam: new IAMClient({ ...cfg, region: 'us-east-1' }),
    cognito: new CognitoIdentityProviderClient(cfg),
    scheduler: new SchedulerClient(cfg),
    logs: new CloudWatchLogsClient(cfg),
    organizations: new OrganizationsClient({ ...cfg, region: 'us-east-1' }),
  };
}

/** SigV4 deploy-API client acting as a deployer role (assumed from the caller's own credentials). */
export function deployerClient(endpoint: string, region: string, roleArn: string, profile?: string): DeployApi {
  const credentials = fromTemporaryCredentials({
    params: { RoleArn: roleArn, RoleSessionName: 'acp-fleet-deployer', DurationSeconds: 3600 },
    masterCredentials: fromNodeProviderChain(profile ? { profile } : {}),
    clientConfig: { region },
  });
  return new AgentControlPlaneDeployClient({ endpoint, region, credentials, maxRetries: 3 });
}

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Retries `fn` until it returns a value or `deadlineMs` passes (IAM propagation and similar eventual consistency). */
export async function retryUntil<T>(fn: () => Promise<T | undefined>, opts: { timeoutMs: number; intervalMs?: number; label: string; wait?: (ms: number) => Promise<void> }): Promise<T> {
  const wait = opts.wait ?? sleep;
  const end = Date.now() + opts.timeoutMs;
  let last: unknown;
  for (;;) {
    try {
      const v = await fn();
      if (v !== undefined) return v;
    } catch (e) {
      if (e instanceof CliError) throw e;
      last = e;
    }
    if (Date.now() >= end) throw new Error(`${opts.label}: timed out${last ? ` (${(last as Error).name}: ${(last as Error).message})` : ''}`);
    await wait(opts.intervalMs ?? 3000);
  }
}
