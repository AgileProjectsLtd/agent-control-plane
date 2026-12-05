// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import type { UseCaseDetail } from '@acp/contracts';
import { cardFromForm, checkForm, createBody, emptyForm, fieldForPath, formFromDetail, updateBody, type CardForm } from '../src/cardForm';

const filled = (over: Partial<CardForm> = {}): CardForm => ({
  ...emptyForm({ businessUnitId: 'finance' }),
  name: '  Copilot for the finance team ',
  type: 'assistant',
  provider: ' Microsoft ',
  product: 'Microsoft 365 Copilot',
  ownerName: 'Priya Nair',
  ownerEmail: ' Priya.Nair@Example.org ',
  purpose: 'Drafts replies to routine supplier emails.',
  dataCategories: ['internal', 'financial'],
  risk: 'medium',
  ...over,
});

describe('the use-case form becomes the request the register takes', () => {
  it('sends an idea with only what was filled in', () => {
    const body = createBody(filled());
    expect(body).toEqual({
      card: {
        name: 'Copilot for the finance team',
        type: 'assistant',
        provider: 'Microsoft',
        product: 'Microsoft 365 Copilot',
        businessUnitId: 'finance',
        ownerName: 'Priya Nair',
        ownerEmail: 'priya.nair@example.org',
        risk: 'medium',
        purpose: 'Drafts replies to routine supplier emails.',
        dataCategories: ['internal', 'financial'],
      },
      alreadyInUse: false,
    });
    // Empty boxes are left out, never sent as empty text; the register chooses the reference itself.
    for (const absent of ['id', 'technicalContact', 'usedBy', 'limitations', 'benefitMethod', 'recordUrl', 'tags']) expect(absent in body.card).toBe(false);
    expect('notes' in body).toBe(false);
  });

  it('records “We already use this” as already in use, with its notes', () => {
    const body = createBody(filled({ stage: 'in_use', notes: ' Rolled out in March. ', benefitMethod: 'capacity_released', recordUrl: 'https://intranet.example.org/ai/copilot', limitations: 'Not for payroll.', usedBy: 'Accounts payable', technicalContact: 'IT service desk' }));
    expect(body.alreadyInUse).toBe(true);
    expect(body.notes).toBe('Rolled out in March.');
    expect(body.card).toMatchObject({ benefitMethod: 'capacity_released', recordUrl: 'https://intranet.example.org/ai/copilot', limitations: 'Not for payroll.', usedBy: 'Accounts payable', technicalContact: 'IT service desk' });
  });

  it('keeps the reference, labels and revision when saving changes', () => {
    const existing = { useCaseId: 'copilot-finance', revision: 7, card: { tags: ['pilot'] } } as unknown as UseCaseDetail;
    const body = updateBody(filled({ notes: '' }), existing);
    expect(body.expectedRevision).toBe(7);
    expect(body.card.id).toBe('copilot-finance');
    expect(body.card.tags).toEqual(['pilot']);
    // Clearing the notes clears them: an empty note is sent, not left out.
    expect(body.notes).toBe('');
  });

  it('fills the form from an existing entry and back without changing it', () => {
    const card = { kind: 'UseCaseCard', schemaVersion: 1, id: 'triage', name: 'Triage notes', type: 'embedded_feature', provider: 'Example Provider', businessUnitId: 'depots', risk: 'high', purpose: 'Summarises notes.', dataCategories: ['health', 'personal'], ownerName: 'Sam Lee', ownerEmail: 'sam.lee@example.org' } as UseCaseDetail['card'];
    const form = formFromDetail({ card, notes: 'Checked by a manager.', state: 'live' });
    expect(form.stage).toBe('in_use');
    expect(form.product).toBe('');
    const { kind: _k, schemaVersion: _v, ...input } = card;
    expect(cardFromForm(form, { id: 'triage' })).toEqual(input);
  });
});

describe('checking the form before it is sent', () => {
  it('accepts a form with the essentials', () => {
    expect(checkForm(filled())).toEqual([]);
    expect(checkForm(filled({ ownerName: '', ownerEmail: '' }))).toEqual([]);
  });

  it('says in plain words what is missing, against the right box', () => {
    const problems = checkForm(emptyForm());
    expect(problems.map((p) => p.field)).toEqual(['name', 'provider', 'businessUnitId', 'purpose']);
    for (const p of problems) expect(p.message).toMatch(/^[A-Z].*\.$/);
  });

  it('catches an address that is not an email address and a link that is not https', () => {
    expect(checkForm(filled({ ownerEmail: 'priya at example' })).map((p) => p.field)).toEqual(['ownerEmail']);
    expect(checkForm(filled({ ownerName: '' })).map((p) => p.field)).toEqual(['ownerName']);
    expect(checkForm(filled({ recordUrl: 'http://intranet.example.org' })).map((p) => p.field)).toEqual(['recordUrl']);
    expect(checkForm(filled({ recordUrl: 'https://intranet.example.org/ai' }))).toEqual([]);
  });

  it('puts a problem reported by the server against the box it is about', () => {
    expect(fieldForPath('/ownerEmail')).toBe('ownerEmail');
    expect(fieldForPath('card.recordUrl')).toBe('recordUrl');
    expect(fieldForPath('/card/dataCategories/0')).toBe('dataCategories');
    expect(fieldForPath('/')).toBeUndefined();
    expect(fieldForPath('/somethingElse')).toBeUndefined();
  });
});
