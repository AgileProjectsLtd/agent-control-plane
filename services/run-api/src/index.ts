// SPDX-License-Identifier: Apache-2.0
// Run registration and telemetry reporting (no execution).
import { createAwsContext, createHttpHandler } from '@acp/aws-adapters';

export const handler = createHttpHandler('run-api', (env, arn) => createAwsContext(env, { queues: ['telemetry'] }, arn));
