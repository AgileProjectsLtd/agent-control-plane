// SPDX-License-Identifier: Apache-2.0
// Historical telemetry import (spec §1.2 SHOULD "telemetry import"). Records an externally
// produced daily summary for one agent stage as canonical, idempotent items: a run-summary
// item in the runs day partition and a usage event in the usage ledger. Rollups and ledger
// reconciliation therefore include imported history; nothing is hard-coded in dashboards.
// Imported data is always labelled with its source and never treated as gateway-observed.
import type { Stage } from '@acp/contracts';
import type { AppContext } from '../ports';
import { ConditionFailedError, invalid } from '../errors';
import { notExists, revisionIs } from '../store';
import { audit } from './audit';
import { utcMonth } from '../ids';

export interface DailySummaryImport {
  agentId: string;
  businessUnitId: string;
  stage: Stage;
  day: string; // YYYY-MM-DD (UTC)
  source: 'synthetic-demo' | 'external-import';
  runs: { started: number; succeeded: number; failed: number; cancelled: number; blocked: number; withIntervention: number };
  functional: { evaluated: number; passed: number };
  business: { verified: number; success: number };
  usage: { modelCalls: number; inputTokens: number; outputTokens: number; costMicroUsd: number; modelRef: string; typicalLatencyBucket: number };
  policyBlocks: Record<string, number>;
  approvalsRequested: number;
}

const nonNeg = (n: unknown) => Number.isSafeInteger(n) && (n as number) >= 0;

export async function importDailySummary(ctx: AppContext, s: DailySummaryImport, actor = 'system'): Promise<'imported' | 'duplicate'> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s.day)) throw invalid('day must be YYYY-MM-DD');
  const counts = [...Object.values(s.runs), ...Object.values(s.functional), ...Object.values(s.business), s.usage.modelCalls, s.usage.inputTokens, s.usage.outputTokens, s.usage.costMicroUsd, s.approvalsRequested, ...Object.values(s.policyBlocks)];
  if (!counts.every(nonNeg)) throw invalid('all counts must be non-negative integers');
  if (s.runs.succeeded + s.runs.failed + s.runs.cancelled + s.runs.blocked > s.runs.started) throw invalid('terminal runs exceed started runs');
  const id = `import-${s.agentId}-${s.stage}-${s.day}`;
  const at = `${s.day}T23:59:59.000Z`;
  try {
    await ctx.store.transact([
      {
        type: 'put',
        table: 'runs',
        item: { pk: `IMPORT#${id}`, sk: 'META', gsi2pk: `DAY#${s.day}`, gsi2sk: `IMPORT#${s.agentId}#${s.stage}`, importId: id, ...s, importedAt: ctx.clock.now().toISOString() },
        condition: notExists,
      },
      {
        type: 'put',
        table: 'ledger',
        item: {
          pk: `USAGE#${id}`,
          sk: 'META',
          gsi1pk: `DAY#${s.day}`,
          gsi1sk: `${at}#${id}`,
          eventId: id,
          at,
          agentId: s.agentId,
          businessUnitId: s.businessUnitId,
          stage: s.stage,
          modelRef: s.usage.modelRef,
          calls: s.usage.modelCalls,
          inputTokens: s.usage.inputTokens,
          outputTokens: s.usage.outputTokens,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          costMicroUsd: s.usage.costMicroUsd,
          costIncomplete: false,
          tokensSource: s.source === 'synthetic-demo' ? 'synthetic' : 'imported',
          latencyBucket: s.usage.typicalLatencyBucket,
          imported: true,
          periodId: utcMonth(s.day),
        },
        condition: notExists,
      },
    ]);
  } catch (e) {
    if (e instanceof ConditionFailedError) return 'duplicate';
    throw e;
  }
  // Imported spend in the current enforcement month counts towards budget utilisation.
  if (utcMonth(s.day) === utcMonth(ctx.clock.now()) && s.usage.costMicroUsd > 0) await addSpent(ctx, s.agentId, s.stage, utcMonth(s.day), s.usage.costMicroUsd);
  await audit(ctx, { actor: { type: actor === 'system' ? 'system' : 'human', id: actor }, action: 'telemetry.import', target: { type: 'agent', id: s.agentId }, outcome: 'success', agentId: s.agentId, stage: s.stage, details: { day: s.day, source: s.source, runs: s.runs.started } });
  return 'imported';
}

async function addSpent(ctx: AppContext, agentId: string, stage: Stage, period: string, amount: number): Promise<void> {
  for (const key of [{ pk: 'BUDGET#org', sk: `PERIOD#${period}` }, { pk: `BUDGET#agent#${agentId}#${stage}`, sk: `PERIOD#${period}` }]) {
    for (let attempt = 0; attempt < 8; attempt++) {
      const c = await ctx.store.get('ledger', key.pk, key.sk);
      const base = c ?? { ...key, limitMicroUsd: 0, spentMicroUsd: 0, reservedMicroUsd: 0, revision: 0, ...(key.pk.startsWith('BUDGET#agent') ? { agentId, stage, gsi1pk: `BUDGETS#${period}`, gsi1sk: `${agentId}#${stage}` } : {}) };
      try {
        await ctx.store.put('ledger', { ...base, spentMicroUsd: (base.spentMicroUsd as number) + amount, revision: (base.revision as number) + 1 }, revisionIs(base.revision as number));
        break;
      } catch (e) {
        if (!(e instanceof ConditionFailedError)) throw e;
      }
    }
  }
}
