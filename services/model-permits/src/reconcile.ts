// SPDX-License-Identifier: Apache-2.0
// S3 event handler: reads newly delivered Amazon Bedrock model invocation log objects (metadata only) from the
// installation's log bucket and reconciles them against permits (unpermitted or under-reported calls trip the
// model circuit breaker).
import { createAwsContext, readS3Object, type Env } from '@acp/aws-adapters';
import { modelUsageService } from '@acp/core';

interface S3Event {
  Records?: Array<{ s3?: { bucket?: { name?: string }; object?: { key?: string } } }>;
}

export const handler = async (event: S3Event, context?: { invokedFunctionArn?: string }) => {
  const env = process.env as Env;
  const ctx = createAwsContext(env, { iam: true }, context?.invokedFunctionArn);
  const expected = env.ACP_BEDROCK_LOG_BUCKET;
  const totals = { objects: 0, records: 0, unpermitted: 0, underreported: 0, breakersTripped: 0 };
  for (const r of event.Records ?? []) {
    const bucket = r.s3?.bucket?.name;
    const key = decodeURIComponent((r.s3?.object?.key ?? '').replace(/\+/g, ' '));
    // Only invocation log objects in the installation's own bucket; large body objects under data/ are skipped.
    if (!bucket || bucket !== expected || !/\/BedrockModelInvocationLogs\//.test(key) || /\/data\//.test(key)) continue;
    const records = modelUsageService.parseInvocationLogObject(await readS3Object(bucket, key));
    const s = await modelUsageService.reconcileInvocationRecords(ctx, records);
    totals.objects++;
    totals.records += s.records;
    totals.unpermitted += s.unpermitted;
    totals.underreported += s.underreported;
    totals.breakersTripped += s.breakersTripped;
  }
  ctx.log.info('bedrock invocation logs reconciled', totals);
  return totals;
};
