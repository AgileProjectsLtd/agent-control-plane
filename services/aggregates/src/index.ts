// SPDX-License-Identifier: Apache-2.0
// Scheduled (~5 minutes): idempotent recomputation of daily rollups from immutable events.
import { createAwsContext, type Env } from '@acp/aws-adapters';
import { reportingService } from '@acp/core';

export const handler = async (event: { days?: number } | undefined, context?: { invokedFunctionArn?: string }) => {
  const ctx = createAwsContext(process.env as Env, {}, context?.invokedFunctionArn);
  const days = Number.isInteger(event?.days) && event!.days! > 0 && event!.days! <= 31 ? event!.days! : 2;
  const result = await reportingService.runAggregation(ctx, days);
  ctx.log.info('aggregation', result);
  return result;
};
