// SPDX-License-Identifier: Apache-2.0
// Scheduled: mark runs without heartbeats as unknown (never asserts the external process stopped).
import { createJobHandler } from '@acp/aws-adapters';
import { configService, runService } from '@acp/core';

export const handler = createJobHandler({}, async (ctx) => {
  const config = await configService.loadActiveConfig(ctx);
  const marked = await runService.markStaleRuns(ctx, config.deployment.staleRunMinutes ?? 30);
  ctx.log.info('stale runs', { marked });
  return { marked };
});
