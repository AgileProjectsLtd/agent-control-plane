// SPDX-License-Identifier: Apache-2.0
// Scheduled: charge expired, unreported model permits in full, and record whether Bedrock invocation logging is
// configured as ACP expects (needed for "managed" model coverage).
import { createJobHandler } from '@acp/aws-adapters';
import { modelPermitService, modelUsageService } from '@acp/core';

export const handler = createJobHandler({ bedrockLogging: true }, async (ctx) => {
  const expired = await modelPermitService.expireModelPermits(ctx);
  const logging = await modelUsageService.recordBedrockLoggingStatus(ctx);
  ctx.log.info('model permit maintenance', { expired, loggingVerified: logging.verified });
  return { expired, logging };
});
