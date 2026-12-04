// SPDX-License-Identifier: Apache-2.0
// The console writes Agent Cards from a form. These tests hold the console's writer to the server's parser:
// every shipped card must survive being rewritten, and awkward values must not be misread as YAML.
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { validateMarkdown } from '@acp/config';
import type { AgentCardDocument } from '@acp/contracts';
import { blankCard, cardBody, cardMarkdown, cardNotes, markdownBody } from '../../apps/console/src/agentText';

const root = join(__dirname, '../..');
const shipped = ['config/demo/agents', 'config/defaults'].flatMap((dir) =>
  readdirSync(join(root, dir))
    .filter((f) => f.endsWith('.md'))
    .map((f) => join(root, dir, f))
    .filter((f) => /^kind: AgentCard$/m.test(readFileSync(f, 'utf8'))),
);

describe('the Agent Card the form writes', () => {
  it('finds the shipped cards', () => {
    expect(shipped.length).toBeGreaterThan(10);
  });

  it.each(shipped)('parses to the same card after being rewritten: %s', (file) => {
    const original = readFileSync(file, 'utf8');
    const before = validateMarkdown(original);
    expect(before.valid).toBe(true);
    const data = before.document!.data as unknown as AgentCardDocument;
    const body = markdownBody(original);
    const after = validateMarkdown(cardMarkdown(data, body));
    expect(after.issues.filter((i) => i.severity === 'error')).toEqual([]);
    expect(after.document!.data).toEqual(before.document!.data);
    // Editing through the form rewrites the title and purpose and keeps every other section.
    const rebuilt = validateMarkdown(cardMarkdown(data, cardBody(data, cardNotes(body))));
    expect(rebuilt.document!.data).toEqual(before.document!.data);
    for (const heading of body.match(/^## (?!Purpose).*$/gm) ?? []) expect(cardBody(data, cardNotes(body))).toContain(heading);
  });

  it('writes a card the server accepts for values that YAML could misread', () => {
    const card: AgentCardDocument = { ...blankCard(), id: 'no', name: 'Yes: “quoted” #1 — null', businessUnitId: 'on', purpose: 'Line one.\nLine two: with a colon, a # and a "quote".', businessOwnerUserId: 'null', technicalOwnerUserId: 'a.b+c@example.org', modelRefs: ['true', 'y'], tags: ['1', 'no'], successMetric: 'off' };
    const parsed = validateMarkdown(cardMarkdown(card, cardBody(card, '## Limitations\nNone yet.')));
    expect(parsed.issues.filter((i) => i.severity === 'error')).toEqual([]);
    expect(parsed.document!.data).toEqual(card);
  });
});
