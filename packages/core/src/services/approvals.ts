// SPDX-License-Identifier: Apache-2.0
// Approvals: a recorded decision about a use case (may it be used?) or about an exception to a rule for one use
// case. The rules in force decide which roles must sign. Every listed role signs; one rejection rejects.
import { EXCEPTION_RULES, ROLE_DEFINITIONS, ruleDefinition, type ApprovalKind, type ApprovalRecord, type ApprovalSignoff, type RuleId } from '@acp/contracts';
import type { AppContext } from '../ports';
import type { HumanPrincipal } from '../rbac';
import { AcpError, conflict, forbidden, invalid, notFound } from '../errors';
import { prefixedId } from '../ids';
import { notExists, orConflict, revisionIs, type Item, type TransactOp } from '../store';
import { audit, byHuman, stripKeys } from './audit';
import { loadActiveConfig } from './config';
import { approvalOf, listApprovalRecords, requireUseCase, useCaseKey, type UseCaseItem } from './registry';
import { approvalScope, enabledRules, flagsFor, requiredSignoffs } from './rules';

const approvalKey = (approvalId: string) => ({ pk: `APPROVAL#${approvalId}`, sk: 'META' });
/** One open request of each kind per use case: this item exists exactly while one is pending. */
const pendingKey = (useCaseId: string, kind: ApprovalKind, ruleId?: RuleId) => ({ pk: `USECASE#${useCaseId}`, sk: `PENDING#${kind}${ruleId ? `#${ruleId}` : ''}` });

const comment = (v: unknown): string | undefined => {
  if (v === undefined || v === null || v === '') return undefined;
  if (typeof v !== 'string' || v.length > 2000) throw invalid('comment must be text of at most 2000 characters');
  return v.trim() || undefined;
};
const roleLabels = (signoffs: ApprovalSignoff[]) => signoffs.filter((s) => !s.decision).map((s) => ROLE_DEFINITIONS[s.role].label).join(', ');

export async function listApprovals(ctx: AppContext, filter: { useCaseId?: string; state?: string } = {}): Promise<ApprovalRecord[]> {
  return (await listApprovalRecords(ctx)).filter((a) => (!filter.useCaseId || a.useCaseId === filter.useCaseId) && (!filter.state || a.state === filter.state));
}

/** Asks for a use case to be approved, or for an exception to one rule for it. */
export async function requestApproval(ctx: AppContext, p: HumanPrincipal, useCaseId: string, body: Record<string, unknown>, requestId?: string): Promise<ApprovalRecord> {
  const kind = (body.kind ?? 'use_case') as ApprovalKind;
  if (kind !== 'use_case' && kind !== 'exception') throw invalid('kind must be use_case or exception');
  const useCase = await requireUseCase(ctx, useCaseId);
  if (useCase.state === 'retired') throw conflict('this use case is retired');
  const rules = enabledRules((await loadActiveConfig(ctx)).rules);
  const status = approvalOf(useCase, await listApprovalRecords(ctx));
  let ruleId: RuleId | undefined;
  if (kind === 'use_case') {
    if (useCase.state === 'idea') throw conflict('assess this use case before asking for approval');
    if (status.approval === 'approved' && status.approvalCurrent) throw conflict('this use case is already approved');
  } else {
    ruleId = body.ruleId as RuleId;
    if (!EXCEPTION_RULES.includes(ruleId)) throw invalid(`an exception can be requested for: ${EXCEPTION_RULES.join(', ')}`);
    if (status.exceptions.has(ruleId)) throw conflict('this use case already has an approved exception to that rule');
    if (!flagsFor(useCase, status.approval, rules).some((f) => f.ruleId === ruleId)) throw conflict(`this use case does not break the rule "${ruleDefinition(ruleId)!.label}"`);
  }
  const now = ctx.clock.now().toISOString();
  const record: ApprovalRecord = {
    approvalId: prefixedId('apr', ctx.clock.now().getTime()),
    useCaseId,
    useCaseName: useCase.name,
    kind,
    ruleId,
    state: 'pending',
    requestedBy: p.userId,
    requestedAt: now,
    comment: comment(body.comment),
    signoffs: requiredSignoffs(kind, useCase, rules).map((role) => ({ role })),
    cardHash: useCase.cardHash,
    scope: kind === 'use_case' ? approvalScope(useCase) : undefined,
  };
  await orConflict(
    ctx.store.transact([
      { type: 'put', table: 'registry', item: { ...approvalKey(record.approvalId), gsi1pk: 'APPROVALS', gsi1sk: `${now}#${record.approvalId}`, ...record, revision: 1 }, condition: notExists },
      { type: 'put', table: 'registry', item: { ...pendingKey(useCaseId, kind, ruleId), approvalId: record.approvalId }, condition: notExists },
      // The card the approvers will read is the one the request was made against.
      { type: 'check', table: 'registry', ...useCaseKey(useCaseId), condition: revisionIs(useCase.revision) },
    ]),
    () => conflict('there is already an open request for this, or the use case has just changed; reload and try again'),
  );
  await audit(ctx, { actor: byHuman(p.userId), action: 'approval.request', target: { type: 'approval', id: record.approvalId }, outcome: 'success', useCaseId, requestId, details: { kind, ruleId: ruleId ?? null, signoffs: record.signoffs.map((s) => s.role).join(',') } });
  return record;
}

async function loadPending(ctx: AppContext, approvalId: string): Promise<Item & ApprovalRecord & { revision: number }> {
  const item = await ctx.store.get('registry', `APPROVAL#${approvalId}`, 'META');
  if (!item) throw notFound('approval request');
  if (item.state !== 'pending') throw conflict(`this request has already been ${item.state as string}`);
  return item as Item & ApprovalRecord & { revision: number };
}

const toRecord = (item: Item): ApprovalRecord => {
  const { revision: _r, ...rest } = stripKeys(item) as Record<string, unknown>;
  return rest as unknown as ApprovalRecord;
};

/**
 * Signs off or rejects a request. The person signs every open line for a role they hold. When the last line is
 * signed the request is approved, and an assessed use case becomes approved.
 */
export async function decide(ctx: AppContext, p: HumanPrincipal, approvalId: string, body: Record<string, unknown>, requestId?: string): Promise<ApprovalRecord> {
  const decision = body.decision;
  if (decision !== 'approve' && decision !== 'reject') throw invalid('decision must be approve or reject');
  const note = comment(body.comment);
  if (decision === 'reject' && !note) throw invalid('say why the request is rejected');
  const current = await loadPending(ctx, approvalId);
  const mine = current.signoffs.filter((s) => !s.decision && p.roles.includes(s.role));
  if (mine.length === 0) throw forbidden(`this request is waiting for: ${roleLabels(current.signoffs)}`);
  const rules = enabledRules((await loadActiveConfig(ctx)).rules);
  if (rules.has('independent_approval') && current.requestedBy === p.userId) {
    throw new AcpError('self_approval_forbidden', 'you asked for this approval, so someone else has to sign it off (rule: nobody approves their own request)', { details: { ruleId: 'independent_approval' } });
  }
  const now = ctx.clock.now().toISOString();
  const signoffs = current.signoffs.map((s) => (!s.decision && p.roles.includes(s.role) ? { ...s, decision, by: p.userId, at: now, comment: note } : s)) as ApprovalSignoff[];
  const state = decision === 'reject' ? 'rejected' : signoffs.every((s) => s.decision === 'approve') ? 'approved' : 'pending';
  const next = { ...current, signoffs, state, decidedAt: state === 'pending' ? undefined : now, revision: current.revision + 1 };
  const ops: TransactOp[] = [{ type: 'put', table: 'registry', item: next, condition: revisionIs(current.revision) }];
  if (state !== 'pending') {
    ops.push({ type: 'delete', table: 'registry', ...pendingKey(current.useCaseId, current.kind, current.ruleId) });
    const useCase = await requireUseCase(ctx, current.useCaseId);
    if (state === 'approved' && current.kind === 'use_case') {
      if (useCase.cardHash !== current.cardHash) throw conflict('the card has changed since this was requested; ask for approval again');
      if (useCase.state === 'assessed') ops.push({ type: 'put', table: 'registry', item: { ...useCase, state: 'approved', revision: useCase.revision + 1, updatedAt: now } satisfies UseCaseItem, condition: revisionIs(useCase.revision) });
    }
  }
  await orConflict(ctx.store.transact(ops), () => conflict('this request or its use case was changed at the same time; reload and try again'));
  await audit(ctx, { actor: byHuman(p.userId), action: 'approval.decide', target: { type: 'approval', id: approvalId }, outcome: 'success', reason: decision, useCaseId: current.useCaseId, requestId, details: { state, roles: mine.map((s) => s.role).join(',') } });
  return toRecord(next);
}

/** The person who asked withdraws an open request. */
export async function withdraw(ctx: AppContext, p: HumanPrincipal, approvalId: string, requestId?: string): Promise<ApprovalRecord> {
  const current = await loadPending(ctx, approvalId);
  if (current.requestedBy !== p.userId) throw forbidden('only the person who asked can withdraw a request');
  const next = { ...current, state: 'withdrawn', decidedAt: ctx.clock.now().toISOString(), revision: current.revision + 1 };
  await orConflict(
    ctx.store.transact([
      { type: 'put', table: 'registry', item: next, condition: revisionIs(current.revision) },
      { type: 'delete', table: 'registry', ...pendingKey(current.useCaseId, current.kind, current.ruleId) },
    ]),
    () => conflict('this request was changed at the same time; reload and try again'),
  );
  await audit(ctx, { actor: byHuman(p.userId), action: 'approval.withdraw', target: { type: 'approval', id: approvalId }, outcome: 'success', useCaseId: current.useCaseId, requestId });
  return toRecord(next);
}

