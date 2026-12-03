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

  it('reports every missing required document and the missing enterprise policy for an empty snapshot', () => {
    expect(messages(new Map())).toEqual([
      'organisation: required document "organisation" is missing',
      'models: required document "models" is missing',
      'tools: required document "tools" is missing',
      'budgets: required document "budgets" is missing',
      'roles: required document "roles" is missing',
      'deployment: required document "deployment" is missing',
      'permissions-boundary: required document "permissions-boundary" is missing',
      'policy: at least one enterprise PolicySet is required',
    ]);
  });

  it('requires an enterprise-level PolicySet (a scoped one is not enough)', () => {
    const docs = edit(defaults.documents, 'policy.enterprise-baseline', (d) => {
      d.scope = { level: 'business_unit', businessUnitId: 'finance' };
    });
    expect(messages(docs)).toEqual(['policy: at least one enterprise PolicySet is required']);
  });

  it('treats a PolicySet without a scope as enterprise-wide', () => {
    const docs = edit(defaults.documents, 'policy.enterprise-baseline', (d) => {
      delete d.scope;
    });
    expect(messages(docs)).toEqual([]);
  });

  it('reports unknown business units in policy scopes', () => {
    const docs = edit(defaults.documents, 'policy.enterprise-baseline', (d) => {
      d.scope = { level: 'enterprise', businessUnitId: 'ghost-unit' };
    });
    expect(messages(docs)).toEqual(['policy.enterprise-baseline/scope/businessUnitId: unknown business unit "ghost-unit"']);
  });

  it('reports dangling model, tool and business-unit references in rule matches for every operator', () => {
    const docs = edit(defaults.documents, 'policy.enterprise-baseline', (d) => {
      d.rules = [
        { id: 'a', action: 'model.invoke', match: { modelRef: 'ghost-model' }, effect: 'deny' },
        { id: 'b', action: 'tool.invoke', match: { toolId: { in: ['draft-email', 'ghost-tool'] } }, effect: 'deny' },
        { id: 'c', action: 'run.start', match: { businessUnitId: { notIn: ['ghost-unit'] } }, effect: 'deny' },
        { id: 'd', action: 'model.invoke', match: { modelRef: { equals: 'ghost-2' } }, effect: 'deny' },
        { id: 'e', action: 'tool.invoke', match: { toolId: { exists: true }, modelRef: 'demo-model', businessUnitId: 'finance' }, effect: 'deny' },
      ];
    });
    expect(messages(docs)).toEqual([
      'policy.enterprise-baseline/rules/0/match/modelRef: dangling reference "ghost-model"',
      'policy.enterprise-baseline/rules/1/match/toolId: dangling reference "ghost-tool"',
      'policy.enterprise-baseline/rules/2/match/businessUnitId: dangling reference "ghost-unit"',
      'policy.enterprise-baseline/rules/3/match/modelRef: dangling reference "ghost-2"',
    ]);
  });

  it('reports unknown business units in role group bindings but allows "*"', () => {
    const docs = edit(defaults.documents, 'roles', (d) => {
      d.groupBindings[0].businessUnits = ['*', 'finance', 'ghost-unit'];
    });
    expect(messages(docs)).toEqual(['roles/groupBindings/0: unknown business unit "ghost-unit"']);
  });

  it('rejects agent permission grants that exceed the permissions boundary', () => {
    let docs = edit(defaults.documents, 'permissions.invoice-review-permissions', (d) => {
      d.grants = [{ capability: 'sqs-consume', mode: 'direct', stages: ['production'], resources: ['arn:aws:sqs:us-east-1:123456789012:q'] }];
    });
    expect(messages(docs)).toEqual([]);
    docs = edit(docs, 'permissions-boundary', (d) => {
      d.allowedCapabilities = d.allowedCapabilities.filter((c: string) => c !== 'sqs-consume');
    });
    expect(messages(docs)).toEqual(['permissions.invoice-review-permissions/grants/0/capability: capability sqs-consume exceeds the permissions boundary']);
  });

  it('skips the boundary check when no boundary document exists', () => {
    const docs = edit(defaults.documents, 'permissions.invoice-review-permissions', (d) => {
      d.grants = [{ capability: 'sqs-consume', mode: 'direct', stages: ['production'], resources: ['arn:aws:sqs:us-east-1:123456789012:q'] }];
    });
    docs.delete('permissions-boundary');
    expect(messages(docs)).toEqual(['permissions-boundary: required document "permissions-boundary" is missing']);
  });

  it('allows scenario profiles only in demo installations', () => {
    expect(messages(withDoc(demo.documents, 'config/demo/scenarios/code-review.md'))).toEqual([]);
    const prod = withDoc(defaults.documents, 'config/demo/scenarios/code-review.md');
    const out = messages(prod);
    expect(out[0]).toBe('scenario.code-review: scenario profiles are only allowed in demo installations (deployment.demoMode: true)');
    // The default catalogues do not contain the demo tools and models either.
    expect(out).toContain('scenario.code-review/steps/0/toolId: dangling tool reference "code-repo-read"');
    expect(out).toContain('scenario.code-review/model: dangling model reference "aurora-large"');
    expect(out).toContain('scenario.code-review/model: dangling model reference "meridian-70b"');
  });

  it('reports dangling scenario references in a demo installation', () => {
    const base = withDoc(demo.documents, 'config/demo/scenarios/code-review.md');
    const docs = edit(base, 'scenario.code-review', (d) => {
      d.steps[1].toolId = 'ghost-tool';
      d.model.primary = 'ghost-model';
      d.model.fallback = null;
    });
    expect(messages(docs)).toEqual([
      'scenario.code-review/steps/1/toolId: dangling tool reference "ghost-tool"',
      'scenario.code-review/model: dangling model reference "ghost-model"',
    ]);
  });

  it('rejects demo-only tool adapters outside demo installations', () => {
    const docs = new Map(demo.documents);
    docs.set('deployment', defaults.documents.get('deployment')!);
    const out = messages(docs);
    expect(out.length).toBeGreaterThan(0);
    expect(out.every((m) => /^tools\/tools\/\d+\/adapter: adapter synthetic-(read|write) is only allowed in demo installations/.test(m))).toBe(true);
  });

  describe('agent cards', () => {
    it('accepts the shipped template', () => {
      expect(messages(defaults.documents, [card()])).toEqual([]);
    });

    it('reports every dangling reference', () => {
      const c = { ...card(), businessUnitId: 'ghost-unit', budgetRef: 'ghost-budget', permissionsRef: 'ghost-perms', evaluationRef: 'ghost-eval' };
      expect(messages(defaults.documents, [c])).toEqual([
        'agent-card.invoice-review/businessUnitId: unknown business unit "ghost-unit"',
        'agent-card.invoice-review/budgetRef: dangling budget reference "ghost-budget"',
        'agent-card.invoice-review/permissionsRef: dangling permissions reference "ghost-perms"',
        'agent-card.invoice-review/evaluationRef: dangling evaluation reference "ghost-eval"',
      ]);
    });

    it('does not require optional references', () => {
      const c = card();
      delete c.budgetRef;
      delete c.permissionsRef;
      delete c.evaluationRef;
      expect(messages(defaults.documents, [c])).toEqual([]);
    });

    it('reports cards against a snapshot without catalogues', () => {
      const c = card();
      const out = messages(new Map(), [c]);
      expect(out).toContain('agent-card.invoice-review/businessUnitId: unknown business unit "finance"');
      expect(out).toContain('agent-card.invoice-review/modelRefs/0: dangling model reference "demo-model"');
      expect(out).toContain('agent-card.invoice-review/toolRefs/0: dangling tool reference "fixture-invoices"');
      expect(out).toContain('agent-card.invoice-review/budgetRef: dangling budget reference "standard-agent"');
    });
  });
});
