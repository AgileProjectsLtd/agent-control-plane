// SPDX-License-Identifier: Apache-2.0
// Shared wiring for the non-HTTP Lambda entry points (the schedule and the AWS administrator's actions).
// Each entry point supplies only its context options and its unit of work.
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
