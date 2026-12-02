// SPDX-License-Identifier: Apache-2.0
// Separate CDK app for the reference agent. Usage (from this directory):
//   pnpm build
//   pnpm cdk deploy InvoiceReviewSandbox -c stage=sandbox -c workloadRoleArn=<ACP sandbox role> -c acpEndpoint=<ACP ApiUrl>
import { App } from 'aws-cdk-lib';
import { join } from 'node:path';
import { InvoiceReviewAgentStack } from './stack';

const app = new App();
const stage = app.node.tryGetContext('stage') as 'sandbox' | 'production' | undefined;
const workloadRoleArn = app.node.tryGetContext('workloadRoleArn') as string | undefined;
const acpEndpoint = app.node.tryGetContext('acpEndpoint') as string | undefined;
if (stage !== 'sandbox' && stage !== 'production') throw new Error('-c stage=sandbox|production is required');
if (!workloadRoleArn || !acpEndpoint) throw new Error('-c workloadRoleArn=... and -c acpEndpoint=... are required');
new InvoiceReviewAgentStack(app, stage === 'production' ? 'InvoiceReviewProduction' : 'InvoiceReviewSandbox', {
  stage,
  workloadRoleArn,
  acpEndpoint,
  artifactZipPath: (app.node.tryGetContext('artifact') as string | undefined) ?? join(process.cwd(), 'dist', 'invoice-review-agent.zip'),
  model: app.node.tryGetContext('model') as string | undefined,
  env: { account: process.env.CDK_DEFAULT_ACCOUNT, region: process.env.CDK_DEFAULT_REGION },
});
