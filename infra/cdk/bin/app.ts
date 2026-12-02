#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
import { App } from 'aws-cdk-lib';
import { buildStacks, optionsFromContext } from '../lib/app';

const app = new App();
buildStacks(app, optionsFromContext(app));
app.synth();
