// SPDX-License-Identifier: Apache-2.0
// The console's policy builder writes the Markdown document itself. These tests hold that document to the
// server's own parser and validator: what the builder writes must read back as exactly what was meant.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseMarkdownDocument, validateMarkdown } from '@acp/config';
import type { PolicySetDocument } from '@acp/contracts';
import { markdownBody, policyMarkdown, type PolicyRule } from '../../apps/console/src/policyText';

const rule = (r: Partial<PolicyRule> & Pick<PolicyRule, 'id'>): PolicyRule => ({ action: 'tool.invoke', match: {}, effect: 'deny', ...r });
const set = (rules: PolicyRule[], extra: Partial<PolicySetDocument> = {}): PolicySetDocument => ({ kind: 'PolicySet', schemaVersion: 1, id: 'enterprise-baseline', rules, ...extra });
const shipped = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');

describe('policy documents written by the console', () => {
  it.each(['config/defaults/policy-baseline.md', 'config/demo/config/policy-baseline.md'])('rewrites %s without changing what it says', (path) => {
    const source = shipped(path);
    const parsed = parseMarkdownDocument(source);
    const written = policyMarkdown(parsed.frontMatter as unknown as PolicySetDocument, markdownBody(source));
    const again = parseMarkdownDocument(written);
    expect(again.frontMatter).toEqual(parsed.frontMatter);
    expect(again.body).toBe(parsed.body);
    expect(again.hash).toBe(parsed.hash);
    expect(validateMarkdown(written).valid).toBe(true);
  });

  it('keeps awkward text intact through the server parser', () => {
    const doc = set(
      [
        rule({
          id: 'awkward',
          description: 'Says "no": #not a comment, {braces}, [brackets], a\\backslash,\nand a second line — with “curly quotes”.',
          effect: 'allow',
          match: { toolId: { in: ['crm-write', 'erp-write'] }, modelOriginJurisdiction: { notIn: ['NO', 'US', 'yes', 'null', 'on'] }, toolApproved: true, stage: 'sandbox' },
          expiresAt: '2027-03-01T00:00:00Z',
          exceptionReference: 'EXC-12: approved by "risk"',
        }),
        rule({ id: 'plain', match: {} }),
      ],
      { description: 'Baseline: tools & models', scope: { level: 'agent', agentId: 'code-review', stage: 'production' } },
    );
    const body = '# Notes\n\n---\n\nA body with its own rule line.\n';
    const parsed = parseMarkdownDocument(policyMarkdown(doc, body));
    expect(parsed.frontMatter).toEqual(doc);
    expect(parsed.body).toBe(body);
  });

  it('writes an empty policy the server accepts as a document', () => {
    expect(parseMarkdownDocument(policyMarkdown(set([]), '')).frontMatter).toEqual(set([]));
  });
});
