// SPDX-License-Identifier: Apache-2.0
// Independent check of model usage from Amazon Bedrock model invocation logs (metadata only: ACP configures
// delivery without text, image, embedding or video data, and never stores prompts or outputs).
// Each log record names the calling role (identity.arn), the model and the token counts; agents pass their permit
// id as requestMetadata. Reconciliation:
//   - matches a call to its permit and settles it from the log if the agent has not reported yet;
//   - charges any usage above what the agent reported (usage_underreported) or above the permit;
//   - charges calls made without a permit (unpermitted_model_call);
//   - trips the model circuit breaker for the agent stage on any violation or when spend passes the budget.
// Calls by roles that are not bound to an ACP agent are ignored (ACP governs registered agents only).
import { gunzipSync } from 'node:zlib';
import type { Stage, UsageSummary } from '@acp/contracts';
import { latencyBucketIndex } from '@acp/metrics';
import type { AppContext } from '../ports';
import { utcDay } from '../ids';
import { ConditionFailedError } from '../errors';
import { notExists } from '../store';
import { audit } from './audit';
import { chargeAdjustment, settle } from './budgets';
import { loadActiveConfig, type ActiveConfig } from './config';
import { getBinding, getAgentItem, loadCard } from './registry';
import { actualCost, updateAction, type ModelEntry } from './gateway';
import { tripModelBreaker, type BreakerReason } from './model-access';
import type { PermitItem } from './model-permits';

/** The subset of a Bedrock ModelInvocationLog record ACP reads (no input or output bodies). */
export interface InvocationLogRecord {
  schemaType?: string;
  timestamp?: string;
  accountId?: string;
  region?: string;
  requestId?: string;
  operation?: string;
  modelId?: string;
  identity?: { arn?: string };
  requestMetadata?: Record<string, string>;
  input?: { inputTokenCount?: number };
  output?: { outputTokenCount?: number };
}

export interface ReconcileSummary {
  records: number;
  ignored: number;
  duplicates: number;
  matched: number;
  settledFromLog: number;
  underreported: number;
  unpermitted: number;
  breakersTripped: number;
}

/** Parses one delivered log object (gzipped or plain JSON lines). Bodies are dropped immediately. */
export function parseInvocationLogObject(data: Uint8Array): InvocationLogRecord[] {
  let text: string;
  try {
    text = gunzipSync(data).toString('utf8');
  } catch {
    text = Buffer.from(data).toString('utf8');
  }
  const out: InvocationLogRecord[] = [];
  for (const line of text.split('\n')) {
    const t = line.trim();
    if (!t) continue;
    let r: Record<string, unknown>;
    try {
      r = JSON.parse(t) as Record<string, unknown>;
    } catch {
      continue;
    }
    if (r.schemaType !== 'ModelInvocationLog') continue;
    const input = r.input as { inputTokenCount?: number } | undefined;
    const output = r.output as { outputTokenCount?: number } | undefined;
    out.push({
      schemaType: 'ModelInvocationLog',
      timestamp: r.timestamp as string,
      accountId: r.accountId as string,
      region: r.region as string,
      requestId: r.requestId as string,
      operation: r.operation as string,
      modelId: r.modelId as string,
      identity: { arn: (r.identity as { arn?: string } | undefined)?.arn },
      requestMetadata: r.requestMetadata as Record<string, string> | undefined,
      input: { inputTokenCount: input?.inputTokenCount },
      output: { outputTokenCount: output?.outputTokenCount },
    });
  }
  return out;
}

/** Role name from an assumed-role session ARN (arn:aws:sts::<acct>:assumed-role/<role>/<session>). */
export function roleFromIdentityArn(arn: string | undefined): { accountId: string; roleName: string } | null {
  const m = /^arn:aws[a-z-]*:sts::(\d{12}):assumed-role\/([\w+=,.@-]{1,64})\/[\w+=,.@-]{1,64}$/.exec(arn ?? '');
  return m ? { accountId: m[1]!, roleName: m[2]! } : null;
}

/** Finds the catalogue entry for a logged model id (foundation model id or inference profile id/ARN). */
export function catalogueModelFor(config: ActiveConfig, loggedModelId: string | undefined): ModelEntry | undefined {
  if (!loggedModelId) return undefined;
  return config.models.models.find(
    (m) =>
      m.modelId === loggedModelId ||
      // Bedrock may log a foundation-model ARN rather than the bare model ID.
      (/^arn:[a-z-]+:bedrock:[a-z0-9-]*::foundation-model\//.test(loggedModelId) && loggedModelId.endsWith(`/${m.modelId}`)) ||
      (m.inferenceProfileArn && (m.inferenceProfileArn === loggedModelId || m.inferenceProfileArn.endsWith(`/${loggedModelId}`))),
  );
}

function costOf(model: ModelEntry | undefined, inputTokens: number, outputTokens: number): { cost: number; incomplete: boolean } {
  if (!model) return { cost: 0, incomplete: true };
  return actualCost(model, { inputTokens, outputTokens, cacheReadTokens: 0, cacheWriteTokens: 0 } as UsageSummary);
}

export async function reconcileInvocationRecords(ctx: AppContext, records: InvocationLogRecord[]): Promise<ReconcileSummary> {
  const summary: ReconcileSummary = { records: records.length, ignored: 0, duplicates: 0, matched: 0, settledFromLog: 0, underreported: 0, unpermitted: 0, breakersTripped: 0 };
  const config = await loadActiveConfig(ctx);
  for (const rec of records) {
    const role = roleFromIdentityArn(rec.identity?.arn);
    if (!rec.requestId || !role || role.accountId !== ctx.installation.accountId) {
      summary.ignored++;
      continue;
    }
    const binding = await getBinding(ctx, role.accountId, role.roleName);
    if (!binding || binding.kind !== 'workload') {
      summary.ignored++;
      continue;
    }
    try {
      // De-duplication marker (log objects can be redelivered); expires after 35 days via the runs table TTL.
      await ctx.store.put('runs', { pk: `BEDROCKLOG#${rec.requestId}`, sk: 'META', at: rec.timestamp, agentId: binding.agentId, stage: binding.stage, ttl: Math.floor(ctx.clock.now().getTime() / 1000) + 35 * 86400 }, notExists);
    } catch (e) {
      if (!(e instanceof ConditionFailedError)) throw e; // storage failure: let the S3 event be retried
      summary.duplicates++;
      continue;
    }
    const agentId = binding.agentId;
    const stage = binding.stage as Stage;
    const inputTokens = Math.max(0, Math.floor(rec.input?.inputTokenCount ?? 0));
    const outputTokens = Math.max(0, Math.floor(rec.output?.outputTokenCount ?? 0));
    const model = catalogueModelFor(config, rec.modelId);
    const logged = costOf(model, inputTokens, outputTokens);
    const at = rec.timestamp && !Number.isNaN(Date.parse(rec.timestamp)) ? new Date(rec.timestamp) : ctx.clock.now();
    const permitId = rec.requestMetadata?.acpPermitId;
    const runId = rec.requestMetadata?.acpRunId;
    const permit = permitId && runId ? ((await ctx.store.get('runs', `RUN#${runId}`, `ACTION#${permitId}`)) as PermitItem | undefined) : undefined;
    const valid = permit && permit.type === 'model' && permit.agentId === agentId && permit.stage === stage && !permit.loggedRequestId;
    const event = (extra: Record<string, unknown>, cost: number) => ({
      eventId: `log-${rec.requestId}`,
      gsi1pk: `DAY#${utcDay(at)}`,
      gsi1sk: `${at.toISOString()}#log-${rec.requestId}`,
      at: at.toISOString(),
      runId: runId ?? null,
      actionId: permitId ?? null,
      agentId,
      stage,
      modelRef: model?.id ?? null,
      effectiveModelId: rec.modelId ?? 'unknown',
      provider: 'aws-bedrock',
      inputTokens,
      outputTokens,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      costMicroUsd: cost,
      costIncomplete: logged.incomplete,
      tokensSource: 'invocation_log',
      latencyMs: 0,
      latencyBucket: latencyBucketIndex(0),
      providerRequestId: rec.requestId,
      ...extra,
    });
    let violation: { reason: BreakerReason; detail: string } | null = null;
    let charged: Awaited<ReturnType<typeof chargeAdjustment>> | null = null;

    if (!valid) {
      // A call with no permit, someone else's permit, or a second call under one permit.
      summary.unpermitted++;
      const agent = await getAgentItem(ctx, agentId);
      const budgetRef = agent ? (await loadCard(ctx, agentId, agent.cardRevision, agent.cardHash).catch(() => undefined))?.card.budgetRef : undefined;
      charged = await chargeAdjustment(ctx, config.budgets, { agentId, stage, budgetRef }, logged.cost, at, event({ businessUnitId: agent?.businessUnitId, violation: 'unpermitted_model_call' }, logged.cost));
      violation = { reason: 'unpermitted_model_call', detail: `Bedrock request ${rec.requestId} (${rec.modelId ?? 'unknown model'}) by ${role.roleName} had no valid permit` };
    } else {
      summary.matched++;
      await updateAction(ctx, permit.runId, permit.actionId, (a) => ({ ...a, loggedRequestId: rec.requestId }) as PermitItem);
      const overPermit = inputTokens > (permit.maxInputTokens ?? 0) || outputTokens > (permit.maxOutputTokens ?? 0);
      if (permit.status === 'permitted' && permit.reservationId) {
        // The agent has not reported yet: the log is authoritative.
        const usage = { inputTokens, outputTokens, cacheReadTokens: 0, cacheWriteTokens: 0, costMicroUsd: logged.cost, costIncomplete: logged.incomplete, tokensSource: 'invocation_log' as const, latencyMs: 0 };
        await settle(ctx, permit.reservationId, { actualMicroUsd: logged.cost, usageEvent: { ...event({ businessUnitId: permit.businessUnitId, reservedMicroUsd: permit.reservedMicroUsd ?? 0 }, logged.cost), eventId: permit.actionId } });
        await updateAction(ctx, permit.runId, permit.actionId, (a) => ({ ...a, status: 'succeeded', usage, gsi1pk: undefined, gsi1sk: undefined }) as PermitItem);
        summary.settledFromLog++;
      } else {
        // Already settled by the agent's report (or charged in full at expiry): charge only what exceeds it.
        const alreadyCharged = permit.status === 'expired' ? (permit.reservedMicroUsd ?? 0) : (permit.reportedCostMicroUsd ?? permit.usage?.costMicroUsd ?? 0);
        const extra = Math.max(0, logged.cost - alreadyCharged);
        const reportedTokens = (permit.usage?.inputTokens ?? 0) + (permit.usage?.outputTokens ?? 0);
        if (extra > 0) {
          charged = await chargeAdjustment(ctx, config.budgets, { agentId, stage }, extra, at, event({ businessUnitId: permit.businessUnitId, violation: 'usage_underreported', alreadyChargedMicroUsd: alreadyCharged }, extra));
        }
        if (permit.status !== 'expired' && inputTokens + outputTokens > reportedTokens) {
          summary.underreported++;
          violation = { reason: 'usage_underreported', detail: `permit ${permit.actionId}: ${inputTokens + outputTokens} tokens logged by Bedrock, ${reportedTokens} reported` };
        }
      }
      if (overPermit && !violation) violation = { reason: 'permit_exceeded', detail: `permit ${permit.actionId}: ${inputTokens}/${outputTokens} input/output tokens logged, permit allowed ${permit.maxInputTokens}/${permit.maxOutputTokens}` };
    }
    if (!violation && charged && charged !== 'duplicate' && charged.spentMicroUsd > charged.limitMicroUsd) {
      violation = { reason: 'budget_exceeded', detail: `spend ${charged.spentMicroUsd} micro-USD exceeds the ${stage} budget of ${charged.limitMicroUsd}` };
    }
    if (violation) {
      const before = (await import('./model-access')).getBreaker;
      const wasTripped = (await before(ctx, agentId, stage)).tripped;
      await tripModelBreaker(ctx, agentId, stage, violation.reason, violation.detail);
      if (!wasTripped) summary.breakersTripped++;
      await audit(ctx, { actor: { type: 'system', id: 'model-usage-reconciler' }, action: 'model.usage.violation', target: { type: 'agent', id: agentId }, outcome: 'failed', reason: violation.reason, agentId, stage, details: { requestId: rec.requestId, detail: violation.detail } });
    }
  }
  await ctx.store.put('registry', { pk: 'INSTALLATION', sk: 'BEDROCK_LOGS', lastRecordAt: ctx.clock.now().toISOString(), lastSummary: summary });
  return summary;
}

/** Records whether Bedrock invocation logging delivers metadata-only records to this installation (coverage input). */
export async function recordBedrockLoggingStatus(ctx: AppContext): Promise<{ verified: boolean; simulated: boolean; detail: string }> {
  const status = ctx.bedrockLogging ? await ctx.bedrockLogging.status() : { enabled: false, deliveredToAcp: false, contentDelivery: false, detail: 'logging inspector unavailable', simulated: false };
  const verified = status.enabled && status.deliveredToAcp && !status.contentDelivery;
  const item = { pk: 'INSTALLATION', sk: 'BEDROCK_LOGGING', verified, simulated: status.simulated, detail: status.detail, enabled: status.enabled, deliveredToAcp: status.deliveredToAcp, contentDelivery: status.contentDelivery, checkedAt: ctx.clock.now().toISOString() };
  await ctx.store.put('registry', item);
  return { verified, simulated: status.simulated, detail: status.detail };
}
