// SPDX-License-Identifier: Apache-2.0
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadDemoContent } from '../src/index';
import { CONTENT_DIR, content } from './helpers';

const dirs: string[] = [];
function copyContent(): string {
  const dir = mkdtempSync(join(tmpdir(), 'acp-demo-content-'));
  dirs.push(dir);
  cpSync(CONTENT_DIR, dir, { recursive: true });
  return dir;
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('loadDemoContent', () => {
  it('loads a copy identically to the shipped content', () => {
    const c = loadDemoContent(copyContent());
    expect(c.cards.map((x) => x.card.id)).toEqual(content().cards.map((x) => x.card.id));
    expect(c.profiles).toHaveLength(content().profiles.length);
    expect(c.configDocs.filter((d) => d.docId.startsWith('scenario.'))).toHaveLength(c.profiles.length);
  });

  it('refuses invalid configuration documents', () => {
    const dir = copyContent();
    writeFileSync(join(dir, 'config', 'broken.md'), '---\nkind: Nope\nschemaVersion: 1\n---\n');
    expect(() => loadDemoContent(dir)).toThrow(/^invalid demo config: .*broken\.md/);
  });

  it('refuses invalid scenario profiles', () => {
    const dir = copyContent();
    writeFileSync(join(dir, 'scenarios', 'zz-broken.md'), '---\nkind: ScenarioProfile\nschemaVersion: 1\n---\n');
    expect(() => loadDemoContent(dir)).toThrow(`invalid scenario ${join(dir, 'scenarios', 'zz-broken.md')}`);
  });

  it('refuses agent files that are invalid or not Agent Cards', () => {
    const dir = copyContent();
    cpSync(join(dir, 'config', 'roles.md'), join(dir, 'agents', 'zz-roles.md'));
    expect(() => loadDemoContent(dir)).toThrow(`invalid agent card ${join(dir, 'agents', 'zz-roles.md')}`);
    const dir2 = copyContent();
    writeFileSync(join(dir2, 'agents', 'nested-not-md.txt'), 'ignored');
    writeFileSync(join(dir2, 'agents', 'zz-bad.md'), 'no front matter');
    expect(() => loadDemoContent(dir2)).toThrow(`invalid agent card ${join(dir2, 'agents', 'zz-bad.md')}`);
  });

  it('fails when people or seed data are missing', () => {
    const dir = copyContent();
    rmSync(join(dir, 'seed.json'));
    expect(() => loadDemoContent(dir)).toThrow();
  });
});
