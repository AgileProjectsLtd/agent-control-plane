// SPDX-License-Identifier: Apache-2.0
// Shared setup for direct (non-HTTP) domain-service tests. In-memory store and simulated adapters only:
// nothing here is AWS evidence.
import { createHarness, type Harness } from '../../../scripts/local/harness';
import { agentCardMarkdown } from '../../../scripts/local/scenario';
import { ConditionFailedError } from '../src/errors';
import { resolveHumanPrincipal, type HumanPrincipal } from '../src/rbac';
import type { TableStore } from '../src/store';
import * as configService from '../src/services/config';
import * as registryService from '../src/services/registry';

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

/** Registers an agent directly through the registry service (no permissions document unless it is invoice-review). */
export async function registerAgent(h: Harness, id = 'invoice-review', opts: { businessUnitId?: string } = {}) {
  let md = agentCardMarkdown({ id, businessUnitId: opts.businessUnitId ?? 'finance' });
  if (id !== 'invoice-review') md = md.replace('permissionsRef: invoice-review-permissions\n', '');
  return registryService.registerAgent(h.ctx, md, 'owner');
}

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
