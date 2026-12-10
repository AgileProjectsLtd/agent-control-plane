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
export type TableIndex = keyof typeof INDEX_NAMES;
/** The indexes each table has (for any deployment of the store, including one outside this repository). */
export const TABLE_INDEXES: Readonly<Record<(typeof TABLE_NAMES)[number], readonly TableIndex[]>> = {
  registry: ['gsi1', 'ws'],
  config: ['ws'],
  ledger: ['gsi1', 'ws'],
  audit: ['gsi1', 'ws'],
};
/** Ops Lambda (invoked with AWS credentials by whoever administers the AWS account; never exposed via API Gateway). */
export const opsFunctionName = (installationName: string) => `acp-${installationName}-ops`;

/**
 * The function that holds every permission to look at, and switch, AI agents in the AWS account. It holds no
 * permission to the installation's own data; the API and the daily job ask it by name. Absent when installed with
 * `agentControl=off`.
 */
export const agentsFunctionName = (installationName: string) => `acp-${installationName}-agents`;

/**
 * The function Cognito asks for the text of each email it sends (the invitation, a password-reset code). It holds
 * no permission to anything and makes no call: it is given the placeholders and returns the words around them.
 */
export const messagesFunctionName = (installationName: string) => `acp-${installationName}-messages`;

/** The Sid of the one statement ACP adds to an AgentCore runtime's resource-based policy to switch it off. */
export const AGENT_SWITCH_OFF_SID = 'AgentControlPlaneSwitchedOff';

/** What the API and the daily job may ask of the agents function. Nothing else is accepted. */
export type AgentsFunctionRequest =
  | { op: 'list' }
  | { op: 'usage'; month: string; agents: Array<{ kind: string; region: string; resourceId: string; arn: string }> }
  | { op: 'cost'; months: string[]; agents: Array<{ kind: string; region: string; resourceId: string; arn: string }> }
  | { op: 'state' | 'switch-off'; agent: { kind: string; region: string; resourceId: string; arn: string } }
  | { op: 'switch-on'; agent: { kind: string; region: string; resourceId: string; arn: string }; restore?: { aliasIds?: string[] } };

/**
 * What the administrator of the AWS account can ask of an installation. None of these reads the list.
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
export const INSTALL_OPTION_KEYS = ['adminEmail', 'stageLabel', 'mfa', 'sesFromEmail', 'sesRegion', 'logRetentionDays', 'domainName', 'certificateArn', 'agentControl', 'agentRegions', 'agentTag'] as const;
export type InstallOptionKey = (typeof INSTALL_OPTION_KEYS)[number];
export type InstallOptions = Partial<Record<InstallOptionKey, string>>;

/** Environment variables read by every ACP Lambda. */
export const LAMBDA_ENV = {
  installationName: 'ACP_INSTALLATION_NAME',
  tablePrefix: 'ACP_TABLE_PREFIX',
  configBucket: 'ACP_CONFIG_BUCKET',
  userPoolId: 'ACP_USER_POOL_ID',
  userPoolClientId: 'ACP_USER_POOL_CLIENT_ID',
  issuer: 'ACP_JWT_ISSUER',
  /** The administrator named at install: the only address that may set the organisation up. */
  adminEmail: 'ACP_ADMIN_EMAIL',
  version: 'ACP_VERSION',
  /** `full` or `read-only`; not set when installed with agentControl=off. */
  agentControl: 'ACP_AGENT_CONTROL',
  /** Comma-separated AWS regions in which agents are looked for. */
  agentRegions: 'ACP_AGENT_REGIONS',
  /** `key=value`: switching is limited to agents carrying this tag. Optional. */
  agentTag: 'ACP_AGENT_TAG',
  /** Name of the agents function, for the functions that may ask it. */
  agentsFunction: 'ACP_AGENTS_FUNCTION',
  /** Where the console is (https, no trailing slash): the address an invitation email links to. */
  consoleAddress: 'ACP_CONSOLE_ADDRESS',
} as const;

export const RESOURCE_TAGS = (installationName: string, environment: string) => ({
  Project: 'AgentControlPlane',
  Installation: installationName,
  Environment: environment,
  ManagedBy: 'AgentControlPlane',
});
