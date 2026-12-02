// SPDX-License-Identifier: Apache-2.0
// SQS consumer for approved actions. Duplicate deliveries are harmless: only the delivery
// that wins the conditional approved -> dispatching transition executes the action.
import { createAwsContext, type Env } from '@acp/aws-adapters';
import { approvalService, type AppContext } from '@acp/core';

export interface SqsRecord {
  messageId: string;
  body: string;
}
export interface SqsEvent {
  Records: SqsRecord[];
}

export function createDispatchHandler(build: () => AppContext) {
  let ctx: AppContext | undefined;
  return async (event: SqsEvent): Promise<{ batchItemFailures: Array<{ itemIdentifier: string }> }> => {
    ctx ??= build();
    const failures: Array<{ itemIdentifier: string }> = [];
    for (const record of event.Records ?? []) {
      try {
        const msg = JSON.parse(record.body) as { type?: string; payload?: { approvalId?: unknown } };
        const approvalId = msg.payload?.approvalId;
        if (msg.type !== 'approval.dispatch' || typeof approvalId !== 'string') {
          ctx.log.warn('discarding malformed dispatch message', { messageId: record.messageId });
          continue;
        }
        const result = await approvalService.dispatchApproval(ctx, approvalId);
        ctx.log.info('approval dispatch', { approvalId, result });
      } catch (e) {
        ctx.log.error('dispatch failed', { messageId: record.messageId, error: e instanceof Error ? e.name : 'unknown' });
        failures.push({ itemIdentifier: record.messageId });
      }
    }
    return { batchItemFailures: failures };
  };
}

export const handler = (event: SqsEvent, context?: { invokedFunctionArn?: string }) =>
  createDispatchHandler(() => createAwsContext(process.env as Env, { email: true }, context?.invokedFunctionArn))(event);
