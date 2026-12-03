// SPDX-License-Identifier: Apache-2.0
// Scheduled: expire overdue approvals, re-publish stuck outbox entries, mark crashed dispatches unknown.
import { createJobHandler } from '@acp/aws-adapters';
import { approvalService } from '@acp/core';

export const handler = createJobHandler({ queues: ['approvals'] }, async (ctx) => {
  const result = await approvalService.approvalMaintenance(ctx);
  ctx.log.info('approval maintenance', result);
  return result;
});
