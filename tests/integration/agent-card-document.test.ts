// SPDX-License-Identifier: Apache-2.0
// The console writes Agent Cards from a form and reads compiled IAM roles out in words. These tests hold the
// console's writer to the server's parser, and its role summary to the roles the compiler actually produces.
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadConfigDirectory, validateMarkdown } from '@acp/config';
import type { AgentCardDocument, AgentPermissionsDocument, PermissionsBoundaryDocument } from '@acp/contracts';
import { compileWorkloadRole } from '@acp/iam-policy-compiler';
import { blankCard, cardBody, cardMarkdown, cardNotes, describePolicy, trustText } from '../../apps/console/src/agentText';
import { markdownBody } from '../../apps/console/src/policyText';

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
    const card: AgentCardDocument = { ...blankCard(), id: 'no', name: 'Yes: “quoted” #1 — null', businessUnitId: 'on', purpose: 'Line one.\nLine two: with a colon, a # and a "quote".', businessOwnerUserId: 'null', technicalOwnerUserId: 'a.b+c@example.org', modelRefs: ['true', 'y'], toolRefs: [], tags: ['1', 'no'], successMetric: 'off' };
    const parsed = validateMarkdown(cardMarkdown(card, cardBody(card, '## Limitations\nNone yet.')));
    expect(parsed.issues.filter((i) => i.severity === 'error')).toEqual([]);
    expect(parsed.document!.data).toEqual(card);
  });
});

describe('a compiled role in plain words', () => {
  const loaded = loadConfigDirectory(join(root, 'config/defaults'));
  const boundary = loaded.documents.get('permissions-boundary')!.data as unknown as PermissionsBoundaryDocument;
  const permissions: AgentPermissionsDocument = {
    ...(loaded.documents.get('permissions.invoice-review-permissions')!.data as unknown as AgentPermissionsDocument),
    grants: [
      { capability: 's3-read', mode: 'direct', resources: ['arn:aws:s3:::customer-invoices'], stages: ['production'] },
      { capability: 'dynamodb-read', mode: 'direct', resources: ['arn:aws:dynamodb:us-east-1:123456789012:table/suppliers'], stages: ['production'] },
    ],
  };
  const ctx = { partition: 'aws', accountId: '123456789012', region: 'us-east-1', installationName: 'acp', agentApiId: 'abc123defg', tablePrefix: 'acp-acp-', secretPrefix: 'acp/acp/' };
  const models = [
    { ref: 'direct', foundationModelArns: ['arn:aws:bedrock:us-east-1::foundation-model/vendor.model-a-v1:0'] },
    { ref: 'profiled', foundationModelArns: ['arn:aws:bedrock:us-west-2::foundation-model/vendor.model-b-v1:0'], inferenceProfileArn: 'arn:aws:bedrock:us-east-1:123456789012:inference-profile/us.vendor.model-b-v1:0' },
  ];
  const compile = (extra: Partial<Parameters<typeof compileWorkloadRole>[0]> = {}) => compileWorkloadRole({ ctx, agentId: 'invoice-review', stage: 'production', boundary, permissions, models, ...extra });

  it('says what the role allows, naming the models, buckets and tables', () => {
    const role = compile();
    const summary = describePolicy(role.inlinePolicy);
    expect(summary.allows).toEqual([
      { text: 'Call Agent Control Plane’s agent API: ask for permits, send tool requests and report its runs' },
      { text: 'Write its own logs', items: ['/aws/lambda/invoice-review-prod*'] },
      { text: 'Read objects in these S3 buckets', items: ['customer-invoices'] },
      { text: 'Read items from these DynamoDB tables', items: ['suppliers'] },
      { text: 'Call these approved models', items: ['vendor.model-a-v1:0 in us-east-1'] },
      { text: 'Call this approved inference profile', items: ['inference profile us.vendor.model-b-v1:0 in us-east-1'] },
      { text: 'Call these models only through inference profile us.vendor.model-b-v1:0 in us-east-1', items: ['vendor.model-b-v1:0 in us-west-2'] },
    ]);
    expect(summary.callsModels).toBe(true);
    expect(summary.modelAccessSuspended).toBe(false);
    expect(trustText(role.trustPolicy)).toBe('Only AWS Lambda functions in account 123456789012 can use this role.');
  });

  it('has words for every statement the compiler writes, so none is shown as raw actions', () => {
    const optedIn = { ...boundary, allowedCapabilities: [...boundary.allowedCapabilities, 'bedrock-default-project' as const] };
    for (const role of [compile(), compile({ boundary: optedIn }), compile({ modelAccessSuspended: true }), compile({ models: [], permissions: undefined })]) {
      const summary = describePolicy(role.inlinePolicy);
      expect(summary.allows.length + summary.denies.length).toBe(role.inlinePolicy.Statement.length);
      for (const line of [...summary.allows, ...summary.denies]) expect(line.text).not.toMatch(/^(Allow|Deny) [a-z0-9-]+:/);
    }
  });

  it('puts a tripped circuit breaker first and says no model can be called', () => {
    const summary = describePolicy(compile({ modelAccessSuspended: true }).inlinePolicy);
    expect(summary.modelAccessSuspended).toBe(true);
    expect(summary.callsModels).toBe(false);
    expect(summary.denies[0]!.text).toMatch(/^Model access is suspended/);
    expect(describePolicy(compile({ models: [] }).inlinePolicy).callsModels).toBe(false);
  });
});
