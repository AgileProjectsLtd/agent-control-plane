// SPDX-License-Identifier: Apache-2.0
// Composes the three named stacks: foundation → console → application.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { App, Tags } from 'aws-cdk-lib';
import { AGENT_CONTROL_MODES, AWS_REGION_REGEX, EMAIL_REGEX, INSTALLATION_NAME_PATTERN, RESOURCE_TAGS, stackName, type AgentControlMode, type InstallOptions } from '@acp/contracts';
import { FoundationStack, MFA_MODES, type MfaMode } from './foundation-stack';
import { ConsoleStack } from './console-stack';
import { ApplicationStack } from './application-stack';

export const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

export interface AcpAppOptions {
  installationName: string;
  /**
   * The organisation's first administrator. Required: an installation is one organisation's own, nobody can make
   * their own account, and this is the only address that may set the organisation up.
   */
  adminEmail: string;
  stageLabel: string;
  /** Second factor at sign-in (authenticator app): `optional` (default) or `required`. */
  mfa?: MfaMode;
  /** Send invitation and password emails through Amazon SES from this verified address instead of the Cognito built-in sender. */
  sesFromEmail?: string;
  sesRegion?: string;
  logRetentionDays: number;
  domainName?: string;
  certificateArn?: string;
  lambdaDir: string;
  consoleAssetDir: string;
  version: string;
  /** Adds a Cognito app client for scripted test users (ADMIN_USER_PASSWORD_AUTH only). Off by default. */
  automationClient?: boolean;
  /**
   * What the installation may do with AI agents in its own AWS account: `full` (default: find them, read their
   * usage, switch them off and on), `read-only` (find and read; no permission to change anything) or `off`.
   */
  agentControl?: AgentControlMode;
  /** Regions to look for agents in, besides nothing else. Default: the region it is installed in. */
  agentRegions?: string[];
  /** `key=value`: switching is limited to agent aliases and runtimes that carry this tag. */
  agentTag?: { key: string; value: string };
  env?: { account?: string; region?: string };
}

export function optionsFromContext(app: App): AcpAppOptions {
  const ctx = (k: string) => app.node.tryGetContext(k) as string | undefined;
  const installationName = ctx('installationName') ?? 'acp';
  if (!INSTALLATION_NAME_PATTERN.test(installationName)) throw new Error('installationName must match ^[a-z][a-z0-9-]{1,20}$');
  const stageLabel = ctx('stageLabel') ?? 'prod';
  if (!['dev', 'uat', 'prod'].includes(stageLabel)) throw new Error('stageLabel must be dev, uat or prod');
  if (ctx('existingUserPoolId')) throw new Error('existingUserPoolId is not supported in V1: a new Cognito user pool is always created');
  const adminEmail = (ctx('adminEmail') ?? '').trim().toLowerCase();
  if (!adminEmail) throw new Error('adminEmail is required: name the organisation\'s first administrator (cdk deploy -c adminEmail=someone@your-organisation.example, or pnpm ac install --admin-email ...)');
  if (adminEmail.length > 254 || !EMAIL_REGEX.test(adminEmail)) throw new Error('adminEmail is not a valid email address');
  const mfa = (ctx('mfa') ?? 'optional') as MfaMode;
  if (!MFA_MODES.includes(mfa)) throw new Error('mfa must be optional or required');
  const sesFromEmail = ctx('sesFromEmail') || undefined;
  if (sesFromEmail && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(sesFromEmail)) throw new Error('sesFromEmail is invalid');
  const sesRegion = ctx('sesRegion') || undefined;
  if (sesRegion && !/^[a-z]{2}(-[a-z]+)+-\d$/.test(sesRegion)) throw new Error('sesRegion must be an AWS region name');
  if (sesRegion && !sesFromEmail) throw new Error('sesRegion is only used together with sesFromEmail');
  const version = (JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8')) as { version: string }).version;
  const domainName = ctx('domainName') || undefined;
  const certificateArn = ctx('certificateArn') || undefined;
  if (Boolean(domainName) !== Boolean(certificateArn)) throw new Error('domainName and certificateArn are used together: give both or neither');
  const agentControl = (ctx('agentControl') ?? 'full') as AgentControlMode;
  if (!AGENT_CONTROL_MODES.includes(agentControl)) throw new Error('agentControl must be full, read-only or off');
  const agentRegions = (ctx('agentRegions') ?? '').split(',').map((r) => r.trim()).filter(Boolean);
  if (agentRegions.some((r) => !AWS_REGION_REGEX.test(r))) throw new Error('agentRegions must be AWS region names separated by commas, for example eu-west-1,us-east-1');
  if (agentRegions.length > 10) throw new Error('agentRegions takes at most 10 regions');
  const agentTag = parseAgentTag(ctx('agentTag') || undefined);
  if (agentControl !== 'full' && agentTag) throw new Error('agentTag limits switching, so it is only used with agentControl=full');
  if (agentControl === 'off' && agentRegions.length > 0) throw new Error('agentRegions is not used with agentControl=off');
  return {
    agentControl,
    agentRegions: agentRegions.length > 0 ? [...new Set(agentRegions)] : undefined,
    agentTag,
    installationName,
    adminEmail,
    stageLabel,
    mfa,
    sesFromEmail,
    sesRegion,
    logRetentionDays: Number(ctx('logRetentionDays') ?? 30),
    automationClient: ctx('automationClient') === 'true',
    domainName,
    certificateArn,
    lambdaDir: ctx('lambdaDir') ?? join(REPO_ROOT, 'dist', 'lambdas'),
    consoleAssetDir: ctx('consoleAssetDir') ?? join(REPO_ROOT, 'apps', 'console', 'dist'),
    version,
    env: process.env.CDK_DEFAULT_ACCOUNT || process.env.CDK_DEFAULT_REGION ? { account: process.env.CDK_DEFAULT_ACCOUNT, region: process.env.CDK_DEFAULT_REGION } : undefined,
  };
}

/** `key=value`, as AWS allows tag keys and values to be written. Keys AWS reserves (`aws:`) are refused. */
export function parseAgentTag(text: string | undefined): { key: string; value: string } | undefined {
  if (!text) return undefined;
  const m = /^([A-Za-z0-9 _.:/+@-]{1,128})=([A-Za-z0-9 _.:/+@-]{0,256})$/.exec(text);
  if (!m || m[1]!.toLowerCase().startsWith('aws:')) throw new Error('agentTag must be key=value, for example acp-switch=allowed');
  return { key: m[1]!, value: m[2]! };
}

/** The choices this installation was made with, as CDK context, for the stack output an upgrade reads back. */
export function installOptionsOf(o: AcpAppOptions): InstallOptions {
  const all: InstallOptions = {
    adminEmail: o.adminEmail,
    stageLabel: o.stageLabel,
    mfa: o.mfa ?? 'optional',
    sesFromEmail: o.sesFromEmail,
    sesRegion: o.sesRegion,
    logRetentionDays: String(o.logRetentionDays),
    domainName: o.domainName,
    certificateArn: o.certificateArn,
    automationClient: o.automationClient ? 'true' : undefined,
    agentControl: o.agentControl ?? 'full',
    agentRegions: o.agentRegions?.join(','),
    agentTag: o.agentTag ? `${o.agentTag.key}=${o.agentTag.value}` : undefined,
  };
  return Object.fromEntries(Object.entries(all).filter(([, v]) => v !== undefined && v !== '')) as InstallOptions;
}

export function buildStacks(app: App, o: AcpAppOptions) {
  const foundation = new FoundationStack(app, 'Foundation', { stackName: stackName(o.installationName, 'foundation'), installationName: o.installationName, mfa: o.mfa, sesFromEmail: o.sesFromEmail, sesRegion: o.sesRegion, consoleAddress: o.domainName ? `https://${o.domainName}` : undefined, env: o.env, description: 'Agent Control Plane foundation: state, documents and sign-in' });
  const consoleStack = new ConsoleStack(app, 'Console', {
    stackName: stackName(o.installationName, 'console'),
    installationName: o.installationName,
    userPool: foundation.userPool,
    consoleAssetDir: o.consoleAssetDir,
    domainName: o.domainName,
    certificateArn: o.certificateArn,
    automationClient: o.automationClient,
    env: o.env,
    description: 'Agent Control Plane console: CloudFront + private S3',
  });
  const application = new ApplicationStack(app, 'Application', {
    stackName: stackName(o.installationName, 'application'),
    installationName: o.installationName,
    adminEmail: o.adminEmail,
    installOptions: installOptionsOf(o),
    stageLabel: o.stageLabel,
    version: o.version,
    logRetentionDays: o.logRetentionDays,
    tables: foundation.tables,
    configBucket: foundation.configBucket,
    userPool: foundation.userPool,
    userPoolClient: consoleStack.userPoolClient,
    automationClient: consoleStack.automationClient,
    cognitoDomainPrefix: foundation.userPoolDomain.domainName,
    consoleUrl: consoleStack.consoleUrl,
    consoleBucket: consoleStack.bucket,
    distribution: consoleStack.distribution,
    lambdaDir: o.lambdaDir,
    agentControl: o.agentControl,
    agentRegions: o.agentRegions,
    agentTag: o.agentTag,
    env: o.env,
    description: 'Agent Control Plane application: the API, the AWS administrator\'s actions, housekeeping and the connection to AI agents in this account (runs no AI)',
  });
  consoleStack.addStackDependency(foundation);
  application.addStackDependency(consoleStack);
  for (const [k, v] of Object.entries(RESOURCE_TAGS(o.installationName, o.stageLabel))) Tags.of(app).add(k, v);
  return { foundation, console: consoleStack, application };
}
