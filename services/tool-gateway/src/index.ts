// SPDX-License-Identifier: Apache-2.0
// Controlled tool requests. The only ACP function holding connector credentials (SES, secrets).
import { createAwsContext, createHttpHandler } from '@acp/aws-adapters';

export const handler = createHttpHandler('tool-gateway', (env, arn) => createAwsContext(env, { email: true, queues: ['approvals'] }, arn));
