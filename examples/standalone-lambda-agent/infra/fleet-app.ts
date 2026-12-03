// SPDX-License-Identifier: Apache-2.0
// CDK app for the fleet test stack. Normally run by `pnpm fleet` (repository root); by hand, from this directory:
//   npx cdk deploy --app "npx tsx infra/fleet-app.ts" -c fleetConfig=<abs path to JSON> --require-approval never
import { App } from 'aws-cdk-lib';
import { existsSync, readFileSync } from 'node:fs';
import { FleetStack, parseFleetConfig } from './fleet-stack';

const app = new App();
const path = app.node.tryGetContext('fleetConfig') as string | undefined;
if (!path) throw new Error('-c fleetConfig=<absolute path to the fleet config JSON> is required');
const config = parseFleetConfig(JSON.parse(readFileSync(path, 'utf8')));
if (!existsSync(config.artifactZipPath)) throw new Error(`artifact not found: ${config.artifactZipPath} (run pnpm --filter @acp/example-standalone-lambda-agent build)`);
new FleetStack(app, config.stackName, {
  stackName: config.stackName,
  env: { account: config.account, region: config.region },
  installationName: config.installationName,
  acpEndpoint: config.acpEndpoint,
  model: config.model,
  maxInputTokens: config.maxInputTokens,
  maxOutputTokens: config.maxOutputTokens,
  artifactZipPath: config.artifactZipPath,
  agents: config.agents,
});
