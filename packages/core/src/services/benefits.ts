// SPDX-License-Identifier: Apache-2.0
// Benefit evidence and Finance validation. Capacity released stays non-cash unless Finance
// explicitly converts it. Corrections create new versions; earlier decisions are retained.
import { BENEFIT_TYPES, type BenefitRecord } from '@acp/contracts';
import type { AppContext } from '../ports';
import type { HumanPrincipal } from '../rbac';
import { AcpError, ConditionFailedError, conflict, invalid, notFound } from '../errors';
import { prefixedId } from '../ids';
import { notExists, queryAll, revisionIs, type Item } from '../store';
import { audit, stripKeys } from './audit';
import { loadActiveConfig } from './config';
import { requireAgent } from './registry';

const DATE = /^\d{4}-\d{2}-\d{2}$/;

export async function createBenefit(ctx: AppContext, agentId: string, body: Record<string, unknown>, actor: string): Promise<BenefitRecord> {
  const agent = await requireAgent(ctx, agentId);
  const type = body.type as BenefitRecord['type'];
  if (!BENEFIT_TYPES.includes(type)) throw invalid(`type must be one of ${BENEFIT_TYPES.join(', ')}`);
  for (const f of ['periodStart', 'periodEnd']) if (typeof body[f] !== 'string' || !DATE.test(body[f] as string)) throw invalid(`${f} must be YYYY-MM-DD`);
  if ((body.periodEnd as string) < (body.periodStart as string)) throw invalid('periodEnd precedes periodStart');
  if (typeof body.quantity !== 'number' || !Number.isFinite(body.quantity) || body.quantity < 0) throw invalid('quantity must be a non-negative number');
  if (typeof body.unit !== 'string' || body.unit.length < 1 || body.unit.length > 30) throw invalid('unit required');
  const unitValue = body.unitValueMicroUsd ?? null;
  if (unitValue !== null && (!Number.isSafeInteger(unitValue) || (unitValue as number) < 0)) throw invalid('unitValueMicroUsd must be a non-negative integer or null');
  for (const f of ['evidence', 'assumptions']) if (typeof body[f] !== 'string' || (body[f] as string).length < 3 || (body[f] as string).length > 4000) throw invalid(`${f} must be 3-4000 characters`);
  if (typeof body.attributionRef !== 'string' || !/^[A-Za-z0-9._:-]{3,100}$/.test(body.attributionRef)) throw invalid('attributionRef must be a unique reference (3-100 characters)');
  // Capacity, quality, risk and working-capital improvements are not P&L cash benefits unless
  // Finance explicitly converts them at validation (spec §11.3).
  const nonCash = type === 'capacity_released' || type === 'quality' || type === 'risk' || type === 'working_capital';
  let marginPercent: number | undefined;
  if (body.marginPercent !== undefined) {
    if (type !== 'revenue_uplift') throw invalid('marginPercent applies only to revenue_uplift');
    if (!Number.isInteger(body.marginPercent) || (body.marginPercent as number) < 0 || (body.marginPercent as number) > 100) throw invalid('marginPercent must be an integer 0-100');
    marginPercent = body.marginPercent as number;
  }
  if (type === 'revenue_uplift' && unitValue !== null && marginPercent === undefined) throw invalid('revenue_uplift requires marginPercent: benefit is recorded margin-adjusted, not as gross revenue');
  const gross = nonCash || unitValue === null ? null : Math.round((body.quantity as number) * (unitValue as number));
  const amount = gross === null ? null : marginPercent !== undefined ? Math.round((gross * marginPercent) / 100) : gross;
  const supersedes = typeof body.supersedes === 'string' ? body.supersedes : undefined;
  let version = 1;
  let prior: Item | undefined;
  if (supersedes) {
    prior = (await queryAll(ctx.store, 'registry', { pk: `AGENT#${agentId}`, skPrefix: `BENEFIT#${supersedes}#` }, 100)).pop();
    if (!prior) throw notFound('benefit to supersede');
    if (prior.state !== 'correction_requested' && prior.state !== 'rejected') throw conflict('only benefits returned for correction or rejected can be superseded');
    if (prior.attributionRef !== body.attributionRef) throw invalid('a correction must keep the same attributionRef');
    version = (prior.version as number) + 1;
  }
  const now = ctx.clock.now().toISOString();
  const benefitId = supersedes ?? prefixedId('ben');
  const record: BenefitRecord = {
    benefitId,
    agentId,
    businessUnitId: agent.businessUnitId,
    version,
    type,
    periodStart: body.periodStart as string,
    periodEnd: body.periodEnd as string,
    quantity: body.quantity as number,
    unit: body.unit as string,
    unitValueMicroUsd: unitValue as number | null,
    amountMicroUsd: amount,
    monetary: amount !== null,
    evidence: body.evidence as string,
    assumptions: body.assumptions as string,
    attributionRef: body.attributionRef as string,
    state: 'claimed',
    createdBy: actor,
    createdAt: now,
    supersedes: supersedes ? `${supersedes}#v${version - 1}` : undefined,
    ...(marginPercent !== undefined ? { marginPercent, grossAmountMicroUsd: gross } : {}),
  };
  const ops: Parameters<typeof ctx.store.transact>[0] = [
    { type: 'put', table: 'registry', item: { pk: `AGENT#${agentId}`, sk: `BENEFIT#${benefitId}#v${String(version).padStart(4, '0')}`, gsi1pk: 'BENEFITS', gsi1sk: `${now}#${benefitId}`, ...record, revision: 1 }, condition: notExists },
  ];
  if (!supersedes) ops.push({ type: 'put', table: 'registry', item: { pk: `BENEFITREF#${record.attributionRef}`, sk: 'LOCK', benefitId, agentId }, condition: notExists });
  else ops.push({ type: 'put', table: 'registry', item: { ...prior!, state: 'superseded', gsi1pk: 'BENEFITS#closed', revision: (prior!.revision as number) + 1 }, condition: revisionIs(prior!.revision as number) });
  try {
    await ctx.store.transact(ops);
  } catch (e) {
    if (e instanceof ConditionFailedError) throw conflict('attributionRef already used: duplicate benefit attribution is not permitted');
    throw e;
  }
  await audit(ctx, { actor: { type: 'human', id: actor }, action: 'benefit.create', target: { type: 'benefit', id: benefitId }, outcome: 'success', agentId, details: { type, version, amountMicroUsd: amount } });
  return record;
}

export async function listBenefits(ctx: AppContext, filter: { agentId?: string } = {}): Promise<BenefitRecord[]> {
  const items = filter.agentId
    ? await queryAll(ctx.store, 'registry', { pk: `AGENT#${filter.agentId}`, skPrefix: 'BENEFIT#' }, 2000)
    : await queryAll(ctx.store, 'registry', { index: 'gsi1', pk: 'BENEFITS' }, 5000);
  return items.map((i) => {
    const s = stripKeys(i) as Record<string, unknown>;
    delete s.revision;
    return s as unknown as BenefitRecord;
  });
}

export async function validateBenefit(ctx: AppContext, p: HumanPrincipal, benefitId: string, body: { decision: 'approve' | 'reject' | 'request_correction'; comment?: string; convertedAmountMicroUsd?: number | null }, scopeCheck: (b: BenefitRecord) => boolean): Promise<BenefitRecord> {
  if (!['approve', 'reject', 'request_correction'].includes(body?.decision)) throw invalid('decision must be approve, reject or request_correction');
  const all = (await queryAll(ctx.store, 'registry', { index: 'gsi1', pk: 'BENEFITS' }, 5000)).filter((i) => i.benefitId === benefitId);
  const current = all.sort((a, b) => (b.version as number) - (a.version as number))[0];
  if (!current || !scopeCheck(current as unknown as BenefitRecord)) throw notFound('benefit');
  if (current.state !== 'claimed') throw conflict(`benefit is ${current.state as string}`);
  const config = await loadActiveConfig(ctx);
  if ((config.organisation.requireIndependentBenefitValidator ?? true) && current.createdBy === p.userId) throw new AcpError('self_approval_forbidden', 'benefits must be validated by someone other than the author', { status: 403 });
  let converted: number | null | undefined = undefined;
  if (body.convertedAmountMicroUsd !== undefined && body.convertedAmountMicroUsd !== null) {
    if (!Number.isSafeInteger(body.convertedAmountMicroUsd) || body.convertedAmountMicroUsd < 0) throw invalid('convertedAmountMicroUsd must be a non-negative integer');
    if (body.decision !== 'approve') throw invalid('conversion only applies to approval');
    converted = body.convertedAmountMicroUsd;
  }
  const validation = { by: p.userId, at: ctx.clock.now().toISOString(), decision: body.decision, comment: body.comment?.slice(0, 2000), convertedAmountMicroUsd: converted ?? null };
  const state = body.decision === 'approve' ? 'validated' : body.decision === 'reject' ? 'rejected' : 'correction_requested';
  const monetary = (current.monetary as boolean) || (converted !== undefined && converted !== null);
  const next = { ...current, state, validation, monetary, gsi1pk: 'BENEFITS', revision: (current.revision as number) + 1 };
  try {
    await ctx.store.put('registry', next, revisionIs(current.revision as number));
  } catch (e) {
    if (e instanceof ConditionFailedError) throw conflict('benefit changed concurrently');
    throw e;
  }
  await audit(ctx, { actor: { type: 'human', id: p.userId }, action: 'benefit.validate', target: { type: 'benefit', id: benefitId }, outcome: 'success', reason: body.decision, agentId: current.agentId as string });
  const s = stripKeys(next) as Record<string, unknown>;
  delete s.revision;
  return s as unknown as BenefitRecord;
}

/** Finance confirms that a validated benefit was actually realised. Independent of the author. */
export async function realiseBenefit(ctx: AppContext, p: HumanPrincipal, benefitId: string, body: { comment?: string }, scopeCheck: (b: BenefitRecord) => boolean): Promise<BenefitRecord> {
  const all = (await queryAll(ctx.store, 'registry', { index: 'gsi1', pk: 'BENEFITS' }, 5000)).filter((i) => i.benefitId === benefitId);
  const current = all.sort((a, b) => (b.version as number) - (a.version as number))[0];
  if (!current || !scopeCheck(current as unknown as BenefitRecord)) throw notFound('benefit');
  if (current.state !== 'validated') throw conflict(`benefit is ${current.state as string}; only validated benefits can be marked realised`);
  if (current.createdBy === p.userId) throw new AcpError('self_approval_forbidden', 'benefits must be confirmed by someone other than the author', { status: 403 });
  const next = { ...current, state: 'realised', realisation: { by: p.userId, at: ctx.clock.now().toISOString(), comment: typeof body?.comment === 'string' ? body.comment.slice(0, 2000) : undefined }, revision: (current.revision as number) + 1 };
  try {
    await ctx.store.put('registry', next, revisionIs(current.revision as number));
  } catch (e) {
    if (e instanceof ConditionFailedError) throw conflict('benefit changed concurrently');
    throw e;
  }
  await audit(ctx, { actor: { type: 'human', id: p.userId }, action: 'benefit.realise', target: { type: 'benefit', id: benefitId }, outcome: 'success', agentId: current.agentId as string });
  const s = stripKeys(next) as Record<string, unknown>;
  delete s.revision;
  return s as unknown as BenefitRecord;
}
