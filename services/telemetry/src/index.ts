// SPDX-License-Identifier: Apache-2.0
// SQS telemetry consumer. Idempotent on (runId, eventId): duplicate deliveries are no-ops.
import { createAwsContext, type Env } from '@acp/aws-adapters';
import { runService, type AppContext } from '@acp/core';

export interface SqsEvent {
  Records: Array<{ messageId: string; body: string }>;
}

export function createTelemetryHandler(build: () => AppContext) {
  let ctx: AppContext | undefined;
  return async (event: SqsEvent) => {
    ctx ??= build();
    const failures: Array<{ itemIdentifier: string }> = [];
    for (const r of event.Records ?? []) {
      try {
        const msg = JSON.parse(r.body) as { type?: string; payload?: Record<string, unknown> };
        const p = msg.payload;
        if (msg.type !== 'telemetry.event' || !p || typeof p.runId !== 'string' || typeof p.event !== 'object' || p.event === null) continue;
        await runService.ingestTelemetryEvent(ctx, p as never);
      } catch {
        failures.push({ itemIdentifier: r.messageId });
      }
    }
    return { batchItemFailures: failures };
  };
}

export const handler = (event: SqsEvent, context?: { invokedFunctionArn?: string }) =>
  createTelemetryHandler(() => createAwsContext(process.env as Env, {}, context?.invokedFunctionArn))(event);
