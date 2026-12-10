// SPDX-License-Identifier: Apache-2.0
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { ConfigParseError, canonicalJson, contentHash, hashCanonical, loadConfigDirectory, parseMarkdownDocument, sha256Hex } from '../src/index';
import { frontMatterOf, md } from './fixtures';

const issuesOf = (src: string | Uint8Array) => {
  try {
    parseMarkdownDocument(src);
  } catch (e) {
    if (e instanceof ConfigParseError) return e.issues;
    throw e;
  }
  return [];
};

describe('parseMarkdownDocument edge cases', () => {
  it('strips a UTF-8 byte order mark and normalises CRLF', () => {
    const p = parseMarkdownDocument('﻿---\r\na: 1\r\n---\r\n# Body\r\n');
    expect(p.frontMatter).toEqual({ a: 1 });
    expect(p.body).toBe('# Body\n');
  });

  it('accepts bytes and reports the UTF-8 size', () => {
    const p = parseMarkdownDocument(new TextEncoder().encode('---\nname: "é"\n---\n'));
    expect(p.frontMatter).toEqual({ name: 'é' });
    expect(p.sizeBytes).toBe(19);
    expect(p.body).toBe('');
  });

  it('accepts a document that ends right after the terminator', () => {
    expect(parseMarkdownDocument('---\na: 1\n---').body).toBe('');
  });

  it('rejects unterminated front matter', () => {
    expect(issuesOf('---\na: 1\n')).toEqual([{ path: '/', message: 'front matter is not terminated by ---', severity: 'error' }]);
  });

  it('rejects a terminator that is not on its own line', () => {
    expect(issuesOf('---\na: 1\n---x\nbody')).toEqual([{ path: '/', message: 'front matter terminator must be on its own line', severity: 'error' }]);
  });

  it('rejects front matter that is not a mapping', () => {
    expect(issuesOf('---\n- a\n- b\n---\n')).toEqual([{ path: '/', message: 'front matter must be a mapping', severity: 'error' }]);
    expect(issuesOf('---\njust a string\n---\n')).toEqual([{ path: '/', message: 'front matter must be a mapping', severity: 'error' }]);
  });

  it('rejects integers outside the safe range with a nested path', () => {
    expect(issuesOf('---\nouter:\n  big: 9007199254740993\n---\n')).toEqual([{ path: '/outer/big', message: 'integer exceeds safe range', severity: 'error' }]);
  });

  it('reports non-finite numbers inside arrays with their index path', () => {
    expect(issuesOf('---\nlist: [1, .nan]\n---\n')).toEqual([{ path: '/list/1', message: 'non-finite numbers are not permitted', severity: 'error' }]);
  });

  it('rejects forbidden keys at any depth', () => {
    expect(issuesOf('---\nouter:\n  constructor: 1\n---\n')).toContainEqual({ path: '/outer/constructor', message: 'forbidden key', severity: 'error' });
    expect(issuesOf('---\nprototype: x\n---\n')).toContainEqual({ path: '/prototype', message: 'forbidden key', severity: 'error' });
  });

  it('reports YAML syntax errors with a YAML prefix', () => {
    const issues = issuesOf('---\na: [1, 2\n---\n');
    expect(issues.length).toBeGreaterThan(0);
    expect(issues.every((i) => i.message.startsWith('YAML: '))).toBe(true);
  });

  it('rejects anchors even without aliases', () => {
    expect(issuesOf('---\na: &anchor 1\n---\n')).toContainEqual({ path: '/', message: 'YAML anchors are not permitted (&anchor)', severity: 'error' });
  });

  it('allows standard YAML tags on supported scalars', () => {
    expect(parseMarkdownDocument('---\na: !!str 1\n---\n').frontMatter).toEqual({ a: '1' });
  });

  it('rejects non-string mapping keys', () => {
    expect(issuesOf('---\n1: a\n---\n')).toContainEqual({ path: '/', message: 'mapping keys must be plain strings', severity: 'error' });
  });

  it('builds the error message from all issues', () => {
    const e = new ConfigParseError([
      { path: '/a', message: 'one', severity: 'error' },
      { path: '/b', message: 'two', severity: 'error' },
    ]);
    expect(e.message).toBe('/a: one; /b: two');
    expect(e.name).toBe('ConfigParseError');
  });
});

describe('hashing', () => {
  it('ignores trailing whitespace and line endings in the body', () => {
    expect(contentHash({ a: 1 }, 'x\r\ny  \n\n')).toBe(contentHash({ a: 1 }, 'x\ny'));
    expect(contentHash({ a: 1 }, 'x')).not.toBe(contentHash({ a: 2 }, 'x'));
  });

  it('drops undefined object members and keeps array order', () => {
    expect(canonicalJson({ b: undefined, a: [3, 1, { z: null, y: 1 }] })).toBe('{"a":[3,1,{"y":1,"z":null}]}');
    expect(hashCanonical({ a: 1, b: 2 })).toBe(hashCanonical({ b: 2, a: 1 }));
    expect(sha256Hex('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  });
});

describe('loadConfigDirectory', () => {
  const dir = mkdtempSync(join(tmpdir(), 'acp-config-test-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('skips READMEs and non-Markdown files, recurses, and reports invalid and duplicate documents', () => {
    const rules = md(frontMatterOf('config/example/rules.md'));
    const card = md(frontMatterOf('config/example/use-cases/invoice-matching.md'));
    writeFileSync(join(dir, 'README.md'), '# not a config document');
    writeFileSync(join(dir, 'notes.txt'), 'ignored');
    writeFileSync(join(dir, 'people.json'), '{}');
    writeFileSync(join(dir, 'a-rules.md'), rules);
    writeFileSync(join(dir, 'b-rules-copy.md'), rules);
    writeFileSync(join(dir, 'broken.md'), '---\nkind: Nope\nschemaVersion: 1\n---\n');
    mkdirSync(join(dir, 'cards'));
    writeFileSync(join(dir, 'cards', 'one.md'), card);
    writeFileSync(join(dir, 'cards', 'two.md'), card);
    writeFileSync(join(dir, 'cards', 'README.md'), 'nested readme is not skipped');

    const loaded = loadConfigDirectory(dir);
    expect([...loaded.documents.keys()]).toEqual(['rules']);
    expect([...loaded.templates.keys()]).toEqual(['use-case-card.invoice-matching']);
    expect(loaded.sources.get('rules')).toBe(rules);
    expect(loaded.errors.map((e) => e.file)).toEqual(['b-rules-copy.md', 'broken.md', join('cards', 'README.md'), join('cards', 'two.md')]);
    expect(loaded.errors[0]!.issues).toEqual([{ path: '/', message: 'duplicate document id rules', severity: 'error' }]);
    expect(loaded.errors[1]!.issues[0]!.path).toBe('/kind');
    expect(loaded.errors[3]!.issues).toEqual([{ path: '/', message: 'duplicate document id use-case-card.invoice-matching', severity: 'error' }]);
  });
});
