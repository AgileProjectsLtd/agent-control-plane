// SPDX-License-Identifier: Apache-2.0
// Controlled model inference. The only ACP function with bedrock:InvokeModel.
import { createAwsContext, createHttpHandler } from '@acp/aws-adapters';

export const handler = createHttpHandler('model-gateway', (env, arn) => createAwsContext(env, { bedrock: true }, arn));
