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
/** Ops Lambda (invoked with AWS credentials by whoever administers the AWS account; never exposed via API Gateway). */
export const opsFunctionName = (installationName: string) => `acp-${installationName}-ops`;

/**
 * What the administrator of the AWS account can ask of an installation. None of these reads the register.
 * - `status`: whether the organisation has been set up, and what is waiting to be erased.
 * - `invite-administrator`: makes sure the address has a sign-in account (Cognito emails a temporary password) and,
 *   once the organisation exists, makes that person one of its administrators. Run by `ac install` for the
 *   administrator named at install, and by `ac admin` to recover access when no administrator is left.
 * - `purge`: erases what a deleted organisation left behind now, instead of waiting for the daily run.
 */
export type OpsAction = { action: 'status' } | { action: 'invite-administrator'; email: string } | { action: 'purge' };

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
  /** The cloudfront.net name of the console's distribution: what your own domain's DNS record points at. */
  distributionDomain: 'DistributionDomainName',
  opsFunction: 'OpsFunctionName',
  version: 'AcpVersion',
  /** The choices made at install (JSON, keyed by INSTALL_OPTION_KEYS), so that an upgrade keeps them. No secrets. */
  installOptions: 'InstallOptions',
} as const;

/** The CDK context keys an installer may set. `ac install` passes them; `ac upgrade` reads them back and reuses them. */
export const INSTALL_OPTION_KEYS = ['adminEmail', 'stageLabel', 'mfa', 'sesFromEmail', 'sesRegion', 'logRetentionDays', 'domainName', 'certificateArn', 'automationClient'] as const;
export type InstallOptionKey = (typeof INSTALL_OPTION_KEYS)[number];
export type InstallOptions = Partial<Record<InstallOptionKey, string>>;

/** Environment variables read by every ACP Lambda. */
export const LAMBDA_ENV = {
  installationName: 'ACP_INSTALLATION_NAME',
  tablePrefix: 'ACP_TABLE_PREFIX',
  configBucket: 'ACP_CONFIG_BUCKET',
  userPoolId: 'ACP_USER_POOL_ID',
  userPoolClientId: 'ACP_USER_POOL_CLIENT_ID',
  automationClientId: 'ACP_AUTOMATION_CLIENT_ID',
  issuer: 'ACP_JWT_ISSUER',
  /** The administrator named at install: the only address that may set the organisation up. */
  adminEmail: 'ACP_ADMIN_EMAIL',
  version: 'ACP_VERSION',
} as const;

export const RESOURCE_TAGS = (installationName: string, environment: string) => ({
  Project: 'AgentControlPlane',
  Installation: installationName,
  Environment: environment,
  ManagedBy: 'AgentControlPlane',
});
