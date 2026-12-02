// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { App } from 'aws-cdk-lib';
import { INSTALLATION_NAME_PATTERN } from '@acp/contracts';
import { REPO_ROOT } from './app';
import { DemoStack, type DemoStackProps } from './demo-stack';

export type DemoAppOptions = Omit<DemoStackProps, 'env'> & { env?: { account?: string; region?: string } };

const ORIGIN = /^https:\/\/[a-z0-9.-]+(:\d+)?$/;

export function demoOptionsFromContext(app: App): DemoAppOptions {
  const ctx = (k: string) => app.node.tryGetContext(k) as string | undefined;
  const installationName = ctx('installationName') ?? 'acp';
  if (!INSTALLATION_NAME_PATTERN.test(installationName)) throw new Error('installationName must match ^[a-z][a-z0-9-]{1,20}$');
  const allowedOrigins = (ctx('demoAllowedOrigins') ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  for (const o of allowedOrigins) if (!ORIGIN.test(o)) throw new Error(`demoAllowedOrigins entry ${o} must be an exact https origin`);
  const sourceCommit = ctx('sourceCommit');
  if (sourceCommit && !/^[0-9a-f]{40}$/.test(sourceCommit)) throw new Error('sourceCommit must be a full 40-character SHA');
  const certificateArn = ctx('certificateArn');
  if (certificateArn && !/^arn:aws[a-z-]*:acm:us-east-1:\d{12}:certificate\/[0-9a-f-]{36}$/.test(certificateArn)) throw new Error('certificateArn must be an ACM certificate in us-east-1');
  const publicBasePath = ctx('publicBasePath') || undefined;
  if (publicBasePath && !/^\/[a-z0-9-]+$/.test(publicBasePath)) throw new Error('publicBasePath must match ^/[a-z0-9-]+$ (for example /demo; no trailing slash)');
  const publicOrigin = ctx('publicOrigin') || undefined;
  if (publicOrigin && !ORIGIN.test(publicOrigin)) throw new Error(`publicOrigin ${publicOrigin} must be an exact https origin`);
  if (publicOrigin && !allowedOrigins.includes(publicOrigin)) throw new Error('publicOrigin must also be listed in demoAllowedOrigins');
  const alarmTopicArn = ctx('demoAlarmTopicArn');
  if (alarmTopicArn && !/^arn:aws[a-z-]*:sns:[a-z0-9-]+:\d{12}:[A-Za-z0-9_-]{1,256}$/.test(alarmTopicArn)) throw new Error('demoAlarmTopicArn must be an SNS topic ARN');
  const version = (JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8')) as { version: string }).version;
  return {
    installationName,
    version,
    sourceCommit,
    lambdaDir: ctx('lambdaDir') ?? join(REPO_ROOT, 'dist', 'lambdas'),
    consoleAssetDir: ctx('consoleAssetDir') ?? join(REPO_ROOT, 'apps', 'console', 'dist'),
    allowedOrigins,
    domainName: ctx('domainName'),
    certificateArn,
    reservedConcurrency: Number(ctx('demoReservedConcurrency') ?? 20),
    throttle: { rateLimit: Number(ctx('demoRateLimit') ?? 50), burstLimit: Number(ctx('demoBurstLimit') ?? 100) },
    disabled: ctx('demoDisabled') === 'true',
    alarmTopicArn,
    publicBasePath,
    publicOrigin,
    env: process.env.CDK_DEFAULT_ACCOUNT || process.env.CDK_DEFAULT_REGION ? { account: process.env.CDK_DEFAULT_ACCOUNT, region: process.env.CDK_DEFAULT_REGION } : undefined,
  };
}

export function buildDemoStack(app: App, o: DemoAppOptions): DemoStack {
  return new DemoStack(app, 'Demo', { ...o, stackName: `${o.installationName}-demo-app`, description: 'Agent Control Plane interactive demo (opt-in; synthetic data only)' });
}
