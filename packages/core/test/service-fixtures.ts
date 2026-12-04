// SPDX-License-Identifier: Apache-2.0
// Shared setup for direct (non-HTTP) domain-service tests. In-memory store only: nothing here is AWS evidence.
import { createHarness, type Harness } from '../../../scripts/local/harness';
import { agentCardMarkdown } from '../../../scripts/local/scenario';
import { ConditionFailedError } from '../src/errors';
import { resolveHumanPrincipal, type HumanPrincipal } from '../src/rbac';
import type { TableStore } from '../src/store';
import * as configService from '../src/services/config';
import * as registryService from '../src/services/registry';
import type { DailySummaryImport } from '../src/services/imports';

export { agentCardMarkdown };

/** A mutable test clock. */
export function testClock(start = '2026-12-02T10:00:00.000Z') {
  const state = { t: new Date(start).getTime() };
  return {
    now: () => new Date(state.t),
    set: (iso: string) => (state.t = new Date(iso).getTime()),
    advance: (ms: number) => (state.t += ms),
  };
}

export async function setup(opts: { clock?: { now(): Date } } = {}): Promise<Harness> {
  return createHarness({ clock: opts.clock });
}

/** Human principal for a seeded directory user, resolved against the active roles document. */
export async function principal(h: Harness, userId: string): Promise<HumanPrincipal> {
  const u = h.ctx.directory.users.get(userId);
  if (!u) throw new Error(`unknown user ${userId}`);
  const config = await configService.loadActiveConfig(h.ctx);
  return resolveHumanPrincipal({ sub: userId, username: userId, email: u.email, token_use: 'access', groups: u.groups }, config.roles);
}

export async function activeMarkdown(h: Harness, docId: string): Promise<string> {
  const docs = await configService.exportActive(h.ctx);
  const d = docs.find((x) => x.docId === docId);
  if (!d) throw new Error(`no active ${docId}`);
  return d.markdown;
}

/** Uploads and activates a revised configuration document directly through the config service. */
export async function activateDoc(h: Harness, markdown: string): Promise<void> {
  const { meta } = await configService.uploadRevision(h.ctx, markdown, 'admin');
  const manifest = await configService.getManifest(h.ctx);
  await configService.activate(h.ctx, [{ docId: meta.docId, revision: meta.revision }], manifest?.revision ?? 0, 'admin');
}

export async function editDoc(h: Harness, docId: string, edit: (md: string) => string): Promise<void> {
  await activateDoc(h, edit(await activeMarkdown(h, docId)));
}

/** Registers a draft agent directly through the registry service. */
export async function registerAgent(h: Harness, id = 'invoice-review', opts: { businessUnitId?: string; name?: string } = {}) {
  return registryService.registerAgent(h.ctx, agentCardMarkdown({ id, businessUnitId: opts.businessUnitId ?? 'finance', ...(opts.name ? { name: opts.name } : {}) }), 'owner');
}

/** One day of recorded activity for an agent, with overridable parts. */
export const summary = (agentId: string, day: string, extra: Partial<DailySummaryImport> = {}): DailySummaryImport => ({
  agentId,
  businessUnitId: 'finance',
  stage: 'production',
  day,
  source: 'external-import',
  runs: { started: 10, succeeded: 8, failed: 1, cancelled: 1, withIntervention: 2 },
  functional: { evaluated: 8, passed: 6 },
  business: { verified: 8, success: 4 },
  usage: { modelCalls: 20, inputTokens: 1000, outputTokens: 400, costMicroUsd: 250_000, modelRef: 'demo-model' },
  ...extra,
});

/**
 * Makes the next `n` calls of `method` on the store throw ConditionFailedError (simulated contention).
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

/** Captures a rejected promise's error for detailed assertions. */
export async function errorOf(p: Promise<unknown>): Promise<any> {
  try {
    await p;
  } catch (e) {
    return e;
  }
  throw new Error('expected promise to reject');
}
