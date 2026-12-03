// SPDX-License-Identifier: Apache-2.0
// Bundled default documents (dist/lambdas/<fn>/defaults.json) are read next to the module.
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('node:fs', async (importOriginal) => ({ ...(await importOriginal<typeof import('node:fs')>()), readFileSync: vi.fn() }));

import { readFileSync } from 'node:fs';
import { loadBundledDefaults } from '../src/defaults';

const read = vi.mocked(readFileSync);
afterEach(() => read.mockReset());

describe('loadBundledDefaults', () => {
  it('reads defaults.json beside the module and returns its documents', () => {
    const documents = [{ docId: 'organisation', markdown: '---\nkind: Organisation\n---\n' }];
    read.mockReturnValue(JSON.stringify({ documents }));
    expect(loadBundledDefaults()).toEqual(documents);
    const [url, encoding] = read.mock.calls[0]!;
    expect(url).toBeInstanceOf(URL);
    expect((url as URL).pathname).toMatch(/\/services\/control-api\/src\/defaults\.json$/);
    expect(encoding).toBe('utf8');
  });

  it('rejects malformed bundles', () => {
    read.mockReturnValue(JSON.stringify({ documents: { organisation: 'x' } }));
    expect(() => loadBundledDefaults()).toThrow(/malformed/);
    read.mockReturnValue('{}');
    expect(() => loadBundledDefaults()).toThrow(/malformed/);
    read.mockReturnValue('not json');
    expect(() => loadBundledDefaults()).toThrow(SyntaxError);
  });

  it('propagates a missing bundle', () => {
    read.mockImplementation(() => {
      throw Object.assign(new Error('ENOENT: no such file'), { code: 'ENOENT' });
    });
    expect(() => loadBundledDefaults()).toThrow(/ENOENT/);
  });
});
