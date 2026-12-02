#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// OPT-IN interactive demo app. Not part of the customer installation (bin/app.ts).
// Usage: pnpm --filter @acp/infra-cdk synth:demo  (or cdk deploy --app "npx tsx bin/demo.ts")
import { App } from 'aws-cdk-lib';
import { buildDemoStack, demoOptionsFromContext } from '../lib/demo-app';

const app = new App();
buildDemoStack(app, demoOptionsFromContext(app));
app.synth();
