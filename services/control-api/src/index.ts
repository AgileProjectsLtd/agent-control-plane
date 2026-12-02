// SPDX-License-Identifier: Apache-2.0
// Human management API (/api/v1, Cognito JWT) and deployment API (/deploy/v1, SigV4 deployer).
import { createAwsContext, createHttpHandler } from '@acp/aws-adapters';

export const handler = createHttpHandler('control-api', (env, arn) =>
  createAwsContext(env, { iam: true, deployments: true, directory: true, modelInspector: true, queues: ['approvals'] }, arn),
);
