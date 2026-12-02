// SPDX-License-Identifier: Apache-2.0
// Safe Markdown + YAML front matter parsing. Never evaluates expressions, never
// resolves includes, rejects aliases/anchors, custom tags, duplicate keys and
// non-JSON scalar types.
import { isAlias, isMap, isScalar, isSeq, parseDocument, stringify, visit, type Node } from 'yaml';
import { LIMITS } from '@acp/contracts';
import { hashCanonical } from './canonical';
import type { ValidationIssue } from '@acp/contracts';

export interface ParsedMarkdown {
  frontMatter: Record<string, unknown>;
  body: string;
  hash: string;
  sizeBytes: number;
}

export class ConfigParseError extends Error {
  constructor(public readonly issues: ValidationIssue[]) {
    super(issues.map((i) => `${i.path}: ${i.message}`).join('; '));
    this.name = 'ConfigParseError';
  }
}

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export function contentHash(frontMatter: unknown, body: string): string {
  return hashCanonical({ frontMatter, body: normaliseBody(body) });
}

function normaliseBody(body: string): string {
  return body.replace(/\r\n/g, '\n').replace(/\s+$/u, '') + '\n';
}

export function parseMarkdownDocument(source: string | Uint8Array): ParsedMarkdown {
  const issues: ValidationIssue[] = [];
  const fail = (path: string, message: string): never => {
    throw new ConfigParseError([...issues, { path, message, severity: 'error' }]);
  };
  let text: string;
  if (typeof source === 'string') {
    text = source;
  } else {
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(source);
    } catch {
      return fail('/', 'document is not valid UTF-8');
    }
  }
  const sizeBytes = Buffer.byteLength(text, 'utf8');
  if (sizeBytes > LIMITS.configDocumentBytes) fail('/', `document exceeds ${LIMITS.configDocumentBytes} bytes`);
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  text = text.replace(/\r\n/g, '\n');
  if (!text.startsWith('---\n')) fail('/', 'document must begin with YAML front matter delimited by ---');
  const end = text.indexOf('\n---', 4);
  if (end < 0) fail('/', 'front matter is not terminated by ---');
  const afterDelimiter = text.slice(end + 4);
  if (afterDelimiter.length > 0 && !afterDelimiter.startsWith('\n')) fail('/', 'front matter terminator must be on its own line');
  const yamlSource = text.slice(4, end + 1);
  const body = afterDelimiter.replace(/^\n/, '');

  const doc = parseDocument(yamlSource, {
    uniqueKeys: true,
    schema: 'core',
    merge: false,
    strict: true,
    prettyErrors: true,
    version: '1.2',
  });
  for (const e of doc.errors) issues.push({ path: '/', message: `YAML: ${e.message.split('\n')[0]}`, severity: 'error' });
  if (issues.length) throw new ConfigParseError(issues);

  visit(doc, {
    Alias() {
      issues.push({ path: '/', message: 'YAML aliases are not permitted', severity: 'error' });
      return visit.BREAK;
    },
    Node(_key, node: Node) {
      if ('anchor' in node && node.anchor) issues.push({ path: '/', message: `YAML anchors are not permitted (&${node.anchor})`, severity: 'error' });
      if ('tag' in node && node.tag && !node.tag.startsWith('tag:yaml.org,2002:')) {
        issues.push({ path: '/', message: `custom YAML tags are not permitted (${node.tag})`, severity: 'error' });
      }
      if (isScalar(node) && node.tag && /binary|timestamp|set|omap|pairs/.test(node.tag)) {
        issues.push({ path: '/', message: `YAML tag ${node.tag} is not permitted`, severity: 'error' });
      }
      return undefined;
    },
    Pair(_key, pair) {
      if (!isScalar(pair.key) || typeof pair.key.value !== 'string') {
        issues.push({ path: '/', message: 'mapping keys must be plain strings', severity: 'error' });
      }
      return undefined;
    },
  });
  if (issues.length) throw new ConfigParseError(issues);
  if (!isMap(doc.contents)) fail('/', 'front matter must be a mapping');

  const value = doc.toJS({ maxAliasCount: 0 }) as unknown;
  checkJsonValue(value, '', issues);
  if (issues.length) throw new ConfigParseError(issues);
  const frontMatter = value as Record<string, unknown>;
  return { frontMatter, body, hash: contentHash(frontMatter, body), sizeBytes };
}

function checkJsonValue(value: unknown, path: string, issues: ValidationIssue[]): void {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) issues.push({ path: path || '/', message: 'non-finite numbers are not permitted', severity: 'error' });
    else if (Number.isInteger(value) && !Number.isSafeInteger(value)) issues.push({ path: path || '/', message: 'integer exceeds safe range', severity: 'error' });
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((v, i) => checkJsonValue(v, `${path}/${i}`, issues));
    return;
  }
  if (typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (FORBIDDEN_KEYS.has(k)) issues.push({ path: `${path}/${k}`, message: 'forbidden key', severity: 'error' });
      checkJsonValue(v, `${path}/${k}`, issues);
    }
    return;
  }
  issues.push({ path: path || '/', message: `unsupported value type (${Object.prototype.toString.call(value)})`, severity: 'error' });
}

/** Serialises structured front matter and body back to Markdown. */
export function toMarkdown(frontMatter: Record<string, unknown>, body: string): string {
  const yamlText = stringify(frontMatter, { aliasDuplicateObjects: false, lineWidth: 0, version: '1.2' });
  return `---\n${yamlText}---\n${normaliseBody(body)}`;
}

// re-export type guards used by tests
export { isAlias, isSeq };
