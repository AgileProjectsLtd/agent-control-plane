// SPDX-License-Identifier: Apache-2.0
// Approval inbox and exact-action decisions.
import { createAwsContext, createHttpHandler } from '@acp/aws-adapters';

export const handler = createHttpHandler('approvals', (env, arn) => createAwsContext(env, { queues: ['approvals'] }, arn));
