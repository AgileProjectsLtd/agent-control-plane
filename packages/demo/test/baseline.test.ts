// SPDX-License-Identifier: Apache-2.0
// The fictional baseline every demo workspace is cloned from: deterministic, labelled synthetic and fixed in time.
import { describe, expect, it } from 'vitest';
import { InMemoryBlobStore, InMemoryTableStore, budgetService, importService, registryService, silentLogger } from '@acp/core';
import type { ModelCatalogueDocument } from '@acp/contracts';
import { validateMarkdown } from '@acp/config';
import { buildBaseline, cloneBaseline, historyFor, scopePrefix, workspaceContext, type Baseline } from '../src/index';
import { content } from './helpers';

const RELEASE = { version: '0.1.0-test', sourceCommit: null };
let cached: Promise<Baseline> | undefined;
const baseline = () => (cached ??= buildBaseline(content(), RELEASE));

const models = () => {
  const doc = content().configDocs.find((d) => d.docId === 'models')!;
  return (validateMarkdown(doc.markdown).document!.data as unknown as ModelCatalogueDocument).models;
};

describe('historyFor', () => {
  const profile = content().profiles[0]!;
  const card = content().cards.find((c) => c.card.id === profile.agentId)!.card;
  const pricing = { inputMicroUsdPerMillionTokens: 3_000_000, outputMicroUsdPerMillionTokens: 15_000_000 };

  it('is fixed for a profile and day, and differs between days', () => {
    const a = historyFor(profile, card, '2026-11-10', pricing);
    expect(historyFor(profile, card, '2026-11-10', pricing)).toEqual(a);
    expect(historyFor(profile, card, '2026-11-11', pricing)).not.toEqual(a);
  });

  it('produces an internally consistent, synthetic-labelled summary within the profile ranges', () => {
    for (const p of content().profiles) {
      const c = content().cards.find((x) => x.card.id === p.agentId)!.card;
      const s = historyFor(p, c, '2026-11-15', pricing);
      expect(s).toMatchObject({ agentId: p.agentId, businessUnitId: c.businessUnitId, stage: p.stage, source: 'synthetic-demo', day: '2026-11-15' });
      expect(s.runs.started).toBeGreaterThanOrEqual(p.history.runsPerDay[0]!);
      expect(s.runs.started).toBeLessThanOrEqual(p.history.runsPerDay[1]!);
      expect(s.runs.succeeded + s.runs.failed).toBe(s.runs.started);
      expect(s.functional).toEqual({ evaluated: s.runs.succeeded, passed: expect.any(Number) });
      expect(s.functional.passed).toBeLessThanOrEqual(s.runs.succeeded);
      expect(s.business.success).toBeLessThanOrEqual(s.functional.passed);
      expect(s.runs.withIntervention).toBeLessThanOrEqual(s.runs.succeeded);
      if (p.probabilities.humanReview === undefined) expect(s.runs.withIntervention).toBe(0);
      expect(s.usage.modelRef).toBe(p.model.primary);
      expect(Number.isSafeInteger(s.usage.costMicroUsd)).toBe(true);
    }
  });

  it('prices unknown rates at zero rather than guessing', () => {
    const s = historyFor(profile, card, '2026-11-10', { inputMicroUsdPerMillionTokens: null, outputMicroUsdPerMillionTokens: null });
    expect(s.usage.costMicroUsd).toBe(0);
    expect(s.usage.inputTokens).toBeGreaterThan(0);
  });
});

describe('buildBaseline', () => {
  it('builds the same content every time, apart from the build timestamp and generated ids', async () => {
    const a = await baseline();
    const b = await buildBaseline(content(), RELEASE);
    expect(a.virtualEpoch).toBe(new Date(content().seed.virtualEpoch).toISOString());
    for (const table of ['runs', 'ledger', 'aggregates'] as const) {
      const strip = (items: Baseline['items'][typeof table]) => (items ?? []).map(({ importedAt: _i, computedAt: _c, ...rest }) => rest);
      expect(strip(b.items[table])).toEqual(strip(a.items[table]));
    }
    expect((b.items.registry ?? []).length).toBe((a.items.registry ?? []).length);
  }, 120_000);

  it('holds every entry as active, one summary per entry and day, and nothing outside the fictional period', async () => {
    const base = await baseline();
    const agents = (base.items.registry ?? []).filter((i) => i.pk.startsWith('AGENT#') && i.sk === 'META');
    expect(agents).toHaveLength(16);
    expect(agents.every((a) => a.state === 'active')).toBe(true);
    const imports = (base.items.runs ?? []).filter((i) => i.pk.startsWith('IMPORT#'));
    expect(imports).toHaveLength(content().profiles.reduce((n, p) => n + p.history.days, 0));
    expect((base.items.runs ?? []).length).toBe(imports.length);
    expect(imports.every((i) => i.source === 'synthetic-demo')).toBe(true);
    const epochDay = content().seed.virtualEpoch.slice(0, 10);
    expect(imports.every((i) => (i.day as string) < epochDay)).toBe(true);
    const usage = (base.items.ledger ?? []).filter((i) => i.pk.startsWith('USAGE#'));
    expect(usage).toHaveLength(imports.length);
    expect(usage.every((u) => u.synthetic === true)).toBe(true);
    // Scope prefixes and expiry are added when a workspace is cloned, never stored in the baseline.
    for (const list of Object.values(base.items)) for (const it of list ?? []) expect(it.pk.startsWith('WS#') || 'ttl' in it, it.pk).toBe(false);
    expect(base.blobs.every(([k]) => !k.includes('baseline'))).toBe(true);
  }, 120_000);

  it('records benefits in every seeded state', async () => {
    const base = await baseline();
    const benefits = (base.items.registry ?? []).filter((i) => i.pk.startsWith('AGENT#') && i.sk.startsWith('BENEFIT#'));
    expect(benefits).toHaveLength(content().seed.benefits.length);
    expect(new Set(benefits.map((b) => b.state))).toEqual(new Set(content().seed.benefits.map((b) => b.state)));
  }, 120_000);

  it('records spend for the epoch month against each budget without exceeding the organisation limit', async () => {
    const base = await baseline();
    const store = new InMemoryTableStore();
    const blobs = new InMemoryBlobStore();
    const ctx = workspaceContext({ store, blobs, log: silentLogger, prefix: scopePrefix('b'.repeat(24), 1), virtualNow: new Date(base.virtualEpoch), people: content().people, release: RELEASE });
    await cloneBaseline(base, ctx);
    const period = base.virtualEpoch.slice(0, 7);
    const snapshot = await budgetService.budgetSnapshot(ctx, period);
    const priced = new Set(models().filter((m) => (m.pricing.inputMicroUsdPerMillionTokens ?? 0) > 0).map((m) => m.id));
    expect(snapshot.map((s) => s.agentId).sort()).toEqual(content().profiles.filter((p) => priced.has(p.model.primary)).map((p) => p.agentId).sort());
    for (const s of snapshot) expect(s.spentMicroUsd, s.agentId).toBeGreaterThan(0);
    const org = (await budgetService.orgCounter(ctx, period))!;
    expect(org.spentMicroUsd).toBe(snapshot.reduce((n, s) => n + s.spentMicroUsd, 0));
    expect(org.spentMicroUsd).toBeLessThanOrEqual(org.limitMicroUsd);
  }, 120_000);

  it('rejects a scenario that names an unknown agent or model', async () => {
    const c = content();
    const broken = { ...c, profiles: [{ ...c.profiles[0]!, model: { primary: 'no-such-model' } }] };
    await expect(buildBaseline(broken, RELEASE)).rejects.toThrow(/unknown agent or model/);
  }, 120_000);
});

describe('cloneBaseline', () => {
  it('copies the baseline into a workspace scope; later changes stay in that workspace', async () => {
    const base = await baseline();
    const store = new InMemoryTableStore();
    const blobs = new InMemoryBlobStore();
    const mk = (id: string) => workspaceContext({ store, blobs, log: silentLogger, prefix: scopePrefix(id.repeat(24), 1), virtualNow: new Date(base.virtualEpoch), people: content().people, release: RELEASE });
    const one = mk('a');
    const two = mk('c');
    await cloneBaseline(base, one);
    await cloneBaseline(base, two);
    expect(await registryService.listAgentItems(one)).toHaveLength(16);
    const profile = content().profiles[0]!;
    const card = content().cards.find((x) => x.card.id === profile.agentId)!.card;
    const extra = historyFor(profile, card, base.virtualEpoch.slice(0, 10), { inputMicroUsdPerMillionTokens: 0, outputMicroUsdPerMillionTokens: 0 });
    expect(await importService.importDailySummary(one, extra)).toBe('imported');
    expect(await importService.importDailySummary(one, extra)).toBe('duplicate');
    expect(await importService.importDailySummary(two, extra)).toBe('imported');
    expect((await registryService.toDetail(one, (await registryService.getAgentItem(one, profile.agentId))!)).lastActivityDay).toBe(base.virtualEpoch.slice(0, 10));
  }, 120_000);
});
