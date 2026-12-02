// SPDX-License-Identifier: Apache-2.0
// Model catalogue status and preflight. Preflight uses metadata APIs only; the control
// plane never holds inference permissions.
import type { AppContext } from '../ports';
import { AcpError, notFound } from '../errors';
import { audit } from './audit';
import { loadActiveConfig } from './config';
import { modelApproval } from './gateway';

export async function listModels(ctx: AppContext) {
  const config = await loadActiveConfig(ctx);
  const out = [];
  for (const m of config.models.models) {
    const pf = await ctx.store.get('registry', `MODEL#${m.id}`, 'PREFLIGHT');
    const approval = await modelApproval(ctx, config, m);
    out.push({
      ...m,
      preflight: pf ? { ok: pf.ok, checkedAt: pf.checkedAt, modelId: pf.modelId, checks: pf.checks, stale: pf.modelId !== m.modelId } : null,
      usable: approval.approved,
      blockedReason: approval.approved ? null : approval.reason,
      blockedMessage: approval.approved ? null : approval.message,
    });
  }
  return { models: out, inferenceMode: config.deployment.inferenceMode, budgetsConfirmed: config.budgets.confirmedByAdministrator };
}

export async function preflightModel(ctx: AppContext, modelRef: string, actor: string) {
  const config = await loadActiveConfig(ctx);
  const m = config.models.models.find((x) => x.id === modelRef);
  if (!m) throw notFound('model');
  let result;
  if (m.provider === 'synthetic-demo') {
    result = { ok: true, modelId: m.modelId, checks: [{ name: 'synthetic', ok: true, detail: 'synthetic demo provider requires no AWS model access' }] };
  } else {
    if (!ctx.modelInspector) throw new AcpError('dependency_unavailable', 'model inspector unavailable', { status: 503 });
    if (m.modelId.startsWith('REPLACE_')) throw new AcpError('validation_failed', 'configure a verified model ID before preflight', { status: 422 });
    result = await ctx.modelInspector.preflight(m.modelId, m.inferenceRegion, m.inferenceProfileArn);
    const pricingKnown = m.pricing.inputMicroUsdPerMillionTokens !== null && m.pricing.outputMicroUsdPerMillionTokens !== null;
    result.checks.push({ name: 'pricing', ok: pricingKnown, detail: pricingKnown ? `pricing effective ${m.pricing.effectiveDate ?? 'unspecified'}` : 'pricing unknown: budget-controlled inference blocked' });
    if (m.crossRegionInference) result.checks.push({ name: 'routing', ok: true, detail: `cross-region destinations disclosed: ${(m.crossRegionDestinations ?? []).join(', ')}` });
    result.ok = result.ok && pricingKnown;
  }
  const checkedAt = ctx.clock.now().toISOString();
  await ctx.store.put('registry', { pk: `MODEL#${m.id}`, sk: 'PREFLIGHT', modelRef: m.id, modelId: m.modelId, inferenceProfileArn: m.inferenceProfileArn ?? null, ok: result.ok, checks: result.checks, checkedAt, checkedBy: actor });
  await audit(ctx, { actor: { type: 'human', id: actor }, action: 'model.preflight', target: { type: 'model', id: m.id }, outcome: result.ok ? 'success' : 'failed', details: { modelId: m.modelId } });
  return { ...result, checkedAt };
}
