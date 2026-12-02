import { describe, expect, it } from 'vitest';
import { basePathFrom } from '../src/base';

describe('console base path (path-prefix hosting)', () => {
  it('is empty at the origin root and the prefix (no trailing slash) under /demo/', () => {
    expect(basePathFrom('https://acp.example.org/')).toBe('');
    expect(basePathFrom('https://acp.example.org/demo/')).toBe('/demo');
    expect(basePathFrom('https://acp.example.org/a/b/')).toBe('/a/b');
  });
  it('uses the directory when the base points at a document, and tolerates bad input', () => {
    expect(basePathFrom('https://acp.example.org/agents/x')).toBe('/agents');
    expect(basePathFrom('https://acp.example.org/index.html')).toBe('');
    expect(basePathFrom('not a url')).toBe('');
  });
});
