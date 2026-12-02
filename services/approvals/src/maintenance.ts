// SPDX-License-Identifier: Apache-2.0
// Scheduled: expire overdue approvals, re-publish stuck outbox entries, mark crashed dispatches unknown.
import { createAwsContext, type Env } from '@acp/aws-adapters';
import { approvalService } from '@acp/core';

export const handler = async (_event: unknown, context?: { invokedFunctionArn?: string }) => {
  const ctx = createAwsContext(process.env as Env, { queues: ['approvals'] }, context?.invokedFunctionArn);
  const result = await approvalService.approvalMaintenance(ctx);
  ctx.log.info('approval maintenance', result);
  return result;
};
