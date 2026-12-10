// SPDX-License-Identifier: Apache-2.0
// Scheduled housekeeping: erases the data of workspaces that were deleted. Idempotent and resumable: a run that
// is cut short is finished by the next one. This is the only code path that removes stored data.
import { createJobHandler } from '@acp/aws-adapters';
import { workspaceService } from '@acp/core';

export const handler = createJobHandler({}, async (ctx) => {
  const result = await workspaceService.purgeDeleted(ctx);
  ctx.log.info('housekeeping', { ...result });
  return result;
});
