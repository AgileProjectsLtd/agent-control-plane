// SPDX-License-Identifier: Apache-2.0
// SQS consumer for approved actions. Duplicate deliveries are harmless: only the delivery
// that wins the conditional approved -> dispatching transition executes the action.
import { createAwsContext, createSqsBatchHandler, type Env, type SqsRecord } from '@acp/aws-adapters';
import { approvalService, type AppContext } from '@acp/core';

/**
 * Dispatches one `approval.dispatch` message. Well-formed JSON of any other shape (including
 * `null`) is logged and discarded; a body that is not JSON at all throws, so SQS redelivers it
 * and it ends in the dead-letter queue for inspection.
 */
export async function dispatchRecord(ctx: AppContext, record: SqsRecord): Promise<void> {
  const msg = JSON.parse(record.body) as { type?: string; payload?: { approvalId?: unknown } } | null;
  const approvalId = msg?.payload?.approvalId;
  if (msg?.type !== 'approval.dispatch' || typeof approvalId !== 'string') {
    ctx.log.warn('discarding malformed dispatch message', { messageId: record.messageId });
    return;
  }
  const result = await approvalService.dispatchApproval(ctx, approvalId);
  ctx.log.info('approval dispatch', { approvalId, result });
}

export const createDispatchHandler = (build: () => AppContext) => createSqsBatchHandler(build, dispatchRecord);

export const handler = createSqsBatchHandler((arn) => createAwsContext(process.env as Env, { email: true }, arn), dispatchRecord);
