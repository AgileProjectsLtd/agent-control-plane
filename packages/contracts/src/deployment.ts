// SPDX-License-Identifier: Apache-2.0
// Deployment naming contract shared by the CDK app, Lambda handlers and the `ac` CLI.

export const INSTALLATION_NAME_PATTERN = /^[a-z][a-z0-9-]{1,20}$/;

export const STACKS = ['foundation', 'application', 'console'] as const;
export type StackKind = (typeof STACKS)[number];
export const stackName = (installationName: string, kind: StackKind) => `${installationName}-${kind}`;

/** Logical table names; physical name is `${tablePrefix(installation)}${table}`. */
export const TABLE_NAMES = ['registry', 'config', 'ledger', 'audit'] as const;
export const tablePrefix = (installationName: string) => `acp-${installationName}-`;
export const physicalTableName = (installationName: string, table: (typeof TABLE_NAMES)[number]) => `${tablePrefix(installationName)}${table}`;
/**
 * Physical names of the indexes the store queries, keyed by the name the core uses. DynamoDB index names need at
 * least three characters, so the workspace index (`ws`, keys `wspk`/`wssk`) is deployed as `workspace`.
 */
export const INDEX_NAMES = { gsi1: 'gsi1', ws: 'workspace' } as const;
/** Ops Lambda (operator-invoked with AWS credentials; never exposed via API Gateway). */
export const opsFunctionName = (installationName: string) => `acp-${installationName}-ops`;

/** Operator actions on the hosted service. None of them reads what a workspace holds. */
export type OpsAction =
  | { action: 'list-workspaces' }
  | { action: 'suspend-workspace'; workspaceId: string; reason: string }
  | { action: 'restore-workspace'; workspaceId: string }
  | { action: 'delete-workspace'; workspaceId: string; reason: string }
  | { action: 'purge' };

/** CloudFormation output keys. */
export const OUTPUTS = {
  consoleUrl: 'ConsoleUrl',
  apiUrl: 'ApiUrl',
  userPoolId: 'UserPoolId',
  userPoolClientId: 'UserPoolClientId',
  /** Only present when installed with --automation-client (scripted test users; ADMIN_USER_PASSWORD_AUTH only). */
  automationClientId: 'AutomationClientId',
  cognitoDomain: 'CognitoDomain',
  configBucket: 'ConfigBucketName',
  consoleBucket: 'ConsoleBucketName',
  distributionId: 'DistributionId',
  opsFunction: 'OpsFunctionName',
  version: 'AcpVersion',
} as const;

/** Environment variables read by every ACP Lambda. */
export const LAMBDA_ENV = {
  installationName: 'ACP_INSTALLATION_NAME',
  tablePrefix: 'ACP_TABLE_PREFIX',
  configBucket: 'ACP_CONFIG_BUCKET',
  userPoolId: 'ACP_USER_POOL_ID',
  userPoolClientId: 'ACP_USER_POOL_CLIENT_ID',
  automationClientId: 'ACP_AUTOMATION_CLIENT_ID',
  issuer: 'ACP_JWT_ISSUER',
  version: 'ACP_VERSION',
} as const;

export const RESOURCE_TAGS = (installationName: string, environment: string) => ({
  Project: 'AgentControlPlane',
  Installation: installationName,
  Environment: environment,
  ManagedBy: 'AgentControlPlane',
});
