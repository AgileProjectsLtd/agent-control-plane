// Relative links between repository Markdown documents must resolve (the project website
// renders a pinned copy of docs/, so broken links would also break the published docs).
import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, normalize } from 'node:path';
import { REPO_ROOT } from '../../scripts/local/harness';

const md = execFileSync('git', ['-C', REPO_ROOT, 'ls-files', '*.md'], { encoding: 'utf8' }).split('\n').filter(Boolean);

describe('Markdown links', () => {
  it('every relative link resolves to a tracked file or directory', () => {
    const broken: string[] = [];
    for (const f of md) {
      const text = readFileSync(join(REPO_ROOT, f), 'utf8').replace(/```[\s\S]*?```/g, '');
      for (const m of text.matchAll(/\]\(([^)\s]+)\)/g)) {
        const target = m[1]!.split('#')[0]!;
        if (!target || /^(https?:|mailto:|\/)/.test(target)) continue;
        const resolved = normalize(join(dirname(join(REPO_ROOT, f)), decodeURIComponent(target)));
        if (!existsSync(resolved)) broken.push(`${f} -> ${m[1]}`);
      }
    }
    expect(broken).toEqual([]);
  });
});
