// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { docIdFor, kindForDocId, validateFrontMatter, validateMarkdown } from '../src/index';
import { frontMatterOf, md } from './fixtures';

const errors = (fm: Record<string, unknown>) => validateFrontMatter(fm).issues.filter((i) => i.severity === 'error');
const msgs = (issues: { message: string }[]) => issues.map((i) => i.message);

const organisation = () => frontMatterOf('config/example/organisation.md');
const budgets = () => frontMatterOf('config/example/budgets.md');
const rules = () => frontMatterOf('config/example/rules.md');
const card = () => frontMatterOf('config/example/use-cases/invoice-matching.md');
const scenario = () => frontMatterOf('config/example/scenarios/client-enquiry-assistant.md');

describe('docIdFor / kindForDocId', () => {
  it('builds singleton and instance ids', () => {
    expect(docIdFor('Organisation')).toBe('organisation');
    expect(docIdFor('Budgets', 'ignored')).toBe('budgets');
    expect(docIdFor('Rules')).toBe('rules');
    expect(docIdFor('ScenarioProfile', 'invoice-matching')).toBe('scenario.invoice-matching');
    expect(docIdFor('UseCaseCard', 'invoice-matching')).toBe('use-case-card.invoice-matching');
  });

  it('requires an id for multi-instance kinds', () => {
    expect(() => docIdFor('ScenarioProfile')).toThrow('ScenarioProfile requires an id');
    expect(() => docIdFor('UseCaseCard', '')).toThrow('UseCaseCard requires an id');
  });

  it('maps doc ids back to kinds', () => {
    expect(kindForDocId('organisation')).toBe('Organisation');
    expect(kindForDocId('rules')).toBe('Rules');
    expect(kindForDocId('scenario.invoice-matching')).toBe('ScenarioProfile');
    expect(kindForDocId('use-case-card.x.y')).toBe('UseCaseCard');
    expect(kindForDocId('dashboard.cfo')).toBeUndefined();
    expect(kindForDocId('models')).toBeUndefined();
    expect(kindForDocId('unknown.thing')).toBeUndefined();
    expect(kindForDocId('')).toBeUndefined();
  });
});

describe('validateFrontMatter: schema errors', () => {
  it('rejects a missing or non-string kind', () => {
    expect(validateFrontMatter({}).kind).toBeUndefined();
    expect(validateFrontMatter({ kind: 42 }).issues[0]!.path).toBe('/kind');
  });

  it('rejects the document kinds of the earlier model', () => {
    for (const kind of ['ModelCatalogue', 'Roles', 'Dashboard', 'DeploymentSettings', 'PolicySet']) {
      const out = validateFrontMatter({ kind, schemaVersion: 1 });
      expect(out.kind).toBeUndefined();
      expect(out.issues[0]!.path).toBe('/kind');
    }
  });

  it('reports a missing schemaVersion with the received value', () => {
    expect(validateFrontMatter({ kind: 'Rules' })).toEqual({
      kind: 'Rules',
      issues: [{ path: '/schemaVersion', message: 'unsupported schemaVersion undefined; supported: 1', severity: 'error' }],
    });
  });

  it('formats enum failures with the allowed values', () => {
    const fm = card();
    fm.risk = 'maybe';
    const out = errors(fm).filter((i) => i.path === '/risk');
    expect(out).toHaveLength(1);
    expect(out[0]!.message).toMatch(/^must be one of: .*low.*high/);
  });

  it('reports unknown fields at "/" and deduplicates repeated issues', () => {
    const fm = organisation();
    fm.surprise = 1;
    fm.timezone = 'UTC';
    const out = errors(fm);
    expect(msgs(out).sort()).toEqual(['unknown field "surprise"', 'unknown field "timezone"']);
    expect(out.every((i) => i.path === '/')).toBe(true);
    expect(new Set(out.map((i) => `${i.path}|${i.message}`)).size).toBe(out.length);
  });
});

describe('semantic rules', () => {
  it('the shipped documents have no issues', () => {
    for (const fm of [organisation(), budgets(), rules(), card(), scenario()]) expect(validateFrontMatter(fm).issues).toEqual([]);
  });

  it('Organisation: duplicate business unit ids', () => {
    const fm = organisation();
    fm.businessUnits.push({ ...fm.businessUnits[0] });
    expect(errors(fm)).toEqual([{ path: '/businessUnits', message: `duplicate business unit id "${fm.businessUnits[0].id}"`, severity: 'error' }]);
  });

  describe('Budgets', () => {
    it('rejects two limits for the same use case', () => {
      const fm = budgets();
      fm.useCases.push({ ...fm.useCases[0] });
      expect(errors(fm)).toEqual([{ path: '/useCases', message: `more than one limit for use case "${fm.useCases[0].useCaseId}"`, severity: 'error' }]);
    });

    it('accepts a document without limits for individual use cases', () => {
      const fm = budgets();
      delete fm.useCases;
      expect(validateFrontMatter(fm).issues).toEqual([]);
    });

    it('rejects the named budgets and run limits of the earlier model', () => {
      const fm = budgets();
      fm.budgets = [{ id: 'standard', monthlyLimitMicros: 1 }];
      fm.maxRunCostMicros = 5;
      expect(msgs(errors(fm)).sort()).toEqual(['unknown field "budgets"', 'unknown field "maxRunCostMicros"']);
    });
  });

  describe('Rules', () => {
    it('rejects a rule listed twice', () => {
      const fm = rules();
      fm.rules[1] = { ...fm.rules[0] };
      expect(errors(fm)).toEqual([{ path: '/rules', message: `rule "${fm.rules[0].id}" is listed twice`, severity: 'error' }]);
    });

    it('rejects rules outside the fixed set', () => {
      const fm = rules();
      fm.rules[0].id = 'anything_goes';
      const out = errors(fm);
      expect(out).toHaveLength(1);
      expect(out[0]!.path).toBe('/rules/0/id');
      expect(out[0]!.message).toMatch(/^must be one of: /);
    });
  });

  describe('ScenarioProfile', () => {
    it('requires id to equal useCaseId', () => {
      const fm = scenario();
      fm.useCaseId = 'another-use-case';
      expect(errors(fm)).toEqual([{ path: '/id', message: 'scenario profile id must equal useCaseId', severity: 'error' }]);
    });

    it('rejects inverted ranges', () => {
      const fm = scenario();
      fm.usesPerMonth = [9, 1];
      fm.activeUsers = [9, 1];
      fm.monthlyCostMicros = [9, 1];
      expect(errors(fm)).toEqual([
        { path: '/usesPerMonth', message: 'range minimum exceeds maximum', severity: 'error' },
        { path: '/activeUsers', message: 'range minimum exceeds maximum', severity: 'error' },
        { path: '/monthlyCostMicros', message: 'range minimum exceeds maximum', severity: 'error' },
      ]);
    });

    it('rejects the fields of the earlier simulation', () => {
      const fm = scenario();
      fm.model = { primary: 'aurora-large' };
      fm.runsPerDay = [1, 2];
      expect(msgs(errors(fm)).sort()).toEqual(['unknown field "model"', 'unknown field "runsPerDay"']);
    });
  });

  it('UseCaseCard: has no room for prompts, models or run settings', () => {
    const fm = card();
    Object.assign(fm, { systemPrompt: 'x', modelRefs: ['m'], budgetRef: 'standard' });
    expect(msgs(errors(fm)).sort()).toEqual(['unknown field "budgetRef"', 'unknown field "modelRefs"', 'unknown field "systemPrompt"']);
  });
});

describe('validateMarkdown', () => {
  it('returns parse issues for malformed documents', () => {
    expect(validateMarkdown('no front matter')).toEqual({
      valid: false,
      issues: [{ path: '/', message: 'document must begin with YAML front matter delimited by ---', severity: 'error' }],
    });
  });

  it('returns the document, its id and its data when valid', () => {
    const r = validateMarkdown(md(rules()));
    expect(r.valid).toBe(true);
    expect(r.issues).toEqual([]);
    expect(r.document!.docId).toBe('rules');
    expect(r.document!.kind).toBe('Rules');
    expect(r.document!.data).toEqual(rules());
  });

  it('builds instance doc ids from the document id', () => {
    expect(validateMarkdown(md(scenario())).document!.docId).toBe('scenario.client-enquiry-assistant');
    expect(validateMarkdown(md(card())).document!.docId).toBe('use-case-card.invoice-matching');
  });

  it('is invalid when semantic errors are present', () => {
    const fm = organisation();
    fm.businessUnits.push({ ...fm.businessUnits[0] });
    const r = validateMarkdown(md(fm));
    expect(r.valid).toBe(false);
    expect(r.document).toBeUndefined();
  });
});
