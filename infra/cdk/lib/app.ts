// SPDX-License-Identifier: Apache-2.0
// Composes the three named stacks: foundation → console → application.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { App, Tags } from 'aws-cdk-lib';
import { INSTALLATION_NAME_PATTERN, RESOURCE_TAGS, stackName } from '@acp/contracts';
import { FoundationStack, MFA_MODES, type MfaMode } from './foundation-stack';
import { ConsoleStack } from './console-stack';
import { ApplicationStack } from './application-stack';

export const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

export interface AcpAppOptions {
  installationName: string;
  stageLabel: string;
  /** Second factor at sign-in (authenticator app): `optional` (default) or `required`. */
  mfa?: MfaMode;
  /** Send sign-up and recovery emails through Amazon SES from this verified address instead of the Cognito built-in sender. */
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
  env?: { account?: string; region?: string };
}

export function optionsFromContext(app: App): AcpAppOptions {
  const ctx = (k: string) => app.node.tryGetContext(k) as string | undefined;
  const installationName = ctx('installationName') ?? 'acp';
  if (!INSTALLATION_NAME_PATTERN.test(installationName)) throw new Error('installationName must match ^[a-z][a-z0-9-]{1,20}$');
  const stageLabel = ctx('stageLabel') ?? 'prod';
  if (!['dev', 'uat', 'prod'].includes(stageLabel)) throw new Error('stageLabel must be dev, uat or prod');
  if (ctx('existingUserPoolId')) throw new Error('existingUserPoolId is not supported in V1: a new Cognito user pool is always created');
  if (ctx('adminEmail')) throw new Error('adminEmail is no longer used: nobody is invited at deployment. People sign up themselves, and whoever creates a workspace owns it');
  const mfa = (ctx('mfa') ?? 'optional') as MfaMode;
  if (!MFA_MODES.includes(mfa)) throw new Error('mfa must be optional or required');
  const sesFromEmail = ctx('sesFromEmail') || undefined;
  if (sesFromEmail && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(sesFromEmail)) throw new Error('sesFromEmail is invalid');
  const sesRegion = ctx('sesRegion') || undefined;
  if (sesRegion && !/^[a-z]{2}(-[a-z]+)+-\d$/.test(sesRegion)) throw new Error('sesRegion must be an AWS region name');
  if (sesRegion && !sesFromEmail) throw new Error('sesRegion is only used together with sesFromEmail');
  const version = (JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8')) as { version: string }).version;
  return {
    installationName,
    stageLabel,
    mfa,
    sesFromEmail,
    sesRegion,
    logRetentionDays: Number(ctx('logRetentionDays') ?? 30),
    automationClient: ctx('automationClient') === 'true',
    domainName: ctx('domainName'),
    certificateArn: ctx('certificateArn'),
    lambdaDir: ctx('lambdaDir') ?? join(REPO_ROOT, 'dist', 'lambdas'),
    consoleAssetDir: ctx('consoleAssetDir') ?? join(REPO_ROOT, 'apps', 'console', 'dist'),
    version,
    env: process.env.CDK_DEFAULT_ACCOUNT || process.env.CDK_DEFAULT_REGION ? { account: process.env.CDK_DEFAULT_ACCOUNT, region: process.env.CDK_DEFAULT_REGION } : undefined,
  };
}

export function buildStacks(app: App, o: AcpAppOptions) {
  const foundation = new FoundationStack(app, 'Foundation', { stackName: stackName(o.installationName, 'foundation'), installationName: o.installationName, mfa: o.mfa, sesFromEmail: o.sesFromEmail, sesRegion: o.sesRegion, env: o.env, description: 'Agent Control Plane foundation: state, documents and sign-in' });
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
    env: o.env,
    description: 'Agent Control Plane application: the API, operator actions and housekeeping (runs no AI)',
  });
  consoleStack.addStackDependency(foundation);
  application.addStackDependency(consoleStack);
  for (const [k, v] of Object.entries(RESOURCE_TAGS(o.installationName, o.stageLabel))) Tags.of(app).add(k, v);
  return { foundation, console: consoleStack, application };
}
