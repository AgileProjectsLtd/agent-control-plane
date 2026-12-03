// SPDX-License-Identifier: Apache-2.0
// SQS consumer for approved actions. Duplicate deliveries are harmless: only the delivery
// that wins the conditional approved -> dispatching transition executes the action.
import { createAwsContext, createSqsBatchHandler, type Env, type SqsRecord } from '@acp/aws-adapters';
import { approvalService, type AppContext } from '@acp/core';

/** Dispatches one `approval.dispatch` message; malformed messages are logged and discarded. */
export async function dispatchRecord(ctx: AppContext, record: SqsRecord): Promise<void> {
  const msg = JSON.parse(record.body) as { type?: string; payload?: { approvalId?: unknown } };
  const approvalId = msg.payload?.approvalId;
  if (msg.type !== 'approval.dispatch' || typeof approvalId !== 'string') {
    ctx.log.warn('discarding malformed dispatch message', { messageId: record.messageId });
    return;
  }
  const result = await approvalService.dispatchApproval(ctx, approvalId);
  ctx.log.info('approval dispatch', { approvalId, result });
}

export const createDispatchHandler = (build: () => AppContext) => createSqsBatchHandler(build, dispatchRecord);

export const handler = createSqsBatchHandler((arn) => createAwsContext(process.env as Env, { email: true }, arn), dispatchRecord);
