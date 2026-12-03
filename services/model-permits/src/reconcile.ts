// SPDX-License-Identifier: Apache-2.0
// S3 event handler: reads newly delivered Amazon Bedrock model invocation log objects (metadata only) from the
// installation's log bucket and reconciles them against permits (unpermitted or under-reported calls trip the
// model circuit breaker).
import { createJobHandler, readS3Object } from '@acp/aws-adapters';
import { modelUsageService } from '@acp/core';

interface S3Event {
  Records?: Array<{ s3?: { bucket?: { name?: string }; object?: { key?: string } } }>;
}

/** S3 event keys are URL-encoded with '+' for spaces. Undecodable keys are skipped (they cannot be log objects). */
function decodeKey(raw: string): string | undefined {
  try {
    return decodeURIComponent(raw.replace(/\+/g, ' '));
  } catch {
    return undefined;
  }
}

export const handler = createJobHandler({ iam: true }, async (ctx, event: S3Event | undefined, env) => {
  const expected = env.ACP_BEDROCK_LOG_BUCKET;
  const totals = { objects: 0, records: 0, unpermitted: 0, underreported: 0, breakersTripped: 0 };
  for (const r of event?.Records ?? []) {
    const bucket = r.s3?.bucket?.name;
    const key = decodeKey(r.s3?.object?.key ?? '');
    if (key === undefined) {
      ctx.log.warn('skipping S3 record with an undecodable object key', { bucket });
      continue;
    }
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
});
