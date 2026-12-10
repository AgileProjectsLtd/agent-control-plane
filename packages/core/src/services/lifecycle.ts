// SPDX-License-Identifier: Apache-2.0
// Lifecycle steps: idea → assessed → approved → live ⇄ paused → retired. These are recorded decisions. For an
// entry linked to an agent in the installation's AWS account, pausing or retiring also switches that agent off at
// AWS and resuming switches it back on (./agents); such an entry can be paused before it is live, and resuming
// returns it to the stage it was at. For every other entry nothing here touches the tool.
// A decision is recorded first and stays recorded even when AWS could not be changed: the reply and the entry
// then say "not applied at AWS".
import type { AtAwsOutcome } from '@acp/contracts';
import type { AppContext } from '../ports';
import { conflict, invalid, ruleBlocked } from '../errors';
import { applyDecision } from './agents';
import { audit, byHuman } from './audit';
import { loadActiveConfig } from './config';
import { listUseCaseItems, mutateUseCase, requireUseCase, type UseCaseItem } from './registry';
import { enabledRules } from './rules';

export const PAUSE_NOTICE = 'Recorded as paused. Agent Control Plane is not connected to the tool, so it has not been switched off: do that with its provider or owner.';
const BULK_NOTICE = 'Recorded as paused. Entries that are not linked to an AWS agent have not been switched off: do that with their provider or owner.';

const rulesInForce = async (ctx: AppContext) => enabledRules((await loadActiveConfig(ctx)).rules);
const record = (ctx: AppContext, action: string, useCaseId: string, actor: string, requestId?: string, reason?: string) =>
  audit(ctx, { actor: byHuman(actor), action, target: { type: 'use_case', id: useCaseId }, outcome: 'success', useCaseId, requestId, reason });

/** Records that someone has looked at an idea: what it is for, what it handles and how risky it is. */
export async function assessUseCase(ctx: AppContext, useCaseId: string, actor: string, requestId?: string): Promise<UseCaseItem> {
  const current = await requireUseCase(ctx, useCaseId);
  if (current.state !== 'idea') throw conflict(`only an idea can be assessed; this use case is ${current.state}`);
  if (!current.ownerEmail && (await rulesInForce(ctx)).has('owner_required')) throw ruleBlocked('owner_required', 'name an owner with an email address before this use case is assessed');
  const useCase = await mutateUseCase(ctx, useCaseId, (a) => (a.state === 'idea' ? { ...a, state: 'assessed' } : null));
  await record(ctx, 'useCase.assess', useCaseId, actor, requestId);
  return useCase;
}

/** Records that a use case is now in use. With the approval rule on, only an approved use case can go live. */
export async function goLive(ctx: AppContext, useCaseId: string, actor: string, requestId?: string): Promise<UseCaseItem> {
  const current = await requireUseCase(ctx, useCaseId);
  if (current.state === 'live') return current;
  if (current.state === 'paused') throw conflict('this use case is paused; resume it instead');
  if (current.state === 'retired') throw conflict('this use case is retired');
  if (current.state !== 'approved' && (await rulesInForce(ctx)).has('approval_before_live')) throw ruleBlocked('approval_before_live', 'this use case needs to be approved before it goes live');
  const from = current.state;
  const useCase = await mutateUseCase(ctx, useCaseId, (a) => (a.state === from ? { ...a, state: 'live' } : null));
  await record(ctx, 'useCase.goLive', useCaseId, actor, requestId);
  return useCase;
}

export interface LifecycleOutcome {
  useCase: UseCaseItem;
  notice: string;
  atAws: AtAwsOutcome;
}

export async function pauseUseCase(ctx: AppContext, useCaseId: string, reason: unknown, actor: string, requestId?: string): Promise<LifecycleOutcome> {
  if (typeof reason !== 'string' || reason.trim().length < 3 || reason.length > 500) throw invalid('give a reason for pausing (3-500 characters)');
  let changed = false;
  const useCase = await mutateUseCase(ctx, useCaseId, (a) => {
    changed = false;
    if (a.state === 'paused') return null;
    if (a.state === 'retired') throw conflict('this use case is retired');
    // Before it is live there is normally nothing to pause. An entry linked to an AWS agent is the exception:
    // the agent can be taking requests whatever ACP says, and pausing is how it is switched off.
    if (a.state !== 'live' && !a.awsAgent) throw conflict(`only a live use case, or one linked to an AWS agent, can be paused; this one is ${a.state}`);
    changed = true;
    return { ...a, state: 'paused', pausedFrom: a.state === 'live' ? undefined : a.state, pausedReason: reason.trim(), pausedAt: ctx.clock.now().toISOString() };
  });
  // Pausing what is already paused changes nothing, so the trail does not record a second pause.
  if (!changed) return { useCase, notice: PAUSE_NOTICE, atAws: 'not_linked' };
  await record(ctx, 'useCase.pause', useCaseId, actor, requestId, reason.trim());
  return applyDecision(ctx, useCase, actor, requestId);
}

export async function resumeUseCase(ctx: AppContext, useCaseId: string, actor: string, requestId?: string): Promise<LifecycleOutcome> {
  const current = await requireUseCase(ctx, useCaseId);
  if (current.state !== 'paused') throw conflict('this use case is not paused');
  const useCase = await mutateUseCase(ctx, useCaseId, (a) => (a.state === 'paused' ? { ...a, state: a.pausedFrom ?? 'live', pausedFrom: undefined, pausedReason: undefined, pausedAt: undefined } : null));
  await record(ctx, 'useCase.resume', useCaseId, actor, requestId);
  return applyDecision(ctx, useCase, actor, requestId);
}

/** Retires a use case. Its card, figures and history are kept. */
export async function retireUseCase(ctx: AppContext, useCaseId: string, actor: string, requestId?: string): Promise<LifecycleOutcome> {
  let changed = false;
  const useCase = await mutateUseCase(ctx, useCaseId, (a) => {
    changed = a.state !== 'retired';
    return changed ? { ...a, state: 'retired', pausedFrom: undefined, pausedReason: undefined, pausedAt: undefined } : null;
  });
  if (!changed) return { useCase, notice: 'Already retired.', atAws: 'not_linked' };
  await record(ctx, 'useCase.retire', useCaseId, actor, requestId);
  return applyDecision(ctx, useCase, actor, requestId);
}

/** The owner (or the person who keeps the list) confirms the entry is still accurate. */
export async function reviewUseCase(ctx: AppContext, useCaseId: string, actor: string, requestId?: string): Promise<UseCaseItem> {
  const useCase = await mutateUseCase(ctx, useCaseId, (a) => {
    if (a.state === 'retired') throw conflict('this use case is retired');
    return { ...a, lastReviewedAt: ctx.clock.now().toISOString() };
  });
  await record(ctx, 'useCase.review', useCaseId, actor, requestId);
  return useCase;
}

/** Pauses every use case of one business unit or one provider that is live, or linked to an AWS agent, and that the caller may pause. */
export async function bulkPause(
  ctx: AppContext,
  selector: { businessUnitId?: unknown; provider?: unknown },
  reason: unknown,
  actor: string,
  canPause: (a: UseCaseItem) => boolean,
  requestId?: string,
): Promise<{ paused: string[]; skipped: string[]; notAppliedAtAws: string[]; notice: string }> {
  const { businessUnitId, provider } = selector;
  if ((businessUnitId === undefined) === (provider === undefined)) throw invalid('choose either a business unit or a provider');
  if (typeof (businessUnitId ?? provider) !== 'string') throw invalid('businessUnitId or provider must be text');
  if (typeof reason !== 'string' || reason.trim().length < 3 || reason.length > 500) throw invalid('give a reason for pausing (3-500 characters)');
  const matches = (await listUseCaseItems(ctx)).filter((a) => (businessUnitId !== undefined ? a.businessUnitId === businessUnitId : a.provider.toLowerCase() === (provider as string).toLowerCase()));
  const paused: string[] = [];
  const skipped: string[] = [];
  const notAppliedAtAws: string[] = [];
  let switchedOff = 0;
  for (const a of matches) {
    if (a.state === 'paused' || a.state === 'retired' || (a.state !== 'live' && !a.awsAgent)) continue;
    if (!canPause(a)) {
      skipped.push(a.useCaseId);
      continue;
    }
    const r = await pauseUseCase(ctx, a.useCaseId, reason, actor, requestId);
    paused.push(a.useCaseId);
    if (r.atAws === 'applied') switchedOff++;
    else if (r.atAws !== 'not_linked') notAppliedAtAws.push(a.useCaseId);
  }
  const atAws = [switchedOff > 0 ? `${switchedOff} linked AWS agent${switchedOff === 1 ? ' was' : 's were'} switched off at AWS.` : '', notAppliedAtAws.length > 0 ? `${notAppliedAtAws.length} could NOT be switched off at AWS: open ${notAppliedAtAws.length === 1 ? 'it' : 'each'} to see why and try again.` : ''].filter(Boolean).join(' ');
  return { paused, skipped, notAppliedAtAws, notice: atAws ? `${BULK_NOTICE} ${atAws}` : PAUSE_NOTICE };
}
