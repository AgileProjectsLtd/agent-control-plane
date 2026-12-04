// SPDX-License-Identifier: Apache-2.0
// Direct tests of the agent registry: registering and editing Agent Cards, listing and the views built from an entry.
import { describe, expect, it } from 'vitest';
import * as lifecycleService from '../src/services/lifecycle';
import * as registryService from '../src/services/registry';
import * as configService from '../src/services/config';
import { importDailySummary } from '../src/services/imports';
import { listAudit } from '../src/services/audit';
import { agentCardMarkdown, errorOf, failNext, registerAgent, setup, summary, testClock } from './service-fixtures';

const TODAY = '2026-12-02';
const seeded = () => setup({ clock: testClock(`${TODAY}T10:00:00.000Z`) });
const auditOf = async (h: Awaited<ReturnType<typeof setup>>, action: string) => (await listAudit(h.ctx, { from: TODAY, to: TODAY, action, limit: 100 }, () => true)).items;

describe('registry: register', () => {
  it('stores a draft entry from the Agent Card and audits it', async () => {
    const h = await seeded();
    const a = await registryService.registerAgent(h.ctx, agentCardMarkdown(), 'owner', 'req-1');
    expect(a).toMatchObject({
      pk: 'AGENT#invoice-review',
      sk: 'META',
      gsi1pk: 'AGENTS',
      gsi1sk: 'finance#invoice-review',
      agentId: 'invoice-review',
      name: 'Invoice Review Agent',
      businessUnitId: 'finance',
      businessOwnerUserId: 'owner',
      technicalOwnerUserId: 'techowner',
      modelRefs: ['demo-model'],
      state: 'draft',
      revision: 1,
      cardRevision: 1,
      createdAt: `${TODAY}T10:00:00.000Z`,
      updatedAt: `${TODAY}T10:00:00.000Z`,
      createdBy: 'owner',
    });
    expect(await registryService.getAgentItem(h.ctx, 'invoice-review')).toEqual(a);
    expect((await configService.listRevisions(h.ctx, 'agent-card.invoice-review')).map((r) => [r.revision, r.hash, r.author])).toEqual([[1, a.cardHash, 'owner']]);
    expect(await auditOf(h, 'agent.register')).toEqual([expect.objectContaining({ actor: { type: 'human', id: 'owner' }, agentId: 'invoice-review', afterHash: a.cardHash, requestId: 'req-1' })]);
  });

  it('rejects documents that are not a valid Agent Card', async () => {
    const h = await seeded();
    expect(await errorOf(registryService.registerAgent(h.ctx, '# no front matter', 'owner'))).toMatchObject({ code: 'validation_failed', message: 'Agent Card failed validation' });
    const budgets = (await configService.exportActive(h.ctx)).find((d) => d.docId === 'budgets')!.markdown;
    expect(await errorOf(registryService.registerAgent(h.ctx, budgets, 'owner'))).toMatchObject({ message: 'document is not an AgentCard' });
    expect(await registryService.listAgentItems(h.ctx)).toEqual([]);
  });

  it('rejects cards whose references or owners do not resolve', async () => {
    const h = await seeded();
    const badUnit = await errorOf(registryService.registerAgent(h.ctx, agentCardMarkdown({ businessUnitId: 'marketing' }), 'owner'));
    expect(badUnit).toMatchObject({ code: 'validation_failed', message: 'Agent Card references are invalid' });
    expect(badUnit.details.issues.length).toBeGreaterThan(0);
    const badModel = await errorOf(registryService.registerAgent(h.ctx, agentCardMarkdown().replace('demo-model', 'no-such-model'), 'owner'));
    expect(badModel).toMatchObject({ message: 'Agent Card references are invalid' });
    expect(await errorOf(registryService.registerAgent(h.ctx, agentCardMarkdown({ businessOwner: 'ghost' }), 'owner'))).toMatchObject({ code: 'validation_failed', message: 'businessOwnerUserId does not resolve to an active user' });
    h.ctx.directory.users.get('techowner')!.enabled = false;
    expect(await errorOf(registryService.registerAgent(h.ctx, agentCardMarkdown(), 'owner'))).toMatchObject({ message: 'technicalOwnerUserId does not resolve to an active user' });
    expect(await registryService.listAgentItems(h.ctx)).toEqual([]);
    // Without an identity directory, owners are recorded as written.
    const a = await registryService.registerAgent({ ...h.ctx, directory: undefined }, agentCardMarkdown({ businessOwner: 'ghost' }), 'owner');
    expect(a.businessOwnerUserId).toBe('ghost');
  });

  it('refuses a second entry with the same id', async () => {
    const h = await seeded();
    await registerAgent(h);
    expect(await errorOf(registryService.registerAgent(h.ctx, agentCardMarkdown({ name: 'Another Name' }), 'cto'))).toMatchObject({ code: 'conflict', status: 409, message: 'agent invoice-review already exists' });
    expect((await registryService.requireAgent(h.ctx, 'invoice-review')).name).toBe('Invoice Review Agent');
    expect(await errorOf(registryService.requireAgent(h.ctx, 'ghost'))).toMatchObject({ code: 'not_found', message: 'agent not found' });
    expect(await registryService.getAgentItem(h.ctx, 'ghost')).toBeUndefined();
  });
});

describe('registry: edit', () => {
  it('saves a new card revision against the expected revision', async () => {
    const clock = testClock(`${TODAY}T10:00:00.000Z`);
    const h = await setup({ clock });
    const a = await registerAgent(h);
    clock.advance(60_000);
    const md = agentCardMarkdown({ name: 'Invoice Checker', businessUnitId: 'operations' });
    const next = await registryService.updateAgentCard(h.ctx, 'invoice-review', md, 1, 'techowner', 'req-2');
    expect(next).toMatchObject({ name: 'Invoice Checker', businessUnitId: 'operations', gsi1sk: 'operations#invoice-review', state: 'draft', revision: 2, cardRevision: 2, createdAt: a.createdAt, updatedAt: `${TODAY}T10:01:00.000Z` });
    expect(next.cardHash).not.toBe(a.cardHash);
    expect((await registryService.loadCard(h.ctx, 'invoice-review', 2, next.cardHash)).markdown).toBe(md);
    expect((await registryService.loadCard(h.ctx, 'invoice-review', 1, a.cardHash)).card.name).toBe('Invoice Review Agent');
    expect(await auditOf(h, 'agent.card.update')).toEqual([expect.objectContaining({ actor: { type: 'human', id: 'techowner' }, beforeHash: a.cardHash, afterHash: next.cardHash, requestId: 'req-2' })]);
  });

  it('refuses stale revisions, id changes, invalid cards, retired entries and unknown agents', async () => {
    const h = await seeded();
    await registerAgent(h);
    expect(await errorOf(registryService.updateAgentCard(h.ctx, 'ghost', agentCardMarkdown(), 1, 'owner'))).toMatchObject({ code: 'not_found' });
    const stale = await errorOf(registryService.updateAgentCard(h.ctx, 'invoice-review', agentCardMarkdown({ name: 'Renamed' }), 4, 'owner'));
    expect(stale).toMatchObject({ code: 'conflict', message: 'agent revision is 1, expected 4', details: { currentRevision: 1 } });
    expect(await errorOf(registryService.updateAgentCard(h.ctx, 'invoice-review', agentCardMarkdown({ id: 'other-id' }), 1, 'owner'))).toMatchObject({ code: 'validation_failed', message: 'Agent Card id cannot change' });
    expect(await errorOf(registryService.updateAgentCard(h.ctx, 'invoice-review', 'not a card', 1, 'owner'))).toMatchObject({ message: 'Agent Card failed validation' });
    expect(await errorOf(registryService.updateAgentCard(h.ctx, 'invoice-review', agentCardMarkdown({ businessUnitId: 'marketing' }), 1, 'owner'))).toMatchObject({ message: 'Agent Card references are invalid' });
    expect(await errorOf(registryService.updateAgentCard(h.ctx, 'invoice-review', agentCardMarkdown({ technicalOwner: 'ghost' }), 1, 'owner'))).toMatchObject({ message: 'technicalOwnerUserId does not resolve to an active user' });
    expect(await registryService.requireAgent(h.ctx, 'invoice-review')).toMatchObject({ revision: 1, cardRevision: 1 });
    await lifecycleService.retireAgent(h.ctx, 'invoice-review', 'cto');
    expect(await errorOf(registryService.updateAgentCard(h.ctx, 'invoice-review', agentCardMarkdown({ name: 'Renamed' }), 2, 'owner'))).toMatchObject({ code: 'conflict', message: 'retired agents cannot be edited' });
  });

  it('reports a concurrent modification between the read and the write', async () => {
    const h = await seeded();
    await registerAgent(h);
    failNext(h.ctx.store, 'put', 1, ([table]) => table === 'registry');
    expect(await errorOf(registryService.updateAgentCard(h.ctx, 'invoice-review', agentCardMarkdown({ name: 'Renamed' }), 1, 'owner'))).toMatchObject({ code: 'conflict', message: 'agent was modified concurrently' });
  });

  it('keeps an edit and a lifecycle decision consistent through the shared revision', async () => {
    const h = await seeded();
    await registerAgent(h);
    await lifecycleService.activateAgent(h.ctx, 'invoice-review', 'owner');
    expect(await errorOf(registryService.updateAgentCard(h.ctx, 'invoice-review', agentCardMarkdown({ name: 'Renamed' }), 1, 'owner'))).toMatchObject({ details: { currentRevision: 2 } });
    const next = await registryService.updateAgentCard(h.ctx, 'invoice-review', agentCardMarkdown({ name: 'Renamed' }), 2, 'owner');
    expect(next).toMatchObject({ state: 'active', name: 'Renamed', revision: 3 });
  });
});

describe('registry: state changes', () => {
  it('bumps the revision and timestamp, and leaves the entry alone for a no-op', async () => {
    const clock = testClock(`${TODAY}T10:00:00.000Z`);
    const h = await setup({ clock });
    await registerAgent(h);
    clock.advance(5_000);
    const same = await registryService.mutateAgent(h.ctx, 'invoice-review', () => null);
    expect(same).toMatchObject({ revision: 1, updatedAt: `${TODAY}T10:00:00.000Z` });
    const changed = await registryService.mutateAgent(h.ctx, 'invoice-review', (a) => ({ ...a, state: 'active' }));
    expect(changed).toMatchObject({ state: 'active', revision: 2, updatedAt: `${TODAY}T10:00:05.000Z` });
    expect(await errorOf(registryService.mutateAgent(h.ctx, 'ghost', (a) => a))).toMatchObject({ code: 'not_found' });
  });

  it('retries under contention and gives up with a retryable conflict', async () => {
    const h = await seeded();
    await registerAgent(h);
    const some = failNext(h.ctx.store, 'put', 4, ([table]) => table === 'registry');
    expect(await registryService.mutateAgent(h.ctx, 'invoice-review', (a) => ({ ...a, state: 'active' }))).toMatchObject({ state: 'active', revision: 2 });
    expect(some.injected).toBe(4);
    failNext(h.ctx.store, 'put', 5, ([table]) => table === 'registry');
    expect(await errorOf(registryService.mutateAgent(h.ctx, 'invoice-review', (a) => ({ ...a, state: 'retired' })))).toMatchObject({ code: 'conflict', status: 409, retryable: true, message: 'agent update contention; retry' });
    expect((await registryService.requireAgent(h.ctx, 'invoice-review')).state).toBe('active');
  });
});

describe('registry: list and views', () => {
  it('lists entries ordered by business unit then id', async () => {
    const h = await seeded();
    await registerAgent(h, 'zeta');
    await registerAgent(h, 'ops-b', { businessUnitId: 'operations' });
    await registerAgent(h, 'alpha');
    expect((await registryService.listAgentItems(h.ctx)).map((a) => a.agentId)).toEqual(['alpha', 'zeta', 'ops-b']);
  });

  it('summarises an entry without storage keys or internal fields, labelled as declared', async () => {
    const h = await seeded();
    await registerAgent(h);
    const { agent } = await lifecycleService.suspendAgent(h.ctx, 'invoice-review', 'incident 42', 'cto');
    expect(registryService.coverageOf(agent)).toBe('declared');
    const s = registryService.toSummary(agent) as unknown as Record<string, unknown>;
    expect(s).toMatchObject({ agentId: 'invoice-review', name: 'Invoice Review Agent', state: 'suspended', suspendedReason: 'incident 42', coverage: 'declared', revision: 2 });
    for (const hidden of ['pk', 'sk', 'gsi1pk', 'gsi1sk', 'createdBy', 'previousState', 'suspendedAt']) expect(s, hidden).not.toHaveProperty(hidden);
    // The stored item is not altered by building the view.
    expect(agent).toMatchObject({ pk: 'AGENT#invoice-review', createdBy: 'owner', previousState: 'draft' });
  });

  it('adds the card, its Markdown and the last recorded activity day to the detail view', async () => {
    const h = await seeded();
    const a = await registerAgent(h);
    const before = await registryService.toDetail(h.ctx, a);
    expect(before).toMatchObject({ agentId: 'invoice-review', coverage: 'declared', purpose: 'Review invoice data and prepare an exception summary.', card: { id: 'invoice-review', budgetRef: 'standard-agent' }, cardMarkdown: agentCardMarkdown() });
    expect(before.lastActivityDay).toBeUndefined();
    await importDailySummary(h.ctx, summary('invoice-review', '2026-11-28'));
    expect((await registryService.toDetail(h.ctx, a)).lastActivityDay).toBe('2026-11-28');
    // A card whose stored content no longer matches the entry fails closed.
    expect(await errorOf(registryService.toDetail(h.ctx, { ...a, cardHash: 'f'.repeat(64) }))).toMatchObject({ code: 'config_invalid' });
  });
});
