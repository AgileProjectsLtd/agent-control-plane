import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseMarkdownDocument, ConfigParseError, toMarkdown, validateMarkdown, validateSnapshot, loadConfigDirectory, canonicalJson } from '../src/index';

const ok = (fm: string, body = '# Doc\n') => `---\n${fm}\n---\n${body}`;
const parseIssues = (src: string) => {
  try {
    parseMarkdownDocument(src);
    return [];
  } catch (e) {
    if (e instanceof ConfigParseError) return e.issues.map((i) => i.message);
    throw e;
  }
};

describe('safe markdown parsing', () => {
  it('parses front matter and body and hashes canonically', () => {
    const a = parseMarkdownDocument(ok('b: 1\na: 2'));
    const b = parseMarkdownDocument(ok('a: 2\nb: 1'));
    expect(a.frontMatter).toEqual({ a: 2, b: 1 });
    expect(a.hash).toBe(b.hash);
    expect(a.hash).toMatch(/^[a-f0-9]{64}$/);
  });
  it('rejects duplicate keys', () => {
    expect(parseIssues(ok('a: 1\na: 2')).join()).toMatch(/unique|duplicate/i);
  });
  it('rejects aliases and anchors', () => {
    expect(parseIssues(ok('a: &x {b: 1}\nc: *x')).length).toBeGreaterThan(0);
  });
  it('rejects custom tags', () => {
    expect(parseIssues(ok('a: !js/function "x"')).length).toBeGreaterThan(0);
    expect(parseIssues(ok('a: !!binary aGVsbG8=')).length).toBeGreaterThan(0);
  });
  it('rejects non-finite numbers and non-string keys', () => {
    expect(parseIssues(ok('a: .inf')).length).toBeGreaterThan(0);
    expect(parseIssues(ok('? [a]\n: 1')).length).toBeGreaterThan(0);
  });
  it('treats YAML 1.1 booleans and timestamps as strings', () => {
    const p = parseMarkdownDocument(ok('a: yes\nb: 2026-01-01'));
    expect(p.frontMatter).toEqual({ a: 'yes', b: '2026-01-01' });
  });
  it('rejects missing front matter and oversize documents', () => {
    expect(parseIssues('# no front matter').length).toBe(1);
    expect(parseIssues(ok('a: 1', 'x'.repeat(300 * 1024))).join()).toMatch(/exceeds/);
  });
  it('rejects invalid UTF-8', () => {
    expect(() => parseMarkdownDocument(new Uint8Array([0x2d, 0x2d, 0x2d, 0x0a, 0xff, 0xfe]))).toThrow(ConfigParseError);
  });
  it('rejects __proto__ keys', () => {
    expect(parseIssues(ok('__proto__: {a: 1}')).length).toBeGreaterThan(0);
  });
  it('round-trips through toMarkdown with identical hash', () => {
    const p = parseMarkdownDocument(ok('kind: X\nlist: [1, 2]\nnested: {a: b}', '# Title\n\nBody text.\n'));
    const again = parseMarkdownDocument(toMarkdown(p.frontMatter, p.body));
    expect(again.hash).toBe(p.hash);
  });
  it('canonical JSON sorts keys', () => {
    expect(canonicalJson({ b: 1, a: { d: 1, c: 2 } })).toBe('{"a":{"c":2,"d":1},"b":1}');
  });
});

describe('schema validation', () => {
  it('reports unknown fields with a field path', () => {
    const r = validateMarkdown(ok('kind: Organisation\nschemaVersion: 1\nid: default\nname: X\ncurrency: USD\ntimezone: UTC\nbusinessUnits: [{id: ops, name: Ops}]\nrequireIndependentBenefitValidator: true\nsurprise: 1'));
    expect(r.valid).toBe(false);
    expect(r.issues).toContainEqual(expect.objectContaining({ path: '/', message: 'unknown field "surprise"' }));
  });
  it('rejects unsupported schema versions and unknown kinds', () => {
    expect(validateMarkdown(ok('kind: Organisation\nschemaVersion: 2')).issues[0]!.message).toMatch(/unsupported schemaVersion/);
    expect(validateMarkdown(ok('kind: Script\nschemaVersion: 1')).issues[0]!.path).toBe('/kind');
  });
  it('rejects document kinds that are no longer part of the product', () => {
    for (const kind of ['PolicySet', 'ToolCatalogue', 'EvaluationTemplate', 'UseCasePermissions', 'PermissionsBoundary', 'Release']) {
      expect(validateMarkdown(ok(`kind: ${kind}\nschemaVersion: 1`)).issues[0]!.path).toBe('/kind');
    }
  });
});

describe('shipped demo content', () => {
  const loaded = loadConfigDirectory(join(__dirname, '../../../config/example'));
  const workspace = new Map([...loaded.documents].filter(([, d]) => d.kind !== 'ScenarioProfile'));
  it('every document validates', () => {
    expect(loaded.errors).toEqual([]);
    expect([...workspace.keys()].sort()).toEqual(['budgets', 'organisation', 'rules']);
    expect([...loaded.documents.keys()].filter((id) => !workspace.has(id)).every((id) => id.startsWith('scenario.'))).toBe(true);
    expect([...loaded.templates.keys()].every((id) => id.startsWith('use-case-card.'))).toBe(true);
  });
  it('keeps the text of each file exactly as written', () => {
    expect(loaded.sources.get('organisation')).toBe(readFileSync(join(__dirname, '../../../config/example/organisation.md'), 'utf8'));
    expect(loaded.sources.size).toBe(loaded.documents.size + loaded.templates.size);
  });
  it('the organisation, limits, rules and cards agree with each other', () => {
    expect(validateSnapshot(workspace, [...loaded.templates.values()].map((d) => d.data as never))).toEqual([]);
  });
  it('detects a card for a business unit that does not exist', () => {
    const card = { ...(loaded.templates.get('use-case-card.invoice-matching')!.data as Record<string, unknown>), businessUnitId: 'nope' };
    expect(validateSnapshot(workspace, [card as never]).map((i) => i.message)).toEqual(['unknown business unit "nope"']);
  });
  it('detects missing required documents', () => {
    const docs = new Map(workspace);
    docs.delete('budgets');
    expect(validateSnapshot(docs).map((i) => i.message)).toContain('required document "budgets" is missing');
  });
});
