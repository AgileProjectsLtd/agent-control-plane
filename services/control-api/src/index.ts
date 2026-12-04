// SPDX-License-Identifier: Apache-2.0
// Human management API (/api/v1, Cognito JWT).
import { createAwsContext, createHttpHandler } from '@acp/aws-adapters';

export const handler = createHttpHandler('control-api', (env, arn) =>
  createAwsContext(env, { directory: true }, arn),
);
