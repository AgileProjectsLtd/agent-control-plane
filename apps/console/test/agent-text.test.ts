// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { COVERAGE_LEVELS } from '@acp/contracts';
import { DECLARED_EXPLANATION, blankCard, cardBody, cardMarkdown, cardNotes, cardProblems, coverageText, markdownBody, suggestAgentId, tidyCard, type AgentCardData } from '../src/agentText';

const card = (c: Partial<AgentCardData> = {}): AgentCardData => ({ ...blankCard(), id: 'invoice-review', name: 'Invoice Review', businessUnitId: 'finance', purpose: 'Check supplier invoices against purchase orders.', ...c });

describe('what the coverage label says', () => {
  it('calls a declared entry "Declared" and says plainly that the tool is not connected', () => {
    const text = coverageText('declared');
    expect(text.label).toBe('Declared');
    expect(text.explanation).toBe(DECLARED_EXPLANATION);
    expect(text.explanation).toMatch(/as entered by the owner/);
    expect(text.explanation).toMatch(/not connected to this tool/);
    expect(text.explanation).toMatch(/cannot switch it on or off/);
  });

  it('never describes an entry as governed, enforced, managed or controlled', () => {
    // The product's own name aside, the label and its explanation claim no control over the tool.
    const said = `${coverageText('declared').label} ${DECLARED_EXPLANATION}`.replaceAll('Agent Control Plane', '');
    expect(said).not.toMatch(/govern|enforc|manag|control|block/i);
  });

  it('makes no claim about levels that no provider connection supports yet', () => {
    for (const level of COVERAGE_LEVELS.filter((l) => l !== 'declared')) expect(coverageText(level).explanation).toBe('');
  });
});

describe('the Agent Card form', () => {
  it('suggests an ID from the name, numbered when taken', () => {
    expect(suggestAgentId('Invoice Review (EU)')).toBe('invoice-review-eu');
    expect(suggestAgentId('  42 Très Élégant Agent ')).toBe('tres-elegant-agent');
    expect(suggestAgentId('Invoice Review', ['invoice-review', 'invoice-review-2'])).toBe('invoice-review-3');
    expect(suggestAgentId('!!!')).toBe('');
  });

  it('explains what the server would refuse', () => {
    expect(cardProblems(card())).toEqual([]);
    const problems = cardProblems(card({ id: 'Bad ID', name: ' ', purpose: '', businessUnitId: '', technicalOwnerUserId: 'has space', modelRefs: ['Model_X'], successMetric: 'Invoices Matched', tags: ['OK?'] }));
    expect(problems).toHaveLength(8);
    expect(problems.join(' ')).toMatch(/Give the agent a name/);
    expect(problems.join(' ')).toMatch(/must start with a letter/);
    expect(problems.join(' ')).toMatch(/Model IDs use lower-case letters.*Model_X/);
    expect(cardProblems(card(), ['invoice-review'])).toEqual(['Another agent already has the ID “invoice-review”.']);
  });

  it('leaves empty optional values out of the document', () => {
    const tidy = tidyCard(card({ businessOwnerUserId: '  ', budgetRef: '', tags: [], technicalOwnerUserId: ' lena.brandt ' }));
    expect(tidy).not.toHaveProperty('businessOwnerUserId');
    expect(tidy).not.toHaveProperty('budgetRef');
    expect(tidy).not.toHaveProperty('tags');
    expect(tidy.technicalOwnerUserId).toBe('lena.brandt');
  });

  it('writes the card in the layout the shipped cards use', () => {
    const written = cardMarkdown(card({ businessOwnerUserId: 'owner@example.org', modelRefs: ['meridian-70b', 'meridian-8b'], budgetRef: 'standard-agent', benefitMethod: 'capacity_released', tags: ['finance'] }), '# Invoice Review\n\n## Purpose\nText.\n\n');
    expect(written).toBe(
      [
        '---',
        'kind: AgentCard',
        'schemaVersion: 1',
        'id: invoice-review',
        'name: "Invoice Review"',
        'businessUnitId: finance',
        'businessOwnerUserId: "owner@example.org"',
        'risk: low',
        'purpose: "Check supplier invoices against purchase orders."',
        'modelRefs: [meridian-70b, meridian-8b]',
        'budgetRef: standard-agent',
        'benefitMethod: capacity_released',
        'tags: [finance]',
        '---',
        '# Invoice Review',
        '',
        '## Purpose',
        'Text.',
        '',
      ].join('\n'),
    );
  });

  it('reads the body of a stored document, with or without front matter', () => {
    expect(markdownBody('---\nkind: AgentCard\n---\n# Title\n\nText.\n')).toBe('# Title\n\nText.\n');
    expect(markdownBody('---\nkind: AgentCard\n---')).toBe('');
    expect(markdownBody('# Title only\n')).toBe('# Title only\n');
  });

  it('keeps a card’s free text when its title and purpose are rewritten from the form', () => {
    const body = '# Old Name\n\nA line before any section.\n\n## Purpose\nOld purpose.\n\n## Limitations\nNever pays an invoice.\n\n## Notes\nRuns nightly.\n';
    const notes = cardNotes(body);
    expect(notes).toBe('A line before any section.\n\n## Limitations\nNever pays an invoice.\n\n## Notes\nRuns nightly.');
    expect(cardBody({ name: 'New Name', purpose: 'New purpose.' }, notes)).toBe('# New Name\n\nA line before any section.\n\n## Purpose\nNew purpose.\n\n## Limitations\nNever pays an invoice.\n\n## Notes\nRuns nightly.\n');
    expect(cardBody({ name: 'New Name', purpose: 'New purpose.' }, '  ')).toBe('# New Name\n\n## Purpose\nNew purpose.\n');
    expect(cardNotes(cardBody({ name: 'New Name', purpose: 'New purpose.' }, notes))).toBe(notes);
  });
});
