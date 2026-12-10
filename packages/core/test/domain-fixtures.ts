// SPDX-License-Identifier: Apache-2.0
// A workspace with one person in each role, a card factory and the steps most domain tests repeat. Built on the
// shared world fixture: the real router and handlers over the in-memory store. Nothing here is AWS evidence.
import { expect } from 'vitest';
import type { ApprovalRecord, AuditEvent, BuiltinRole, UseCaseDetail } from '@acp/contracts';
import { ConditionFailedError } from '../src/errors';
import type { WorkspaceBinding } from '../src/http';
import { utcDay } from '../src/ids';
import { principalFor, type HumanPrincipal } from '../src/rbac';
import type { TableStore } from '../src/store';
import { listAudit } from '../src/services/audit';
import * as workspaces from '../src/services/workspaces';
import { DAY_MS, START, world, type Client, type Reply, type World } from './workspace-fixtures';

export { DAY_MS, START, errorOf } from './workspace-fixtures';
export type { Client, Reply, World } from './workspace-fixtures';

/** The founder holds every founder role; everyone else holds exactly the role they are named after. */
export const FOUNDER = 'founder';
export const PEOPLE: Record<string, BuiltinRole[]> = {
  admin: ['administrator'],
  ceo: ['ceo'],
  cfo: ['cfo'],
  cto: ['cto'],
  compliance: ['compliance'],
  owner: ['owner'],
  'other-owner': ['owner'],
};
export const emailOf = (userId: string) => `${userId}@example.org`;

export interface Org {
  w: World;
  workspaceId: string;
  /** The workspace's own context, for calling services directly. */
  ctx: WorkspaceBinding['ctx'];
  as(userId: string): Client;
  /** The principal the router would build for a member. */
  principal(userId: string): Promise<HumanPrincipal>;
  /** Audit events, newest first, since the workspace was created. */
  audit(filter?: { useCaseId?: string; action?: string }): Promise<AuditEvent[]>;
  /** Audit actions, oldest first (events at the same instant come in no particular order). */
  actions(useCaseId?: string): Promise<string[]>;
}

/** A workspace called Wattlebrook Veterinary Group (AUD) with a founder and one person in each role. */
export async function organisation(opts: { name?: string } = {}): Promise<Org> {
  const w = world();
  const workspaceId = await w.workspace(FOUNDER, opts.name ?? 'Wattlebrook Veterinary Group');
  for (const [userId, roles] of Object.entries(PEOPLE)) await w.join(workspaceId, FOUNDER, userId, roles);
  const record = (await workspaces.getWorkspace(w.root, workspaceId))!;
  const ctx = workspaces.workspaceContext(w.root, record);
  const org: Org = {
    w,
    workspaceId,
    ctx,
    as: (userId) => w.as(userId, workspaceId),
    async principal(userId) {
      const member = await workspaces.getMembership(w.root, workspaceId, userId);
      if (!member) throw new Error(`${userId} is not a member`);
      return principalFor({ userId, email: member.email }, member.roles);
    },
    async audit(filter = {}) {
      return (await listAudit(ctx, { from: utcDay(START), to: utcDay(w.clock.now()), limit: 200, ...filter })).items;
    },
    async actions(useCaseId) {
      return (await org.audit({ useCaseId })).map((e) => e.action).reverse();
    },
  };
  return org;
}

/** The fields of a register form. The owner is the person called `owner` unless told otherwise. */
export const card = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  name: 'Rostering assistant',
  type: 'assistant',
  provider: 'Example Provider',
  businessUnitId: 'whole-organisation',
  ownerName: 'Olive Owner',
  ownerEmail: emailOf('owner'),
  risk: 'low',
  purpose: 'Drafts the weekly roster for a manager to check.',
  dataCategories: ['internal'],
  ...extra,
});

/** Asserts the status and returns `data`. */
export function ok<T = any>(r: Reply, status = 200): T {
  expect(r.status, r.text).toBe(status);
  return r.body?.data as T;
}

/** Asserts a refusal and returns the error body. */
export function refused(r: Reply, status: number, code?: string): { code: string; message: string; details?: any; requestId: string; retryable: boolean } {
  expect(r.status, r.text).toBe(status);
  if (code) expect(r.body.error.code).toBe(code);
  return r.body.error;
}

export const pathOf = (id: string, rest = '') => `/api/v1/use-cases/${id}${rest}`;

/** Registers a use case as the IT lead (or `by`) and returns its detail. */
export async function register(org: Org, extra: Record<string, unknown> = {}, opts: { by?: string; alreadyInUse?: boolean; notes?: string } = {}): Promise<UseCaseDetail> {
  const body: Record<string, unknown> = { card: card(extra) };
  if (opts.alreadyInUse !== undefined) body.alreadyInUse = opts.alreadyInUse;
  if (opts.notes !== undefined) body.notes = opts.notes;
  return ok(await org.as(opts.by ?? 'cto').post('/api/v1/use-cases', body), 201);
}

export async function assessed(org: Org, extra: Record<string, unknown> = {}): Promise<UseCaseDetail> {
  const u = await register(org, extra);
  ok(await org.as('cto').post(pathOf(u.useCaseId, '/assess')));
  return detail(org, u.useCaseId);
}

/** Asks for approval as the owner named on the card. */
export async function requestApproval(org: Org, useCaseId: string, body: Record<string, unknown> = {}, by = 'owner'): Promise<ApprovalRecord> {
  return ok(await org.as(by).post(pathOf(useCaseId, '/approvals'), body), 201);
}

/** Every role still waiting signs, each by the person named after it. Returns the final record. */
export async function signAll(org: Org, approval: ApprovalRecord): Promise<ApprovalRecord> {
  let current = approval;
  for (const s of approval.signoffs) current = ok(await org.as(s.role).post(`/api/v1/approvals/${approval.approvalId}/decide`, { decision: 'approve' }));
  return current;
}

export async function approved(org: Org, extra: Record<string, unknown> = {}): Promise<UseCaseDetail> {
  const u = await assessed(org, extra);
  expect((await signAll(org, await requestApproval(org, u.useCaseId))).state).toBe('approved');
  return detail(org, u.useCaseId);
}

export async function live(org: Org, extra: Record<string, unknown> = {}): Promise<UseCaseDetail> {
  const u = await approved(org, extra);
  ok(await org.as('cto').post(pathOf(u.useCaseId, '/go-live')));
  return detail(org, u.useCaseId);
}

export const detail = async (org: Org, useCaseId: string, by = 'cto'): Promise<UseCaseDetail> => ok(await org.as(by).get(pathOf(useCaseId)));

/** Switches rules on or off as the Compliance lead. */
export async function setRules(org: Org, rules: Record<string, boolean>): Promise<void> {
  ok(await org.as('compliance').put('/api/v1/rules', { rules: Object.entries(rules).map(([id, enabled]) => ({ id, enabled })) }));
}

/** A valid benefit claim body. */
export const benefitBody = (attributionRef: string, extra: Record<string, unknown> = {}) => ({
  type: 'avoided_cost',
  periodStart: '2026-11-01',
  periodEnd: '2026-11-30',
  quantity: 10,
  unit: 'invoices',
  unitValueMicros: 2_000_000,
  evidence: 'Ticket sample reviewed by finance.',
  assumptions: 'Each invoice saves two dollars of clerk time.',
  attributionRef,
  ...extra,
});

/**
 * Makes the next `n` calls of `method` on the store fail their condition (simulated contention).
 * Returns a counter of the injected failures.
 */
export function failNext(store: TableStore, method: 'put' | 'transact' | 'delete', n: number, when: (args: unknown[]) => boolean = () => true) {
  const original = (store[method] as (...a: unknown[]) => Promise<void>).bind(store);
  const state = { remaining: n, injected: 0 };
  (store as unknown as Record<string, unknown>)[method] = async (...args: unknown[]) => {
    if (state.remaining > 0 && when(args)) {
      state.remaining--;
      state.injected++;
      throw new ConditionFailedError(0);
    }
    return original(...args);
  };
  return state;
}

/** Runs `before` once, just ahead of the next call of `method` on the store (a concurrent writer getting in first). */
export function beforeNext(store: TableStore, method: 'put' | 'transact', before: () => Promise<void>): void {
  const original = (store[method] as (...a: unknown[]) => Promise<void>).bind(store);
  let done = false;
  (store as unknown as Record<string, unknown>)[method] = async (...args: unknown[]) => {
    if (!done) {
      done = true;
      (store as unknown as Record<string, unknown>)[method] = original;
      await before();
    }
    return original(...args);
  };
}

/** Moves the clock forward by whole days. */
export const days = (org: Org, n: number) => org.w.clock.advance(n * DAY_MS);
/** Moves the clock forward a second, so that what happens next sorts after what came before. */
export const tick = (org: Org) => org.w.clock.advance(1000);
