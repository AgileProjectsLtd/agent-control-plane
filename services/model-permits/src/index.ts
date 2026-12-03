// SPDX-License-Identifier: Apache-2.0
// Model permits: "can I go ahead?" for one model call, and the agent's usage report. Holds no model or Bedrock
// inference permission: agents call Amazon Bedrock themselves with their own (IAM-limited) roles.
import { createAwsContext, createHttpHandler } from '@acp/aws-adapters';

export const handler = createHttpHandler('model-permits', (env, arn) => createAwsContext(env, { iam: true }, arn));
