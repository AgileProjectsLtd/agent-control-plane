// SPDX-License-Identifier: Apache-2.0
// Field-level checks for each kind of document, from inline examples: what the smallest valid document is and
// which values are refused. Nothing here reads the shipped demo content.
import { describe, expect, it } from 'vitest';
import { CONFIG_KINDS, LIMITS, RULE_IDS } from '@acp/contracts';
import { REQUIRED_DOCUMENTS, docIdFor, kindForDocId, toMarkdown, validateFrontMatter, validateMarkdown, validateSnapshot, type ValidatedDocument } from '../src/index';

type Fm = Record<string, unknown>;
const errorsOf = (fm: Fm) => validateFrontMatter(fm).issues.filter((i) => i.severity === 'error').map((i) => `${i.path} ${i.message}`);
const valid = (fm: Fm) => expect(validateFrontMatter(fm).issues, JSON.stringify(fm)).toEqual([]);
const refused = (fm: Fm, path: string) => {
  const found = errorsOf(fm);
  expect(found.length, JSON.stringify(fm)).toBeGreaterThan(0);
  expect(found.every((e) => e.startsWith(`${path} `)), `${found.join('; ')} (expected at ${path})`).toBe(true);
};

const organisation = (extra: Fm = {}): Fm => ({ kind: 'Organisation', schemaVersion: 1, name: 'Wattlebrook Veterinary Group', currency: 'AUD', businessUnits: [{ id: 'whole-organisation', name: 'Whole organisation' }], ...extra });
const budgets = (extra: Fm = {}): Fm => ({ kind: 'Budgets', schemaVersion: 1, organisationMonthlyLimitMicros: 0, defaultUseCaseMonthlyLimitMicros: 0, ...extra });
const rules = (extra: Fm = {}): Fm => ({ kind: 'Rules', schemaVersion: 1, rules: [], ...extra });
const card = (extra: Fm = {}): Fm => ({ kind: 'UseCaseCard', schemaVersion: 1, id: 'rostering-assistant', name: 'Rostering assistant', type: 'assistant', provider: 'Example Provider', businessUnitId: 'whole-organisation', risk: 'low', purpose: 'Drafts the weekly roster.', dataCategories: ['internal'], ...extra });
const scenario = (extra: Fm = {}): Fm => ({ kind: 'ScenarioProfile', schemaVersion: 1, id: 'rostering-assistant', useCaseId: 'rostering-assistant', seed: 7, months: 6, usesPerMonth: [10, 20], activeUsers: [1, 5], monthlyCostMicros: [0, 1_000_000], ...extra });
const without = (fm: Fm, key: string): Fm => Object.fromEntries(Object.entries(fm).filter(([k]) => k !== key));

describe('the five kinds of document', () => {
  const smallest: Record<string, Fm> = { Organisation: organisation(), Budgets: budgets(), Rules: rules(), UseCaseCard: card(), ScenarioProfile: scenario() };

  it('each has a smallest valid form, and every field in it is required', () => {
    expect(Object.keys(smallest).sort()).toEqual([...CONFIG_KINDS].sort());
    for (const [kind, fm] of Object.entries(smallest)) {
      expect(validateFrontMatter(fm), kind).toEqual({ kind, issues: [] });
      for (const key of Object.keys(fm).filter((k) => k !== 'kind' && k !== 'schemaVersion')) {
        expect(errorsOf(without(fm, key)), `${kind} without ${key}`).toEqual([`/ must have required property '${key}'`]);
      }
    }
  });

  it('each gets a document id from its kind, and its own id when there can be several', () => {
    expect(validateMarkdown(toMarkdown(organisation(), '')).document!.docId).toBe('organisation');
    expect(validateMarkdown(toMarkdown(budgets(), '')).document!.docId).toBe('budgets');
    expect(validateMarkdown(toMarkdown(rules(), '')).document!.docId).toBe('rules');
    expect(validateMarkdown(toMarkdown(card(), '')).document!.docId).toBe('use-case-card.rostering-assistant');
    expect(validateMarkdown(toMarkdown(scenario(), '')).document!.docId).toBe('scenario.rostering-assistant');
    for (const kind of CONFIG_KINDS) expect(kindForDocId(docIdFor(kind, 'x'))).toBe(kind);
    expect([...REQUIRED_DOCUMENTS]).toEqual(['organisation', 'budgets', 'rules']);
  });

  it('a document may not be larger than the limit', () => {
    const big = toMarkdown(card(), 'x'.repeat(LIMITS.configDocumentBytes));
    const result = validateMarkdown(big);
    expect(result.valid).toBe(false);
    expect(result.issues[0]!.message).toMatch(/exceeds/);
    expect(validateMarkdown(toMarkdown(card(), 'x'.repeat(1000))).valid).toBe(true);
  });
});

describe('Organisation', () => {
  it('needs a name, one of the supported currencies and at least one business unit', () => {
    valid(organisation({ currency: 'SGD', businessUnits: [{ id: 'operations', name: 'Operations' }, { id: 'finance', name: 'Finance' }] }));
    valid(organisation({ currency: 'JPY' }));
    refused(organisation({ name: '' }), '/name');
    refused(organisation({ name: 'x'.repeat(201) }), '/name');
    refused(organisation({ currency: 'GBP' }), '/currency');
    refused(organisation({ currency: 'aud' }), '/currency');
    refused(organisation({ businessUnits: [] }), '/businessUnits');
    refused(organisation({ businessUnits: [{ id: 'Operations', name: 'Operations' }] }), '/businessUnits/0/id');
    refused(organisation({ businessUnits: [{ id: 'operations' }] }), '/businessUnits/0');
    refused(organisation({ businessUnits: [{ id: 'operations', name: 'Operations', costCentre: '4410' }] }), '/businessUnits/0');
    refused(organisation({ businessUnits: Array.from({ length: 101 }, (_, i) => ({ id: `unit-${i}`, name: `Unit ${i}` })) }), '/businessUnits');
  });
});

describe('Budgets', () => {
  it('limits are whole numbers of millionths, 0 or more; the alert threshold is a percentage', () => {
    valid(budgets({ organisationMonthlyLimitMicros: 5_000_000_000, defaultUseCaseMonthlyLimitMicros: 500_000_000, alertThresholdPercent: 80, useCases: [{ useCaseId: 'rostering-assistant', monthlyLimitMicros: 1_000_000_000 }] }));
    refused(budgets({ organisationMonthlyLimitMicros: -1 }), '/organisationMonthlyLimitMicros');
    refused(budgets({ organisationMonthlyLimitMicros: 1.5 }), '/organisationMonthlyLimitMicros');
    refused(budgets({ organisationMonthlyLimitMicros: '5000' }), '/organisationMonthlyLimitMicros');
    refused(budgets({ defaultUseCaseMonthlyLimitMicros: 1_000_000_000_000_001 }), '/defaultUseCaseMonthlyLimitMicros');
    refused(budgets({ alertThresholdPercent: 0 }), '/alertThresholdPercent');
    refused(budgets({ alertThresholdPercent: 101 }), '/alertThresholdPercent');
    refused(budgets({ useCases: [{ useCaseId: 'Rostering Assistant', monthlyLimitMicros: 1 }] }), '/useCases/0/useCaseId');
    refused(budgets({ useCases: [{ useCaseId: 'rostering-assistant' }] }), '/useCases/0');
    refused(budgets({ useCases: [{ useCaseId: 'rostering-assistant', monthlyLimitMicros: 1, currency: 'USD' }] }), '/useCases/0');
  });
});

describe('Rules', () => {
  it('lists rules from the fixed set with on or off, and nothing else', () => {
    valid(rules({ rules: RULE_IDS.map((id) => ({ id, enabled: false })) }));
    refused(rules({ rules: [{ id: 'owner_required' }] }), '/rules/0');
    refused(rules({ rules: [{ id: 'owner_required', enabled: 'yes' }] }), '/rules/0/enabled');
    refused(rules({ rules: [{ id: 'owner_required', enabled: true, expression: 'risk == "high"' }] }), '/rules/0');
    refused(rules({ rules: 'all' }), '/rules');
    refused(rules({ rules: [...RULE_IDS.map((id) => ({ id, enabled: true })), { id: RULE_IDS[0], enabled: true }] }), '/rules');
  });
});

describe('UseCaseCard', () => {
  it('accepts every optional field', () => {
    valid(
      card({
        product: 'Example Suite',
        ownerName: 'Olive Owner',
        ownerEmail: 'olive.owner@example.org',
        technicalContact: 'IT service desk',
        usedBy: 'Site managers',
        limitations: 'Does not know about leave booked after Thursday.',
        benefitMethod: 'capacity_released',
        recordUrl: 'https://admin.example.org/assistants/rostering',
        tags: ['rostering', 'pilot:2026'],
        dataCategories: ['internal', 'personal'],
      }),
    );
  });

  it('refuses ids, kinds, risks and data categories outside the vocabulary', () => {
    for (const id of ['Rostering', 'rostering assistant', '1st', '-x', 'a'.repeat(64), '../x', '']) refused(card({ id }), '/id');
    refused(card({ type: 'chatbot' }), '/type');
    refused(card({ risk: 'extreme' }), '/risk');
    refused(card({ dataCategories: ['secret'] }), '/dataCategories/0');
    refused(card({ dataCategories: ['internal', 'internal'] }), '/dataCategories');
    refused(card({ dataCategories: 'internal' }), '/dataCategories');
    refused(card({ benefitMethod: 'vibes' }), '/benefitMethod');
    refused(card({ businessUnitId: 'Whole Organisation' }), '/businessUnitId');
    valid(card({ dataCategories: [] }));
  });

  it('refuses an owner address that is not one, a record link that is not https, and odd tags', () => {
    for (const ownerEmail of ['olive', 'olive@', 'olive@example', 'olive owner@example.org', '@example.org']) refused(card({ ownerEmail }), '/ownerEmail');
    for (const recordUrl of ['http://admin.example.org/x', 'javascript:alert(1)', 'admin.example.org', '//admin.example.org', ' https://admin.example.org']) refused(card({ recordUrl }), '/recordUrl');
    refused(card({ recordUrl: `https://admin.example.org/${'x'.repeat(500)}` }), '/recordUrl');
    for (const tag of ['Pilot', 'has space', '-x', '']) refused(card({ tags: [tag] }), '/tags/0');
    refused(card({ tags: Array.from({ length: 21 }, (_, i) => `t${i}`) }), '/tags');
  });

  it('keeps free text within bounds', () => {
    refused(card({ name: '' }), '/name');
    refused(card({ name: 'x'.repeat(201) }), '/name');
    refused(card({ provider: '' }), '/provider');
    refused(card({ provider: 'x'.repeat(101) }), '/provider');
    refused(card({ purpose: 'x'.repeat(2001) }), '/purpose');
    refused(card({ limitations: 'x'.repeat(2001) }), '/limitations');
    refused(card({ usedBy: 'x'.repeat(201) }), '/usedBy');
    valid(card({ purpose: '' }));
  });

  it('holds no state, approval or cost: those are records, not part of the card', () => {
    for (const field of ['state', 'approval', 'approvedBy', 'coverage', 'monthlyCostMicros', 'createdBy', 'lastReviewedAt']) {
      expect(errorsOf(card({ [field]: 'x' })), field).toEqual([`/ unknown field "${field}"`]);
    }
  });
});

describe('ScenarioProfile', () => {
  it('describes fictional history within bounds', () => {
    valid(scenario({ description: 'Steady use by site managers.', growthPercent: -10 }));
    refused(scenario({ seed: 0 }), '/seed');
    refused(scenario({ months: 0 }), '/months');
    refused(scenario({ months: 25 }), '/months');
    refused(scenario({ usesPerMonth: [10] }), '/usesPerMonth');
    refused(scenario({ usesPerMonth: [10, 20, 30] }), '/usesPerMonth');
    refused(scenario({ activeUsers: [-1, 5] }), '/activeUsers/0');
    refused(scenario({ growthPercent: 101 }), '/growthPercent');
    refused(scenario({ monthlyCostMicros: [0, 1.5] }), '/monthlyCostMicros/1');
  });
});

describe('a workspace’s documents together', () => {
  const doc = (fm: Fm) => validateMarkdown(toMarkdown(fm, '')).document as ValidatedDocument;
  const snapshot = (...fms: Fm[]) => new Map(fms.map((fm) => [doc(fm).docId, doc(fm)]));

  it('are complete with the three settings documents, and consistent when every card names a business unit that exists', () => {
    const docs = snapshot(organisation({ businessUnits: [{ id: 'whole-organisation', name: 'Whole organisation' }, { id: 'operations', name: 'Operations' }] }), budgets(), rules());
    expect(validateSnapshot(docs)).toEqual([]);
    expect(validateSnapshot(docs, [card(), card({ id: 'visit-notes', businessUnitId: 'operations' })] as never)).toEqual([]);
    expect(validateSnapshot(docs, [card({ id: 'visit-notes', businessUnitId: 'warehouse' })] as never)).toEqual([{ path: 'use-case-card.visit-notes/businessUnitId', message: 'unknown business unit "warehouse"', severity: 'error' }]);
  });

  it('are refused when a settings document is missing or a scenario profile has been put among them', () => {
    expect(validateSnapshot(snapshot(organisation(), rules())).map((i) => i.message)).toEqual(['required document "budgets" is missing']);
    expect(validateSnapshot(snapshot(organisation(), budgets(), rules(), scenario()))).toEqual([{ path: 'scenario.rostering-assistant', message: 'scenario profiles belong to demo content files, not to a workspace', severity: 'error' }]);
    // Without an organisation no business unit is known, so every card is out of place.
    expect(validateSnapshot(snapshot(budgets(), rules()), [card()] as never).map((i) => i.message)).toEqual(['required document "organisation" is missing', 'unknown business unit "whole-organisation"']);
  });
});
