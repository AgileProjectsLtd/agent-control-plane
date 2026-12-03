// SPDX-License-Identifier: Apache-2.0
// Shared wiring for the non-HTTP Lambda entry points: scheduled/event jobs and SQS batch
// consumers. Each entry point supplies only its context options and its unit of work.
import type { AppContext } from '@acp/core';
import { createAwsContext, type AwsContextOptions, type Env } from './context';
import type { LambdaContextLike } from './lambda-http';

/**
 * A scheduled or event-driven job: builds an AWS context from the process environment for
 * each invocation, runs `job`, and returns its result.
 */
export function createJobHandler<E, R>(opts: AwsContextOptions, job: (ctx: AppContext, event: E, env: Env) => Promise<R>) {
  return async (event: E, context?: LambdaContextLike): Promise<R> => {
    const env = process.env as Env;
    return job(createAwsContext(env, opts, context?.invokedFunctionArn), event, env);
  };
}

export interface SqsRecord {
  messageId: string;
  body: string;
}
export interface SqsEvent {
  Records?: SqsRecord[];
}
export interface SqsBatchResult {
  batchItemFailures: Array<{ itemIdentifier: string }>;
}

/**
 * An SQS consumer with partial-batch failure reporting: a record whose handler throws is
 * reported for redelivery; the others are acknowledged. The context is built once per
 * container. Only the error class name is logged (never message bodies).
 */
export function createSqsBatchHandler(build: (functionArn?: string) => AppContext, handleRecord: (ctx: AppContext, record: SqsRecord) => Promise<void>) {
  let ctx: AppContext | undefined;
  return async (event: SqsEvent, context?: LambdaContextLike): Promise<SqsBatchResult> => {
    ctx ??= build(context?.invokedFunctionArn);
    const failures: SqsBatchResult['batchItemFailures'] = [];
    for (const record of event?.Records ?? []) {
      try {
        await handleRecord(ctx, record);
      } catch (e) {
        ctx.log.error('sqs record failed', { messageId: record.messageId, error: e instanceof Error ? e.name : 'unknown' });
        failures.push({ itemIdentifier: record.messageId });
      }
    }
    return { batchItemFailures: failures };
  };
}
