// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadConfigDirectory, validateMarkdown, validateSnapshot, type ValidatedDocument } from '../src/index';
import { ROOT } from './fixtures';

const defaults = loadConfigDirectory(join(ROOT, 'config/defaults'));
const demo = loadConfigDirectory(join(ROOT, 'config/demo/config'));
const card = () => structuredClone(defaults.templates.get('agent-card.invoice-review')!.data) as Record<string, any>;

function edit(docs: Map<string, ValidatedDocument>, docId: string, mutate: (data: Record<string, any>) => void): Map<string, ValidatedDocument> {
  const out = new Map(docs);
  const doc = docs.get(docId)!;
  const data = structuredClone(doc.data) as Record<string, any>;
  mutate(data);
  out.set(docId, { ...doc, data });
  return out;
}

function withDoc(docs: Map<string, ValidatedDocument>, path: string): Map<string, ValidatedDocument> {
  const r = validateMarkdown(readFileSync(join(ROOT, path)));
  if (!r.valid || !r.document) throw new Error(`fixture ${path} is invalid: ${JSON.stringify(r.issues)}`);
  return new Map(docs).set(r.document.docId, r.document);
}

const messages = (docs: Map<string, ValidatedDocument>, cards: Record<string, unknown>[] = []) => validateSnapshot(docs, cards as never).map((i) => `${i.path}: ${i.message}`);

describe('validateSnapshot', () => {
  it('accepts the shipped defaults and the demo configuration', () => {
    expect(defaults.errors).toEqual([]);
    expect(demo.errors).toEqual([]);
    expect(validateSnapshot(defaults.documents)).toEqual([]);
    expect(validateSnapshot(demo.documents)).toEqual([]);
  });

  it('reports every missing required document for an empty snapshot', () => {
    expect(messages(new Map())).toEqual([
      'organisation: required document "organisation" is missing',
      'models: required document "models" is missing',
      'budgets: required document "budgets" is missing',
      'roles: required document "roles" is missing',
      'deployment: required document "deployment" is missing',
    ]);
  });

  it('reports unknown business units in role group bindings but allows "*"', () => {
    const docs = edit(defaults.documents, 'roles', (d) => {
      d.groupBindings[0].businessUnits = ['*', 'finance', 'ghost-unit'];
    });
    expect(messages(docs)).toEqual(['roles/groupBindings/0: unknown business unit "ghost-unit"']);
  });

  it('allows scenario profiles only in demo installations', () => {
    expect(messages(withDoc(demo.documents, 'config/demo/scenarios/code-review.md'))).toEqual([]);
    const prod = withDoc(defaults.documents, 'config/demo/scenarios/code-review.md');
    const out = messages(prod);
    expect(out[0]).toBe('scenario.code-review: scenario profiles are only allowed in demo installations (deployment.demoMode: true)');
    // The default model list does not contain the demo models either.
    expect(out).toContain('scenario.code-review/model: dangling model reference "aurora-large"');
  });

  it('reports a dangling scenario model in a demo installation', () => {
    const base = withDoc(demo.documents, 'config/demo/scenarios/code-review.md');
    const docs = edit(base, 'scenario.code-review', (d) => {
      d.model.primary = 'ghost-model';
    });
    expect(messages(docs)).toEqual(['scenario.code-review/model: dangling model reference "ghost-model"']);
  });

  describe('agent cards', () => {
    it('accepts the shipped template', () => {
      expect(messages(defaults.documents, [card()])).toEqual([]);
    });

    it('reports every dangling reference', () => {
      const c = { ...card(), businessUnitId: 'ghost-unit', budgetRef: 'ghost-budget', modelRefs: ['demo-model', 'ghost-model'] };
      expect(messages(defaults.documents, [c])).toEqual([
        'agent-card.invoice-review/businessUnitId: unknown business unit "ghost-unit"',
        'agent-card.invoice-review/modelRefs/1: dangling model reference "ghost-model"',
        'agent-card.invoice-review/budgetRef: dangling budget reference "ghost-budget"',
      ]);
    });

    it('does not require optional references', () => {
      const c = card();
      delete c.budgetRef;
      expect(messages(defaults.documents, [c])).toEqual([]);
    });

    it('reports cards against a snapshot without catalogues', () => {
      const out = messages(new Map(), [card()]);
      expect(out).toContain('agent-card.invoice-review/businessUnitId: unknown business unit "finance"');
      expect(out).toContain('agent-card.invoice-review/modelRefs/0: dangling model reference "demo-model"');
      expect(out).toContain('agent-card.invoice-review/budgetRef: dangling budget reference "standard-agent"');
    });
  });
});
