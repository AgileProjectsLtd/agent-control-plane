import { describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { parseMarkdownDocument, ConfigParseError, toMarkdown, validateMarkdown, validateSnapshot, loadConfigDirectory, canonicalJson, validateToolInput } from '../src/index';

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
    const r = validateMarkdown(ok('kind: Organisation\nschemaVersion: 1\nid: default\nname: X\ncurrency: USD\ntimezone: UTC\nbusinessUnits: [{id: ops, name: Ops}]\nrequireIndependentReleaseApprover: true\nsurprise: 1'));
    expect(r.valid).toBe(false);
    expect(r.issues).toContainEqual(expect.objectContaining({ path: '/', message: 'unknown field "surprise"' }));
  });
  it('rejects unsupported schema versions and unknown kinds', () => {
    expect(validateMarkdown(ok('kind: Organisation\nschemaVersion: 2')).issues[0]!.message).toMatch(/unsupported schemaVersion/);
    expect(validateMarkdown(ok('kind: Script\nschemaVersion: 1')).issues[0]!.path).toBe('/kind');
  });
  it('rejects unknown policy match fields and operators', () => {
    const base = 'kind: PolicySet\nschemaVersion: 1\nid: p\nrules:\n  - id: r1\n    action: tool.invoke\n    effect: deny\n';
    expect(validateMarkdown(ok(base + '    match: {regex: ".*"}')).valid).toBe(false);
    expect(validateMarkdown(ok(base + '    match: {capability: {matches: ".*"}}')).valid).toBe(false);
    expect(validateMarkdown(ok(base + '    match: {registered: "yes"}')).valid).toBe(false);
    expect(validateMarkdown(ok(base + '    match: {capability: {in: [read_only]}}')).valid).toBe(true);
  });
  it('rejects unknown actions and effects', () => {
    expect(validateMarkdown(ok('kind: PolicySet\nschemaVersion: 1\nid: p\nrules:\n  - id: r1\n    action: shell.exec\n    match: {}\n    effect: allow')).valid).toBe(false);
  });
  it('rejects ses-email in sandbox and inconsistent capability classification', () => {
    const r = validateMarkdown(ok(`kind: ToolCatalogue\nschemaVersion: 1\ntools:\n  - id: mail\n    name: Mail\n    adapter: ses-email\n    adapterVersion: 1\n    capability: read_only\n    inputSchemaRef: email-input\n    timeoutMs: 1000\n    risk: high\n    stages: [sandbox]\n    enabled: true\n    idempotent: false`));
    expect(r.valid).toBe(false);
    const msgs = r.issues.map((i) => i.message).join('\n');
    expect(msgs).toMatch(/must be classified as external_email/);
    expect(msgs).toMatch(/cannot be available in sandbox/);
  });
  it('validates tool inputs against fixed schemas', () => {
    expect(validateToolInput('email-input', { recipient: 'a@b.co', subject: 's', body: 'b' })).toEqual([]);
    expect(validateToolInput('email-input', { recipient: 'a@b.co', subject: 's', body: 'b', bcc: 'x' }).length).toBeGreaterThan(0);
  });
});

describe('shipped defaults', () => {
  const dir = join(__dirname, '../../../config/defaults');
  const loaded = loadConfigDirectory(dir);
  it('all default documents validate', () => {
    expect(loaded.errors).toEqual([]);
    expect([...loaded.documents.keys()].sort()).toEqual([
      'budgets', 'dashboard.ceo', 'dashboard.cfo', 'dashboard.compliance', 'dashboard.cto', 'deployment',
      'evaluation.invoice-review-basic', 'models', 'organisation', 'permissions-boundary',
      'permissions.invoice-review-permissions', 'policy.enterprise-baseline', 'roles', 'tools',
    ]);
  });
  it('default snapshot has referential integrity including the agent card template', () => {
    const card = loaded.templates.get('agent-card.invoice-review')!;
    expect(validateSnapshot(loaded.documents, [card.data as never])).toEqual([]);
  });
  it('detects dangling references', () => {
    const card = { ...(loaded.templates.get('agent-card.invoice-review')!.data as Record<string, unknown>), toolRefs: ['nope'], modelRefs: ['ghost'] };
    const issues = validateSnapshot(loaded.documents, [card as never]);
    expect(issues.map((i) => i.message)).toEqual(expect.arrayContaining(['dangling tool reference "nope"', 'dangling model reference "ghost"']));
  });
  it('detects missing required documents', () => {
    const docs = new Map(loaded.documents);
    docs.delete('tools');
    expect(validateSnapshot(docs).map((i) => i.message)).toContain('required document "tools" is missing');
  });
});

describe('templates', () => {
  it('release template validates', () => {
    const r = validateMarkdown(readFileSync(join(__dirname, '../../../config/templates/release.md')));
    expect(r.issues.filter((i) => i.severity === 'error')).toEqual([]);
  });
});
