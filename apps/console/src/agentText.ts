// SPDX-License-Identifier: Apache-2.0
// Register entries in plain words: what the coverage label means, and the Agent Card as a document.
// Pure functions shared by the forms, the Agent Card and the agent page.
import { ID_PATTERN, type AgentCardDocument, type CoverageLevel } from '@acp/contracts';

// ---------------------------------------------------------------- what the register knows about an entry

export interface CoverageText {
  /** The value shown on a card or in a table. */
  label: string;
  /** What the label means, in a sentence someone outside IT can act on. Empty when there is nothing true to say yet. */
  explanation: string;
}

export const DECLARED_EXPLANATION =
  'These details are as entered by the owner. Agent Control Plane is not connected to this tool: it does not see what the tool does and cannot switch it on or off.';

/**
 * Every entry is `declared` today: the register holds what its owner entered and nothing else. The other
 * levels are in the vocabulary for provider connections that do not exist yet, so they get a label and no
 * claim about what they would do.
 */
export function coverageText(level: CoverageLevel): CoverageText {
  if (level === 'declared') return { label: 'Declared', explanation: DECLARED_EXPLANATION };
  return { label: level === 'connected' ? 'Connected' : 'Enforced', explanation: '' };
}

// ---------------------------------------------------------------- the Agent Card as a document

export type AgentCardData = AgentCardDocument;

export const BENEFIT_TEXT: Record<NonNullable<AgentCardData['benefitMethod']>, string> = {
  realised_cost_saving: 'Realised cost saving',
  capacity_released: 'Capacity released',
  revenue_uplift: 'Revenue uplift',
  avoided_cost: 'Avoided cost',
  working_capital: 'Working capital',
  quality: 'Quality',
  risk: 'Risk reduction',
};

/** A card with nothing decided yet. */
export const blankCard = (): AgentCardData => ({
  kind: 'AgentCard',
  schemaVersion: 1,
  id: '',
  name: '',
  businessUnitId: '',
  risk: 'low',
  purpose: '',
  modelRefs: [],
});

const ID_REGEX = new RegExp(ID_PATTERN);
const OWNER_REGEX = /^[A-Za-z0-9@._+-]{1,128}$/;
const METRIC_REGEX = /^[a-z][a-z0-9_]{0,62}$/;
const TAG_REGEX = /^[a-z0-9][a-z0-9:_-]{0,62}$/;

/** An id made from a name: "Invoice Review (EU)" becomes "invoice-review-eu"; numbered if already taken. */
export function suggestAgentId(name: string, taken: Iterable<string> = []): string {
  const base =
    name
      .normalize('NFKD')
      .replace(/\p{M}+/gu, '') // "é" is "e" plus an accent: drop the accent, keep the letter
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^[^a-z]+/, '')
      .replace(/-+$/, '')
      .slice(0, 56)
      .replace(/-+$/, '') || '';
  if (!base) return '';
  const used = new Set(taken);
  if (!used.has(base)) return base;
  for (let n = 2; ; n++) if (!used.has(`${base}-${n}`)) return `${base}-${n}`;
}

/** What the server would refuse, in the form's own words. `takenIds` only matters for a new agent. */
export function cardProblems(card: AgentCardData, takenIds: Iterable<string> = []): string[] {
  const out: string[] = [];
  if (!card.name.trim()) out.push('Give the agent a name.');
  else if (card.name.length > 200) out.push('The name is longer than 200 characters.');
  if (!card.id) out.push('Give the agent an ID.');
  else if (!ID_REGEX.test(card.id)) out.push('The ID must start with a letter and use only lower-case letters, digits and hyphens (up to 63 characters).');
  else if (new Set(takenIds).has(card.id)) out.push(`Another agent already has the ID “${card.id}”.`);
  if (!card.businessUnitId) out.push('Choose the business unit that owns it.');
  else if (!ID_REGEX.test(card.businessUnitId)) out.push('The business unit must be one of your organisation’s unit IDs (lower-case letters, digits and hyphens).');
  if (!card.purpose.trim()) out.push('Say what the agent is for.');
  else if (card.purpose.length > 2000) out.push('The purpose is longer than 2,000 characters.');
  for (const [label, v] of [['business owner', card.businessOwnerUserId], ['technical owner', card.technicalOwnerUserId]] as const) {
    if (v !== undefined && !OWNER_REGEX.test(v)) out.push(`The ${label} must be a user ID from your directory (letters, digits and @ . _ + -).`);
  }
  if (card.modelRefs.length > 20) out.push('An agent can list at most 20 models.');
  const badModels = card.modelRefs.filter((r) => !ID_REGEX.test(r));
  if (badModels.length) out.push(`Model IDs use lower-case letters, digits and hyphens: ${badModels.join(', ')}.`);
  if (card.budgetRef !== undefined && !ID_REGEX.test(card.budgetRef)) out.push('The budget must be an ID (lower-case letters, digits and hyphens).');
  if (card.successMetric !== undefined && !METRIC_REGEX.test(card.successMetric)) out.push('The success metric is a short name in lower case with underscores, such as invoices_matched.');
  const badTags = (card.tags ?? []).filter((t) => !TAG_REGEX.test(t));
  if (badTags.length) out.push(`Tags use lower-case letters, digits, hyphens, underscores and colons: ${badTags.join(', ')}.`);
  if ((card.tags ?? []).length > 20) out.push('An agent can have at most 20 tags.');
  return out;
}

/** Empty optional values are left out of the document instead of being written as blanks. */
export function tidyCard(card: AgentCardData): AgentCardData {
  const out = { ...card, name: card.name.trim(), purpose: card.purpose.trim() } as AgentCardData & Record<string, unknown>;
  for (const k of ['businessOwnerUserId', 'technicalOwnerUserId', 'budgetRef', 'successMetric', 'benefitMethod'] as const) {
    const v = out[k];
    if (v === undefined || (typeof v === 'string' && v.trim() === '')) delete out[k];
    else if (typeof v === 'string') out[k] = v.trim() as never;
  }
  if (!out.tags?.length) delete out.tags;
  return out;
}

const PLAIN = /^[A-Za-z][A-Za-z0-9_.-]*$/;
const RESERVED = /^(true|false|null|yes|no|on|off|y|n)$/i;

/** A YAML scalar: written bare when it is unambiguous, quoted otherwise. */
export function scalar(v: unknown): string {
  if (typeof v === 'boolean' || typeof v === 'number') return String(v);
  const s = String(v);
  return PLAIN.test(s) && !RESERVED.test(s) ? s : JSON.stringify(s);
}

/** A value on one line (YAML flow style): `[finance, month-end]`. */
export function flow(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(flow).join(', ')}]`;
  if (v && typeof v === 'object')
    return `{${Object.entries(v as Record<string, unknown>)
      .filter(([, x]) => x !== undefined)
      .map(([k, x]) => `${scalar(k)}: ${flow(x)}`)
      .join(', ')}}`;
  return scalar(v);
}

const CARD_KEYS = ['kind', 'schemaVersion', 'id', 'name', 'businessUnitId', 'businessOwnerUserId', 'technicalOwnerUserId', 'risk', 'purpose', 'modelRefs', 'budgetRef', 'successMetric', 'benefitMethod', 'tags'] as const;
const QUOTED: ReadonlySet<string> = new Set(['name', 'purpose']);

/**
 * The Markdown document for an Agent Card: YAML front matter in the layout the shipped cards use, followed
 * by the body unchanged. The server parses and validates it; this only writes it.
 */
export function cardMarkdown(card: AgentCardData, body: string): string {
  const c = tidyCard(card) as unknown as Record<string, unknown>;
  const lines: string[] = ['---'];
  for (const k of CARD_KEYS) {
    const v = c[k];
    if (v === undefined) continue;
    lines.push(`${k}: ${QUOTED.has(k) ? JSON.stringify(v) : flow(v)}`);
  }
  for (const [k, v] of Object.entries(c)) if (!(CARD_KEYS as readonly string[]).includes(k) && v !== undefined) lines.push(`${scalar(k)}: ${flow(v)}`);
  lines.push('---');
  const text = body.replace(/\r\n/g, '\n').replace(/\s+$/u, '');
  return `${lines.join('\n')}\n${text ? `${text}\n` : ''}`;
}

/** The documentation part of a stored Markdown document: everything after the front matter. */
export function markdownBody(markdown: string): string {
  const text = markdown.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  if (!text.startsWith('---\n')) return text;
  const end = text.indexOf('\n---', 4);
  return end < 0 ? '' : text.slice(end + 4).replace(/^\n/, '');
}

/** The free text of a card body: everything except its title line and its Purpose section, which the form owns. */
export function cardNotes(body: string): string {
  const parts = body.replace(/\r\n/g, '\n').split(/^(?=## )/m);
  const head = (parts.shift() ?? '').replace(/^\s*# [^\n]*\n?/, '');
  const rest = parts.filter((section) => !/^## +purpose\s*$/i.test(section.split('\n')[0] ?? ''));
  return [head, ...rest].map((s) => s.trim()).filter(Boolean).join('\n\n');
}

/**
 * A card body: the title and purpose from the form around the free text. Text before the first section stays
 * above the Purpose section and the sections follow it, so `cardNotes` of the result gives the same text back.
 */
export function cardBody(card: Pick<AgentCardData, 'name' | 'purpose'>, notes: string): string {
  const text = notes.replace(/\r\n/g, '\n').trim();
  const firstSection = text.search(/^## /m);
  const intro = (firstSection < 0 ? text : text.slice(0, firstSection)).trim();
  const sections = firstSection < 0 ? '' : text.slice(firstSection).trim();
  return `# ${card.name.trim()}\n\n${intro ? `${intro}\n\n` : ''}## Purpose\n${card.purpose.trim()}\n${sections ? `\n${sections}\n` : ''}`;
}
