// SPDX-License-Identifier: Apache-2.0
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadConfigDirectory, validateSnapshot, type ValidatedDocument } from '../src/index';
import { ROOT } from './fixtures';

const demo = loadConfigDirectory(join(ROOT, 'config/example'));
/** The documents a workspace holds: everything in the demo content except its scenario profiles. */
const workspace = new Map([...demo.documents].filter(([, d]) => d.kind !== 'ScenarioProfile'));
const cards = () => [...demo.templates.values()].map((d) => structuredClone(d.data) as Record<string, any>);
const card = () => structuredClone(demo.templates.get('use-case-card.invoice-matching')!.data) as Record<string, any>;

const messages = (docs: Map<string, ValidatedDocument>, list: Record<string, unknown>[] = []) => validateSnapshot(docs, list as never).map((i) => `${i.path}: ${i.message}`);

describe('validateSnapshot', () => {
  it('accepts the shipped demo content as a workspace, with every use-case card', () => {
    expect(demo.errors).toEqual([]);
    expect([...workspace.keys()].sort()).toEqual(['budgets', 'organisation', 'rules']);
    expect(demo.templates.size).toBeGreaterThanOrEqual(12);
    expect(messages(workspace, cards())).toEqual([]);
  });

  it('reports every missing required document for an empty snapshot', () => {
    expect(messages(new Map())).toEqual([
      'organisation: required document "organisation" is missing',
      'budgets: required document "budgets" is missing',
      'rules: required document "rules" is missing',
    ]);
  });

  it('reports one missing document', () => {
    const docs = new Map(workspace);
    docs.delete('budgets');
    expect(messages(docs)).toEqual(['budgets: required document "budgets" is missing']);
  });

  it('keeps scenario profiles out of a workspace', () => {
    const scenarios = [...demo.documents.keys()].filter((id) => id.startsWith('scenario.')).sort();
    expect(scenarios.length).toBeGreaterThan(0);
    expect(messages(demo.documents)).toEqual(scenarios.map((id) => `${id}: scenario profiles belong to demo content files, not to a workspace`));
  });

  describe('use-case cards', () => {
    it('reports a business unit the organisation does not have', () => {
      const c = { ...card(), businessUnitId: 'ghost-unit' };
      expect(messages(workspace, [c])).toEqual(['use-case-card.invoice-matching/businessUnitId: unknown business unit "ghost-unit"']);
    });

    it('reports cards against a snapshot without an organisation', () => {
      expect(messages(new Map(), [card()])).toContain('use-case-card.invoice-matching/businessUnitId: unknown business unit "corporate-services"');
    });
  });
});
