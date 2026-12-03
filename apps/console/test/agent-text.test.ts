// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import type { AgentSummary, IamVerification } from '@acp/contracts';
import { CONTROL, blankCard, cardBody, cardMarkdown, cardNotes, cardProblems, controlRank, controlText, describePolicy, modelText, rolePreview, suggestAgentId, tidyCard, trustText, type AgentCardData } from '../src/agentText';

const card = (c: Partial<AgentCardData> = {}): AgentCardData => ({ ...blankCard(), id: 'invoice-review', name: 'Invoice Review', businessUnitId: 'finance', purpose: 'Check supplier invoices against purchase orders.', ...c });
const controlled = (accessProfile: AgentSummary['accessProfile'], iam: IamVerification) => ({ accessProfile, coverage: { iam } as AgentSummary['coverage'] });

describe('how an agent is controlled', () => {
  it('tells managed and registered agents apart', () => {
    expect(CONTROL['iam-managed'].managed).toBe(true);
    expect(CONTROL['restricted-network'].managed).toBe(true);
    expect(CONTROL.registered.managed).toBe(false);
    expect(controlText(controlled('registered', 'not_managed'))).toBe('Registered only');
    expect(controlText(controlled('iam-managed', 'unverified'))).toBe('IAM managed by ACP (role not yet verified on aws)');
  });

  it('ranks control by strength: registered, then a managed role by how far it has been checked', () => {
    const order = [
      controlled('registered', 'not_managed'),
      controlled('iam-managed', 'unverified'),
      controlled('restricted-network', 'unverified'),
      controlled('iam-managed', 'simulated'),
      controlled('iam-managed', 'verified'),
      controlled('restricted-network', 'verified'),
    ];
    const ranks = order.map(controlRank);
    expect(ranks).toEqual([...ranks].sort((a, b) => a - b));
    expect(new Set(ranks).size).toBe(ranks.length);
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
    const written = cardMarkdown(card({ businessOwnerUserId: 'owner@example.org', accessProfile: 'registered', modelRefs: ['meridian-70b', 'meridian-8b'], toolRefs: ['erp-read'], tags: ['finance'] }), '# Invoice Review\n\n## Purpose\nText.\n\n');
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
        'runtime:',
        '  provider: aws',
        '  service: lambda',
        '  managedByACP: false',
        'accessProfile: registered',
        'modelRefs: [meridian-70b, meridian-8b]',
        'toolRefs: [erp-read]',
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

  it('keeps a card’s free text when its title and purpose are rewritten from the form', () => {
    const body = '# Old Name\n\nA line before any section.\n\n## Purpose\nOld purpose.\n\n## Limitations\nNever pays an invoice.\n\n## Notes\nRuns nightly.\n';
    const notes = cardNotes(body);
    expect(notes).toBe('A line before any section.\n\n## Limitations\nNever pays an invoice.\n\n## Notes\nRuns nightly.');
    expect(cardBody({ name: 'New Name', purpose: 'New purpose.' }, notes)).toBe('# New Name\n\nA line before any section.\n\n## Purpose\nNew purpose.\n\n## Limitations\nNever pays an invoice.\n\n## Notes\nRuns nightly.\n');
    expect(cardBody({ name: 'New Name', purpose: 'New purpose.' }, '  ')).toBe('# New Name\n\n## Purpose\nNew purpose.\n');
    expect(cardNotes(cardBody({ name: 'New Name', purpose: 'New purpose.' }, notes))).toBe(notes);
  });

  it('previews a managed role from the form, saying plainly when no model is chosen', () => {
    expect(rolePreview({ id: 'invoice-review', modelRefs: [] }).map((l) => l.text)).toEqual([
      'Call Agent Control Plane’s agent API: ask for permits, send tool requests and report its runs',
      'Write its own logs',
      'Call no model: none is chosen yet, so the role allows none',
    ]);
    expect(rolePreview({ id: 'invoice-review', modelRefs: ['meridian-8b'] })[2]).toEqual({ text: 'Call these models, once each is approved in the catalogue and allowed by policy', items: ['meridian-8b'] });
    expect(rolePreview({ id: 'invoice-review', modelRefs: [] })[1]!.items).toEqual(['/aws/lambda/invoice-review-sbx*', '/aws/lambda/invoice-review-prod*']);
  });
});

describe('an IAM policy in plain words', () => {
  it('names models and profiles as people know them', () => {
    expect(modelText('arn:aws:bedrock:us-east-1::foundation-model/vendor.model-a-v1:0')).toBe('vendor.model-a-v1:0 in us-east-1');
    expect(modelText('arn:aws:bedrock:us-east-1:123456789012:inference-profile/us.vendor.model-b-v1:0')).toBe('inference profile us.vendor.model-b-v1:0 in us-east-1');
    expect(modelText('arn:aws:bedrock:::foundation-model/vendor.model-c-v1:0')).toBe('vendor.model-c-v1:0 in any Region of its profile');
    expect(modelText('not-an-arn')).toBe('not-an-arn');
  });

  it('reads a trust policy', () => {
    expect(trustText({ Statement: [{ Effect: 'Allow', Action: ['sts:AssumeRole'], Principal: { Service: 'lambda.amazonaws.com' }, Condition: { StringEquals: { 'aws:SourceAccount': '123456789012' } } } as never] })).toBe(
      'Only AWS Lambda functions in account 123456789012 can use this role.',
    );
    expect(trustText(undefined)).toBe('See the trust policy for who can use this role.');
  });

  it('lists a statement it does not recognise as it is', () => {
    const summary = describePolicy({ Statement: [{ Sid: 'Custom', Effect: 'Allow', Action: 'sns:Publish', Resource: 'arn:aws:sns:us-east-1:123456789012:topic' }, { Sid: 'Other', Effect: 'Deny', Action: ['ec2:*'], Resource: '*' }] });
    expect(summary.allows).toEqual([{ text: 'Allow sns:Publish', items: ['arn:aws:sns:us-east-1:123456789012:topic'] }]);
    expect(summary.denies).toEqual([{ text: 'Deny ec2:*', items: [] }]);
  });
});
