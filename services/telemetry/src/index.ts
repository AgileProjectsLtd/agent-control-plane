// SPDX-License-Identifier: Apache-2.0
// SQS telemetry consumer. Idempotent on (runId, eventId): duplicate deliveries are no-ops.
import { createAwsContext, createSqsBatchHandler, type Env, type SqsRecord } from '@acp/aws-adapters';
import { runService, type AppContext } from '@acp/core';

/**
 * Ingests one `telemetry.event` message. Well-formed JSON of any other shape (other types,
 * missing fields, `null`) is dropped; a body that is not JSON at all throws, so SQS redelivers
 * it and it ends in the dead-letter queue for inspection.
 */
export async function ingestRecord(ctx: AppContext, record: SqsRecord): Promise<void> {
  const msg = JSON.parse(record.body) as { type?: string; payload?: Record<string, unknown> } | null;
  const p = msg?.payload;
  if (msg?.type !== 'telemetry.event' || !p || typeof p.runId !== 'string' || typeof p.event !== 'object' || p.event === null) return;
  await runService.ingestTelemetryEvent(ctx, p as never);
}

export const createTelemetryHandler = (build: () => AppContext) => createSqsBatchHandler(build, ingestRecord);

export const handler = createSqsBatchHandler((arn) => createAwsContext(process.env as Env, {}, arn), ingestRecord);
