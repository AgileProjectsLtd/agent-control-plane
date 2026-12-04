// SPDX-License-Identifier: Apache-2.0
// Daily activity summaries. One summary records a day of activity for one agent stage, as entered or imported:
// a summary item in the runs day partition and a usage item in the ledger, both idempotent per agent, stage and day.
// Dashboards are computed from these and nothing else. Every summary is labelled with its source.
import type { Stage } from '@acp/contracts';
import type { AppContext } from '../ports';
import { invalid } from '../errors';
import { notExists, retryOnConflict, type TransactOp } from '../store';
import { audit } from './audit';
import { utcMonth } from '../ids';
import { counterContention, spendOps } from './budgets';
import { loadActiveConfig } from './config';
import { getAgentItem, loadCard } from './registry';

export interface DailySummaryImport {
  agentId: string;
  businessUnitId: string;
  stage: Stage;
  day: string; // YYYY-MM-DD (UTC)
  source: 'synthetic-demo' | 'external-import';
  runs: { started: number; succeeded: number; failed: number; cancelled: number; withIntervention: number };
  functional: { evaluated: number; passed: number };
  business: { verified: number; success: number };
  usage: { modelCalls: number; inputTokens: number; outputTokens: number; costMicroUsd: number; modelRef: string };
}

const nonNeg = (n: unknown) => Number.isSafeInteger(n) && (n as number) >= 0;

export async function importDailySummary(ctx: AppContext, s: DailySummaryImport, actor = 'system'): Promise<'imported' | 'duplicate'> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s.day)) throw invalid('day must be YYYY-MM-DD');
  const counts = [...Object.values(s.runs), ...Object.values(s.functional), ...Object.values(s.business), s.usage.modelCalls, s.usage.inputTokens, s.usage.outputTokens, s.usage.costMicroUsd];
  if (!counts.every(nonNeg)) throw invalid('all counts must be non-negative integers');
  if (s.runs.succeeded + s.runs.failed + s.runs.cancelled > s.runs.started) throw invalid('finished runs exceed started runs');
  const id = `import-${s.agentId}-${s.stage}-${s.day}`;
  const at = `${s.day}T23:59:59.000Z`;
  const period = utcMonth(s.day);
  const records: TransactOp[] = [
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
        costMicroUsd: s.usage.costMicroUsd,
        synthetic: s.source === 'synthetic-demo',
      },
      condition: notExists,
    },
  ];
  // Spend in the current month counts towards budget utilisation.
  let spend: (() => Promise<TransactOp[]>) | undefined;
  if (period === utcMonth(ctx.clock.now()) && s.usage.costMicroUsd > 0) {
    const agent = await getAgentItem(ctx, s.agentId);
    const budgetRef = agent ? (await loadCard(ctx, agent.agentId, agent.cardRevision, agent.cardHash)).card.budgetRef : undefined;
    const budgets = (await loadActiveConfig(ctx)).budgets;
    spend = () => spendOps(ctx, budgets, { agentId: s.agentId, stage: s.stage, budgetRef }, period, s.usage.costMicroUsd);
  }
  // The summary, its usage record, both budget counters and the last-activity marker commit together or not at
  // all, so a retry after a failure can never find the summary recorded and its spend missing.
  const imported = await retryOnConflict(
    async () => {
      if (await ctx.store.get('runs', `IMPORT#${id}`, 'META')) return false;
      const last = await ctx.store.get('registry', `AGENT#${s.agentId}`, 'ACTIVITY');
      const marker: TransactOp[] = !last || (last.lastDay as string) < s.day ? [{ type: 'put', table: 'registry', item: { pk: `AGENT#${s.agentId}`, sk: 'ACTIVITY', lastDay: s.day } }] : [];
      await ctx.store.transact([...records, ...(spend ? await spend() : []), ...marker]);
      return true;
    },
    { attempts: 8, exhausted: counterContention },
  );
  if (!imported) return 'duplicate';
  await audit(ctx, { actor: { type: actor === 'system' ? 'system' : 'human', id: actor }, action: 'activity.import', target: { type: 'agent', id: s.agentId }, outcome: 'success', agentId: s.agentId, stage: s.stage, details: { day: s.day, source: s.source } });
  return 'imported';
}
