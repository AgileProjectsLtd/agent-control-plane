// SPDX-License-Identifier: Apache-2.0
// A use-case card is typed into a form, sent as fields, written by the server as a Markdown document and read
// back by the same parser. These tests hold each step to the next: every shipped card survives the trip, and
// awkward text is never misread as YAML.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { parseMarkdownDocument, validateMarkdown } from '@acp/config';
import type { OrganisationDocument, UseCaseCardDocument, UseCaseDetail } from '@acp/contracts';
import { createBody, emptyForm, formFromDetail, updateBody, type CardForm } from '../../apps/console/src/cardForm';
import { DEMO_CONTENT_DIR, createHarness, type Api } from '../../scripts/local/harness';
import { createWorkspace } from '../../scripts/local/scenario';

const cardFiles = readdirSync(join(DEMO_CONTENT_DIR, 'use-cases'))
  .filter((f) => f.endsWith('.md'))
  .sort();
const organisation = parseMarkdownDocument(readFileSync(join(DEMO_CONTENT_DIR, 'organisation.md'))).frontMatter as unknown as OrganisationDocument;

describe('the card the register writes', () => {
  let api: Api;
  beforeAll(async () => {
    const h = createHarness();
    const workspaceId = await createWorkspace(h, 'alex', 'Card round trips', organisation.currency);
    api = h.as('alex', workspaceId);
    const r = await api.put('/api/v1/organisation', { businessUnits: [{ id: 'whole-organisation', name: 'Whole organisation' }, ...organisation.businessUnits] });
    expect(r.status, r.text).toBe(200);
  });

  it('finds the shipped cards', () => {
    expect(cardFiles.length).toBeGreaterThan(10);
  });

  it.each(cardFiles)('reads back as the same card after being registered and exported: %s', async (file) => {
    const original = validateMarkdown(readFileSync(join(DEMO_CONTENT_DIR, 'use-cases', file)));
    expect(original.issues).toEqual([]);
    const { kind: _kind, schemaVersion: _version, ...fields } = original.document!.data as unknown as UseCaseCardDocument;
    const created = await api.post('/api/v1/use-cases', { card: fields, notes: original.document!.body, alreadyInUse: true });
    expect(created.status, created.text).toBe(201);
    const detail = created.body.data as UseCaseDetail;
    expect(detail.card).toEqual(original.document!.data);
    expect(detail.notes).toBe(original.document!.body.trim());

    const exported = await api.get(`/api/v1/use-cases/${fields.id}/card`);
    expect(exported.status).toBe(200);
    const after = validateMarkdown(exported.text);
    expect(after.issues).toEqual([]);
    expect(after.document!.data).toEqual(original.document!.data);
    expect(after.document!.body.trim()).toBe(original.document!.body.trim());
    // The same content has the same hash, whoever wrote the file.
    expect(after.document!.hash).toBe(detail.cardHash);
    expect(after.document!.hash).toBe(original.document!.hash);

    // Saving it again from the form, unchanged, changes nothing about the card.
    const saved = await api.put(`/api/v1/use-cases/${fields.id}`, updateBody(formFromDetail(detail), detail));
    expect(saved.status, saved.text).toBe(200);
    expect((saved.body.data as UseCaseDetail).card).toEqual(original.document!.data);
    expect(validateMarkdown((await api.get(`/api/v1/use-cases/${fields.id}/card`)).text).document!.hash).toBe(original.document!.hash);
  });
});

describe('text that YAML could misread', () => {
  const awkward: Partial<CardForm> = {
    stage: 'in_use',
    name: 'Yes: “quoted” #1 — null',
    provider: 'no',
    product: '- [x] {on}: off',
    businessUnitId: 'whole-organisation',
    ownerName: 'null',
    ownerEmail: 'A.B+C@Example.org',
    technicalContact: '2026-12-02',
    usedBy: '1e3',
    purpose: 'Line one.\nLine two: with a colon, a # and a "quote".\n---\nkind: Organisation',
    limitations: '~',
    recordUrl: 'https://example.org/records?id=1&x=%20#frag',
    dataCategories: ['internal', 'personal'],
    risk: 'high',
    benefitMethod: 'quality',
    notes: '---\nkind: Rules\n---\n# Not front matter\n\n<script>alert(1)</script>\n\n| a | b |\n|---|---|',
  };

  it('comes back exactly as typed, through the form, the API and the Markdown file', async () => {
    const h = createHarness();
    const api = h.as('alex', await createWorkspace(h, 'alex'));
    const form: CardForm = { ...emptyForm(), ...awkward };
    const created = await api.post('/api/v1/use-cases', createBody(form));
    expect(created.status, created.text).toBe(201);
    const detail = created.body.data as UseCaseDetail;
    expect(detail.state).toBe('live');
    expect(detail.useCaseId).toMatch(/^[a-z][a-z0-9-]*$/);

    const text = (await api.get(`/api/v1/use-cases/${detail.useCaseId}/card`)).text;
    const parsed = validateMarkdown(text);
    expect(parsed.issues).toEqual([]);
    expect(parsed.document!.kind).toBe('UseCaseCard');
    expect(parsed.document!.data).toEqual({
      kind: 'UseCaseCard',
      schemaVersion: 1,
      id: detail.useCaseId,
      name: awkward.name,
      type: 'assistant',
      provider: 'no',
      product: awkward.product,
      businessUnitId: 'whole-organisation',
      ownerName: 'null',
      ownerEmail: 'a.b+c@example.org',
      technicalContact: '2026-12-02',
      risk: 'high',
      purpose: awkward.purpose,
      usedBy: '1e3',
      dataCategories: ['internal', 'personal'],
      limitations: '~',
      benefitMethod: 'quality',
      recordUrl: awkward.recordUrl,
    });
    expect(parsed.document!.body.trim()).toBe(awkward.notes);
    // What was typed as notes stays notes: it cannot add or replace a field of the card.
    expect(text.match(/^kind: /gm)).toHaveLength(2);
    expect(text.split('\n').slice(0, 2)).toEqual(['---', 'kind: UseCaseCard']);

    // And the form shows it again as it was typed.
    const reopened = formFromDetail(detail);
    for (const [field, value] of Object.entries(awkward)) {
      expect(reopened[field as keyof CardForm], field).toEqual(field === 'ownerEmail' ? 'a.b+c@example.org' : value);
    }
  });

  it('boxes left empty are left out of the file, not written as empty text', async () => {
    const h = createHarness();
    const api = h.as('alex', await createWorkspace(h, 'alex'));
    const form: CardForm = { ...emptyForm({ businessUnitId: 'whole-organisation' }), name: 'Plain idea', provider: 'Example vendor', purpose: 'To see what is left out.' };
    const created = await api.post('/api/v1/use-cases', createBody(form));
    expect(created.status, created.text).toBe(201);
    const text = (await api.get('/api/v1/use-cases/plain-idea/card')).text;
    expect(Object.keys(parseMarkdownDocument(text).frontMatter)).toEqual(['kind', 'schemaVersion', 'id', 'name', 'type', 'provider', 'businessUnitId', 'risk', 'purpose', 'dataCategories']);
    expect(text).not.toMatch(/: ""|: ''|: null|: ~/);
    expect(created.body.data).toMatchObject({ state: 'idea', notes: '' });
  });
});
