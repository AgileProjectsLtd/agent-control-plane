// Validates the fictional interactive-demo content in config/demo.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadConfigDirectory, validateSnapshot } from '@acp/config';
import type { AgentCardDocument, BudgetsDocument, ModelCatalogueDocument, ScenarioProfileDocument } from '@acp/contracts';

const ROOT = join(__dirname, '../../..');
const DEMO = join(ROOT, 'config/demo');
const loaded = loadConfigDirectory(DEMO);
const cards = [...loaded.templates.values()].map((d) => d.data as unknown as AgentCardDocument);
const profiles = [...loaded.documents.values()].filter((d) => d.kind === 'ScenarioProfile').map((d) => d.data as unknown as ScenarioProfileDocument);
const people = JSON.parse(readFileSync(join(DEMO, 'people.json'), 'utf8')) as Array<{ userId: string; groups: string[]; demoActor: boolean }>;
const seed = JSON.parse(readFileSync(join(DEMO, 'seed.json'), 'utf8'));
const models = loaded.documents.get('models')!.data as unknown as ModelCatalogueDocument;
const budgets = loaded.documents.get('budgets')!.data as unknown as BudgetsDocument;
const ACTORS = ['demo-ceo', 'demo-cfo', 'demo-cto', 'demo-compliance'];

describe('interactive demo content', () => {
  it('every document validates and the snapshot has referential integrity', () => {
    expect(loaded.errors).toEqual([]);
    expect(validateSnapshot(loaded.documents, cards).filter((i) => i.severity === 'error')).toEqual([]);
    expect((loaded.documents.get('deployment')!.data as { demoMode: boolean }).demoMode).toBe(true);
  });

  it('has exactly 16 agents with matching scenario profiles', () => {
    expect(cards).toHaveLength(16);
    expect(profiles).toHaveLength(16);
    expect(new Set(cards.map((c) => c.id)).size).toBe(16);
    expect(profiles.map((p) => p.agentId).sort()).toEqual(cards.map((c) => c.id).sort());
  });

  it('profiles only use a model that is on the Agent Card and in the model list', () => {
    const modelIds = new Set(models.models.map((m) => m.id));
    for (const p of profiles) {
      const card = cards.find((c) => c.id === p.agentId)!;
      expect(modelIds.has(p.model.primary), `${p.agentId}: ${p.model.primary}`).toBe(true);
      expect(card.modelRefs, `${p.agentId}: ${p.model.primary}`).toContain(p.model.primary);
      expect(p.history.days, p.agentId).toBe(30);
    }
  });

  it('models are fictional', () => {
    for (const m of models.models) {
      expect(m.provider).toBe('synthetic-demo');
      expect(m.modelId).toMatch(/^fictional\./);
      expect(m.originJurisdiction).toMatch(/^(X[A-Z]|unknown)$/);
    }
    expect(models.models.some((m) => m.originJurisdiction === 'unknown')).toBe(true);
    expect(new Set(models.models.map((m) => m.weightAvailability))).toEqual(new Set(['open', 'closed', 'unknown']));
  });

  it('owners exist and are never one of the four demo actors', () => {
    const ids = new Set(people.map((p) => p.userId));
    for (const a of ACTORS) expect(ids.has(a)).toBe(true);
    for (const c of cards) {
      for (const o of [c.businessOwnerUserId, c.technicalOwnerUserId]) {
        expect(ids.has(o!), `${c.id}: ${o}`).toBe(true);
        expect(ACTORS).not.toContain(o);
      }
      expect(c.businessOwnerUserId).not.toBe(c.technicalOwnerUserId);
    }
    for (const p of people.filter((x) => ACTORS.includes(x.userId))) expect(p.groups).toEqual([`acp-${p.userId.slice(5)}`]);
  });

  it('demo roles are byte-for-byte the product default roles', () => {
    expect(readFileSync(join(DEMO, 'config/roles.md'), 'utf8')).toBe(readFileSync(join(ROOT, 'config/defaults/roles.md'), 'utf8'));
  });

  it('includes the degraded agent and entries whose work is reviewed by a person', () => {
    expect(profiles.filter((p) => p.probabilities.technical < 80).map((p) => p.agentId)).toEqual(['it-service-desk']);
    const reviewed = profiles.filter((p) => (p.probabilities.humanReview ?? 0) > 0).map((p) => p.agentId);
    expect(reviewed).toEqual(expect.arrayContaining(['sales-proposal-assistant', 'accounts-receivable']));
    expect(reviewed.length).toBeLessThan(profiles.length);
  });

  it('every card references an existing budget', () => {
    const ids = new Set((budgets.budgets ?? []).map((b) => b.id));
    for (const c of cards) expect(ids.has(c.budgetRef!), c.id).toBe(true);
  });

  it('seed plan references real agents, owners and valid benefit states', () => {
    const agentIds = new Set(cards.map((c) => c.id));
    expect(seed.virtualEpoch).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    expect(Object.keys(seed).sort()).toEqual(['benefits', 'notes', 'virtualEpoch']);
    const owners = new Set(people.filter((p) => !p.demoActor).map((p) => p.userId));
    for (const b of seed.benefits) {
      expect(agentIds.has(b.agentId)).toBe(true);
      expect(owners.has(b.createdBy)).toBe(true);
      expect(['claimed', 'validated', 'realised', 'correction_requested']).toContain(b.state);
      if (b.type === 'revenue_uplift' && b.unitValueMicroUsd !== null) expect(b.marginPercent).toBeGreaterThan(0);
      if (b.validatedBy) expect(b.validatedBy).not.toBe(b.createdBy);
    }
    expect(seed.benefits.some((b: { state: string }) => b.state === 'correction_requested')).toBe(true);
    expect(seed.benefits.some((b: { type: string }) => b.type === 'capacity_released')).toBe(true);
  });

  it('contains no real-looking email addresses', () => {
    const all = [...loaded.documents.values(), ...loaded.templates.values()].map((d) => JSON.stringify(d.data)).join('\n') + JSON.stringify(people) + JSON.stringify(seed);
    const emails = all.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g) ?? [];
    expect(emails.filter((e) => !/@example\.(org|com)$/.test(e))).toEqual([]);
  });
});
