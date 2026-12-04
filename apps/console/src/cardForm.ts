// SPDX-License-Identifier: Apache-2.0
// The use-case form: what a person types, and the request it becomes. Kept apart from the screen so the
// mapping can be tested on its own.
import { EMAIL_REGEX, type BenefitType, type DataCategory, type RiskLevel, type UseCaseCardInput, type UseCaseDetail, type UseCaseType } from '@acp/contracts';

export interface CardForm {
  /** "This is an idea" or "We already use this". Asked only when a use case is first added. */
  stage: 'idea' | 'in_use';
  name: string;
  type: UseCaseType;
  provider: string;
  product: string;
  businessUnitId: string;
  ownerName: string;
  ownerEmail: string;
  technicalContact: string;
  usedBy: string;
  purpose: string;
  dataCategories: DataCategory[];
  risk: RiskLevel;
  limitations: string;
  benefitMethod: BenefitType | '';
  recordUrl: string;
  notes: string;
}

export type CardField = Exclude<keyof CardForm, 'stage'>;

export const FIELD_LABEL: Record<CardField, string> = {
  name: 'Name',
  type: 'What kind of AI is it?',
  provider: 'Who provides it?',
  product: 'Which product?',
  businessUnitId: 'Which part of the organisation uses it?',
  ownerName: 'Who owns it?',
  ownerEmail: 'Owner’s email address',
  technicalContact: 'Who looks after it day to day?',
  usedBy: 'Who uses it?',
  purpose: 'What is it for?',
  dataCategories: 'What kinds of information does it handle?',
  risk: 'How much could go wrong?',
  limitations: 'What should it not be used for?',
  benefitMethod: 'How will you measure the benefit?',
  recordUrl: 'Link to a record kept elsewhere',
  notes: 'Notes',
};

export function emptyForm(defaults: { businessUnitId?: string; ownerName?: string; ownerEmail?: string } = {}): CardForm {
  return {
    stage: 'idea',
    name: '',
    type: 'assistant',
    provider: '',
    product: '',
    businessUnitId: defaults.businessUnitId ?? '',
    ownerName: defaults.ownerName ?? '',
    ownerEmail: defaults.ownerEmail ?? '',
    technicalContact: '',
    usedBy: '',
    purpose: '',
    dataCategories: [],
    risk: 'low',
    limitations: '',
    benefitMethod: '',
    recordUrl: '',
    notes: '',
  };
}

export function formFromDetail(d: Pick<UseCaseDetail, 'card' | 'notes' | 'state'>): CardForm {
  const c = d.card;
  return {
    stage: d.state === 'idea' ? 'idea' : 'in_use',
    name: c.name,
    type: c.type,
    provider: c.provider,
    product: c.product ?? '',
    businessUnitId: c.businessUnitId,
    ownerName: c.ownerName ?? '',
    ownerEmail: c.ownerEmail ?? '',
    technicalContact: c.technicalContact ?? '',
    usedBy: c.usedBy ?? '',
    purpose: c.purpose,
    dataCategories: [...c.dataCategories],
    risk: c.risk,
    limitations: c.limitations ?? '',
    benefitMethod: c.benefitMethod ?? '',
    recordUrl: c.recordUrl ?? '',
    notes: d.notes ?? '',
  };
}

export interface FormProblem {
  field: CardField;
  message: string;
}

/** What has to be put right before the form is sent. The server checks again. */
export function checkForm(f: CardForm): FormProblem[] {
  const problems: FormProblem[] = [];
  const need = (field: CardField, message: string) => problems.push({ field, message });
  if (!f.name.trim()) need('name', 'Give the use case a name.');
  else if (f.name.trim().length > 200) need('name', 'Keep the name to 200 characters.');
  if (!f.provider.trim()) need('provider', 'Say who provides it, for example Microsoft.');
  if (!f.businessUnitId) need('businessUnitId', 'Choose the part of the organisation that uses it.');
  if (!f.purpose.trim()) need('purpose', 'Say in a sentence or two what it is for.');
  if (f.ownerEmail.trim() && !EMAIL_REGEX.test(f.ownerEmail.trim())) need('ownerEmail', 'That does not look like an email address.');
  if (f.ownerEmail.trim() && !f.ownerName.trim()) need('ownerName', 'Add the owner’s name as well as their email address.');
  if (f.recordUrl.trim() && !/^https:\/\/\S+$/.test(f.recordUrl.trim())) need('recordUrl', 'A link starts with https://');
  return problems;
}

const optional = (text: string): string | undefined => (text.trim() ? text.trim() : undefined);

/** The card as the API takes it. Boxes left empty are left out, not sent as empty text. */
export function cardFromForm(f: CardForm, keep: { id?: string; tags?: string[] } = {}): UseCaseCardInput {
  const card: UseCaseCardInput = {
    ...(keep.id ? { id: keep.id } : {}),
    name: f.name.trim(),
    type: f.type,
    provider: f.provider.trim(),
    businessUnitId: f.businessUnitId,
    risk: f.risk,
    purpose: f.purpose.trim(),
    dataCategories: [...f.dataCategories],
  } as UseCaseCardInput;
  const extras: Partial<UseCaseCardInput> = {
    product: optional(f.product),
    ownerName: optional(f.ownerName),
    ownerEmail: optional(f.ownerEmail)?.toLowerCase(),
    technicalContact: optional(f.technicalContact),
    usedBy: optional(f.usedBy),
    limitations: optional(f.limitations),
    benefitMethod: f.benefitMethod || undefined,
    recordUrl: optional(f.recordUrl),
    tags: keep.tags?.length ? keep.tags : undefined,
  };
  for (const [k, v] of Object.entries(extras)) if (v !== undefined) (card as Record<string, unknown>)[k] = v;
  return card;
}

/** Adding a use case. The register chooses its short reference from the name. */
export function createBody(f: CardForm): { card: UseCaseCardInput; notes?: string; alreadyInUse: boolean } {
  return { card: cardFromForm(f), ...(optional(f.notes) ? { notes: f.notes.trim() } : {}), alreadyInUse: f.stage === 'in_use' };
}

/** Saving changes to an existing use case: its reference and labels are kept; the revision guards against two people editing at once. */
export function updateBody(f: CardForm, existing: Pick<UseCaseDetail, 'useCaseId' | 'revision' | 'card'>): { card: UseCaseCardInput; notes: string; expectedRevision: number } {
  return { card: cardFromForm(f, { id: existing.useCaseId, tags: existing.card.tags }), notes: f.notes.trim(), expectedRevision: existing.revision };
}

const PATH_FIELD: Record<string, CardField> = { name: 'name', type: 'type', provider: 'provider', product: 'product', businessUnitId: 'businessUnitId', ownerName: 'ownerName', ownerEmail: 'ownerEmail', technicalContact: 'technicalContact', usedBy: 'usedBy', purpose: 'purpose', dataCategories: 'dataCategories', risk: 'risk', limitations: 'limitations', benefitMethod: 'benefitMethod', recordUrl: 'recordUrl' };
/** Which box a problem reported by the server belongs to ("/ownerEmail", "card.ownerEmail"), if any. */
export function fieldForPath(path: string): CardField | undefined {
  const last = path.split(/[/.]/).filter(Boolean).find((seg) => seg in PATH_FIELD);
  return last ? PATH_FIELD[last] : undefined;
}
