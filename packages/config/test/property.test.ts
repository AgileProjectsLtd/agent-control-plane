// SPDX-License-Identifier: Apache-2.0
// Property-based tests: the parser never fails in an unexpected way, and canonical hashing ignores key order.
import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { ConfigParseError, canonicalJson, parseMarkdownDocument } from '../src/index';

describe('markdown parsing (property-based)', () => {
  it('either parses or throws ConfigParseError for any input', () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 400 }), (body) => {
        for (const src of [body, `---\n${body}\n---\n# Doc\n`]) {
          try {
            parseMarkdownDocument(src);
          } catch (e) {
            expect(e).toBeInstanceOf(ConfigParseError);
          }
        }
      }),
      { numRuns: 300 },
    );
  });

  it('canonical JSON does not depend on key order', () => {
    fc.assert(
      fc.property(fc.dictionary(fc.string({ maxLength: 8 }), fc.jsonValue({ maxDepth: 2 })), (obj) => {
        const reversed = Object.fromEntries(Object.entries(obj).reverse());
        expect(canonicalJson(reversed)).toBe(canonicalJson(obj));
      }),
    );
  });
});
