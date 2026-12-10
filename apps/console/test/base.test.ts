import { describe, expect, it } from 'vitest';
import { basePathFrom, PROJECT_WEBSITE, websiteUrl } from '../src/base';

describe('console base path (path-prefix hosting)', () => {
  it('is empty at the origin root and the prefix (no trailing slash) under /demo/', () => {
    expect(basePathFrom('https://acp.example.org/')).toBe('');
    expect(basePathFrom('https://acp.example.org/demo/')).toBe('/demo');
    expect(basePathFrom('https://acp.example.org/a/b/')).toBe('/a/b');
  });
  it('uses the directory when the base points at a document, and tolerates bad input', () => {
    expect(basePathFrom('https://acp.example.org/use-cases/x')).toBe('/use-cases');
    expect(basePathFrom('https://acp.example.org/index.html')).toBe('');
    expect(basePathFrom('not a url')).toBe('');
  });
});

describe('where the demo logo leads', () => {
  it('uses the website named by the hosting stack', () => {
    expect(websiteUrl('https://site.example.org/', '/demo')).toBe('https://site.example.org/');
    expect(websiteUrl('/', '/demo')).toBe('/');
  });
  it('falls back to the site at the origin root under a prefix, and to the project website otherwise', () => {
    expect(websiteUrl(undefined, '/demo')).toBe('/');
    expect(websiteUrl(undefined, '')).toBe(PROJECT_WEBSITE);
  });
  it('ignores anything that is not an https or same-origin address', () => {
    expect(websiteUrl('javascript:alert(1)', '')).toBe(PROJECT_WEBSITE);
    expect(websiteUrl('//other.example.org/', '/demo')).toBe('/');
    expect(websiteUrl('http://site.example.org/', '')).toBe(PROJECT_WEBSITE);
  });
});
