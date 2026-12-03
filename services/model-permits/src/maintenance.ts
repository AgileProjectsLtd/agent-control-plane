// SPDX-License-Identifier: Apache-2.0
// Scheduled: charge expired, unreported model permits in full, and record whether Bedrock invocation logging is
// configured as ACP expects (needed for "managed" model coverage).
import { createAwsContext, type Env } from '@acp/aws-adapters';
import { modelPermitService, modelUsageService } from '@acp/core';

export const handler = async (_event: unknown, context?: { invokedFunctionArn?: string }) => {
  const ctx = createAwsContext(process.env as Env, { bedrockLogging: true }, context?.invokedFunctionArn);
  const expired = await modelPermitService.expireModelPermits(ctx);
  const logging = await modelUsageService.recordBedrockLoggingStatus(ctx);
  ctx.log.info('model permit maintenance', { expired, loggingVerified: logging.verified });
  return { expired, logging };
};
