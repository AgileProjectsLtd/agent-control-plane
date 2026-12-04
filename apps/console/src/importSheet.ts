// SPDX-License-Identifier: Apache-2.0
// Reading a list of use cases from a spreadsheet: a CSV file, or rows copied from Excel and pasted. This turns
// the text into the rows the import route takes and says, in plain words, what is wrong with a row. It is kept
// apart from the screen so it can be tested on its own. Nothing here talks to the server.
import {
  BENEFIT_TYPES,
  DATA_CATEGORIES,
  EMAIL_REGEX,
  LIMITS,
  RISK_LEVELS,
  USE_CASE_TYPES,
  USE_CASE_TYPE_LABELS,
  type BenefitType,
  type DataCategory,
  type RiskLevel,
  type UseCaseCardInput,
  type UseCaseImportRow,
  type UseCaseType,
  type ValidationIssue,
} from '@acp/contracts';
import { FIELD_LABEL, fieldForPath } from './cardForm';
import { sentence } from './format';
import { BENEFIT_LABEL, DATA_LABEL, RISK_LABEL } from './words';

export type SheetColumn =
  | 'name'
  | 'type'
  | 'provider'
  | 'product'
  | 'businessUnit'
  | 'ownerName'
  | 'ownerEmail'
  | 'usedBy'
  | 'purpose'
  | 'dataCategories'
  | 'risk'
  | 'inUse'
  | 'limitations'
  | 'notes'
  | 'technicalContact'
  | 'benefitMethod'
  | 'recordUrl';

const or = (words: readonly string[]): string => (words.length <= 1 ? (words[0] ?? '') : `${words.slice(0, -1).join(', ')} or ${words[words.length - 1]}`);
const KIND_WORDS = USE_CASE_TYPES.map((t) => USE_CASE_TYPE_LABELS[t]);
const RISK_WORDS = RISK_LEVELS.map((r) => RISK_LABEL[r]);
const DATA_WORDS = DATA_CATEGORIES.map((c) => DATA_LABEL[c]);

/** The template's columns, in order: the heading and what goes under it. */
export const TEMPLATE_COLUMNS: ReadonlyArray<{ key: SheetColumn; heading: string; accepts: string; required: boolean }> = [
  { key: 'name', heading: 'Name', accepts: 'A short name people will recognise.', required: true },
  { key: 'type', heading: 'Kind of AI', accepts: `One of: ${or(KIND_WORDS)}.`, required: true },
  { key: 'provider', heading: 'Provider', accepts: 'The company or team behind it.', required: true },
  { key: 'product', heading: 'Product', accepts: 'Optional. The product’s name.', required: false },
  { key: 'businessUnit', heading: 'Business unit', accepts: 'The part of the organisation that uses it. Left empty, it goes under “Whole organisation”, or under your only business unit.', required: false },
  { key: 'ownerName', heading: 'Owner', accepts: 'Optional. The person who answers for it.', required: false },
  { key: 'ownerEmail', heading: 'Owner email', accepts: 'Optional. That person’s email address.', required: false },
  { key: 'usedBy', heading: 'Who uses it', accepts: 'Optional. For example: about 40 nurses on the surgical wards.', required: false },
  { key: 'purpose', heading: 'What it is for', accepts: 'One or two sentences.', required: true },
  { key: 'dataCategories', heading: 'Information it handles', accepts: `Optional. Any of: ${DATA_WORDS.join('; ')}. Put a semicolon between them.`, required: false },
  { key: 'risk', heading: 'Risk', accepts: `How much could go wrong: ${or(RISK_WORDS)}.`, required: true },
  { key: 'inUse', heading: 'In use already', accepts: 'Yes if people use it today; No if it is still an idea.', required: true },
  { key: 'limitations', heading: 'What it should not be used for', accepts: 'Optional.', required: false },
  { key: 'notes', heading: 'Notes', accepts: 'Optional. Anything else worth keeping with the entry.', required: false },
];

/** A heading as it is compared: lower case, punctuation and spacing ignored ("Owner’s e-mail?" → "owner s e mail"). */
const plain = (text: string): string => text.toLowerCase().normalize('NFKD').replace(/\p{M}+/gu, '').replace(/[^a-z0-9]+/g, ' ').trim();

const HEADINGS: Record<SheetColumn, readonly string[]> = {
  name: ['name', 'use case', 'use case name', 'title', 'tool', 'tool name'],
  type: ['kind of ai', 'kind', 'type', 'type of ai', 'what kind of ai is it'],
  provider: ['provider', 'who provides it', 'vendor', 'supplier', 'company'],
  product: ['product', 'which product', 'product name'],
  businessUnit: ['business unit', 'which part of the organisation uses it', 'department', 'unit', 'team', 'site', 'division'],
  ownerName: ['owner', 'owner name', 'owner s name', 'who owns it'],
  ownerEmail: ['owner email', 'owner s email', 'owner email address', 'owner s email address', 'owner e mail', 'owner s e mail', 'email', 'e mail', 'email address'],
  usedBy: ['who uses it', 'used by', 'users'],
  purpose: ['what it is for', 'what is it for', 'purpose', 'description', 'what it does'],
  dataCategories: ['information it handles', 'information handled', 'information', 'what kinds of information does it handle', 'kinds of information', 'data', 'data categories'],
  risk: ['risk', 'risk level', 'how much could go wrong'],
  inUse: ['in use already', 'in use', 'already in use', 'is it in use yet', 'in use yet', 'live'],
  limitations: ['what it should not be used for', 'what should it not be used for', 'not to be used for', 'limitations', 'limits'],
  notes: ['notes', 'note', 'comments'],
  technicalContact: ['who looks after it day to day', 'looked after by', 'technical contact', 'it contact'],
  benefitMethod: ['how will you measure the benefit', 'benefit', 'benefit measure', 'how the benefit is measured'],
  recordUrl: ['link to a record kept elsewhere', 'link', 'record link', 'record', 'url'],
};
const COLUMN_FOR = new Map<string, SheetColumn>(Object.entries(HEADINGS).flatMap(([key, words]) => words.map((w) => [w, key as SheetColumn] as const)));

// ---- reading the text ----

/**
 * The text of a file as saved by a spreadsheet. Excel's plain "CSV" is written in the Windows character set and its
 * "Unicode Text" in UTF-16; "CSV UTF-8" is what it says. Bytes that are not valid UTF-8 are read the Windows way,
 * so names with accents survive whichever was chosen.
 */
export function decodeSheet(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

/** Why a chosen file cannot be read as a list, or nothing when it can be tried. */
export function fileProblem(file: { name: string; size: number }): string | undefined {
  if (/\.(xlsx|xlsm|xls|numbers|ods)$/i.test(file.name)) return 'That is a spreadsheet workbook, which cannot be read here. In your spreadsheet choose Save As and pick CSV, or select the rows with their headings, copy them and paste them below.';
  if (file.size > 2 * 1024 * 1024) return 'That file is too large to be a list of 200 use cases. Check it is the right file.';
  return undefined;
}

/** A row of cells and its number in the spreadsheet, counting the first row as 1 and counting empty rows too. */
interface NumberedRow {
  line: number;
  cells: string[];
}

/**
 * Splits spreadsheet text into rows of cells. Takes commas, semicolons (what Excel writes in much of Europe) or
 * tabs (what copying from Excel gives), whichever the first row uses; cells in double quotes may hold the
 * separator, line breaks and doubled quotes. Rows with nothing in them are dropped, and the rows that are kept
 * keep the number they have in the spreadsheet.
 */
function numberedRows(text: string): NumberedRow[] {
  const source = text.replace(/^\uFEFF/, '');
  const separator = separatorOf(source);
  const rows: NumberedRow[] = [];
  let cells: string[] = [];
  let cell = '';
  let quoted = false;
  let line = 1;
  const endCell = () => {
    cells.push(cell.trim());
    cell = '';
  };
  const endRow = () => {
    endCell();
    if (cells.some((c) => c !== '')) rows.push({ line, cells });
    cells = [];
    line++;
  };
  for (let i = 0; i < source.length; i++) {
    const ch = source[i]!;
    if (quoted) {
      if (ch !== '"') cell += ch;
      else if (source[i + 1] === '"') {
        cell += '"';
        i++;
      } else quoted = false;
    } else if (ch === '"' && cell.trim() === '') {
      quoted = true;
      cell = '';
    } else if (ch === separator) endCell();
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && source[i + 1] === '\n') i++;
      endRow();
    } else cell += ch;
  }
  endRow();
  return rows;
}

/** The rows of cells in spreadsheet text, without the empty rows. */
export const parseSheet = (text: string): string[][] => numberedRows(text).map((r) => r.cells);

/** The separator the first row uses: a tab if it has one, otherwise whichever of semicolon and comma it has more of. */
function separatorOf(source: string): string {
  const counts: Record<string, number> = { '\t': 0, ';': 0, ',': 0 };
  let quoted = false;
  for (const ch of source) {
    if (ch === '"') quoted = !quoted;
    else if (!quoted && (ch === '\n' || ch === '\r')) break;
    else if (!quoted && ch in counts) counts[ch]!++;
  }
  if (counts['\t']! > 0) return '\t';
  return counts[';']! > counts[',']! ? ';' : ',';
}

// ---- what a cell means ----

function lookup<T extends string>(entries: ReadonlyArray<readonly [string, T]>): (text: string) => T | undefined {
  const map = new Map(entries.map(([k, v]) => [plain(k), v] as const));
  return (text) => map.get(plain(text));
}

const kindOf = lookup<UseCaseType>([
  ...USE_CASE_TYPES.flatMap((t) => [[t, t] as const, [USE_CASE_TYPE_LABELS[t], t] as const]),
  ['assistant', 'assistant'],
  ['AI assistant', 'assistant'],
  ['embedded feature', 'embedded_feature'],
  ['AI feature', 'embedded_feature'],
  ['feature', 'embedded_feature'],
  ['feature inside an application', 'embedded_feature'],
  ['agent', 'agent'],
  ['AI agent', 'agent'],
  ['custom solution', 'custom_solution'],
  ['custom', 'custom_solution'],
  ['built in house', 'custom_solution'],
  ['public tool', 'public_tool'],
  ['public', 'public_tool'],
]);
const riskOf = lookup<RiskLevel>(RISK_LEVELS.flatMap((r) => [[r, r] as const, [RISK_LABEL[r], r] as const]));
const dataOf = lookup<DataCategory>([
  ...DATA_CATEGORIES.flatMap((c) => [[c, c] as const, [DATA_LABEL[c], c] as const]),
  ['confidential information', 'confidential'],
  ['confidential business', 'confidential'],
  ['finance', 'financial'],
  ['personal data', 'personal'],
  ['health data', 'health'],
  ['medical', 'health'],
  ['child', 'children'],
  ['children s information', 'children'],
]);
const benefitOf = lookup<BenefitType>(BENEFIT_TYPES.flatMap((b) => [[b, b] as const, [BENEFIT_LABEL[b], b] as const]));
const yesNoOf = lookup<'yes' | 'no'>([
  ...['yes', 'y', 'true', '1', 'in use', 'live', 'already in use'].map((w) => [w, 'yes'] as const),
  ...['no', 'n', 'false', '0', 'idea', 'not yet', 'planned'].map((w) => [w, 'no'] as const),
]);
const NOTHING = new Set(['', 'none', 'n a', 'na', 'nil']);

export interface BusinessUnit {
  id: string;
  name: string;
}

/** One row of the sheet as the preview shows it. `request` is set when the row can be sent to the server. */
export interface SheetRow {
  /** The row's number in the spreadsheet, where the headings are row 1. */
  line: number;
  name: string;
  kind?: UseCaseType;
  /** The business unit as written in the sheet. */
  unitName: string;
  ownerName: string;
  risk?: RiskLevel;
  inUse?: boolean;
  problems: string[];
  /** A business unit named in the row that the organisation does not have yet. */
  missingUnit?: string;
  request?: UseCaseImportRow;
}

export interface Sheet {
  /** What stops the whole file from being read, in plain words. Empty when the rows could be read. */
  problems: string[];
  rows: SheetRow[];
  /** Headings in the file that are not recognised; their columns are left out. */
  ignoredHeadings: string[];
  /** The template's example rows, left out. */
  examplesSkipped: number;
  /** Business units named in the file that are not set up, as first written. */
  missingUnits: string[];
}

/** The business unit a new workspace starts with ("Whole organisation"). */
const WHOLE_ORGANISATION = 'whole-organisation';
const EXAMPLE_ROW = /^example\s*[:\-–—]/i;
const quote = (text: string): string => `“${text.length > 60 ? `${text.slice(0, 60)}…` : text}”`;

/**
 * Reads spreadsheet text against the organisation's business units. The first row holds the headings, in any
 * order and in the template's words or close to them.
 */
export function readSheet(text: string, units: readonly BusinessUnit[]): Sheet {
  const empty: Sheet = { problems: [], rows: [], ignoredHeadings: [], examplesSkipped: 0, missingUnits: [] };
  const table = numberedRows(text);
  if (table.length === 0) return { ...empty, problems: ['There is nothing to read yet. Choose a file, or paste the rows including the row of headings.'] };
  const headings = table[0]!.cells;
  const columns = new Map<SheetColumn, number>();
  const ignoredHeadings: string[] = [];
  headings.forEach((heading, index) => {
    const key = COLUMN_FOR.get(plain(heading));
    if (key && !columns.has(key)) columns.set(key, index);
    else if (heading.trim()) ignoredHeadings.push(heading.trim());
  });
  if (!columns.has('name')) {
    return { ...empty, ignoredHeadings: [], problems: ['The first row has to hold the headings, and one of them has to be “Name”. Download the template to see the headings, or copy them from it.'] };
  }
  const missing = TEMPLATE_COLUMNS.filter((c) => c.required && !columns.has(c.key)).map((c) => `“${c.heading}”`);
  if (missing.length) {
    return { ...empty, ignoredHeadings, problems: [`${missing.length === 1 ? 'A column is' : 'Some columns are'} missing: ${missing.join(', ')}. Add ${missing.length === 1 ? 'it' : 'them'} to the file, using the headings from the template.`] };
  }
  const body = table.slice(1);
  const cellOf = (cells: string[], key: SheetColumn): string => {
    const index = columns.get(key);
    return index === undefined ? '' : (cells[index] ?? '').trim();
  };
  const kept = body.filter((r) => !EXAMPLE_ROW.test(cellOf(r.cells, 'name')));
  const examplesSkipped = body.length - kept.length;
  if (kept.length === 0) return { ...empty, ignoredHeadings, examplesSkipped, problems: [examplesSkipped ? 'Only the template’s example rows were found. Add your own rows under the headings.' : 'Only the headings were found. Add a row for each use case.'] };
  if (kept.length > LIMITS.importRows) {
    return { ...empty, ignoredHeadings, examplesSkipped, problems: [`That is ${kept.length} rows. One import takes up to ${LIMITS.importRows}: split the list and import it in parts.`] };
  }

  const unitByName = new Map<string, BusinessUnit>();
  for (const u of units) {
    unitByName.set(plain(u.name), u);
    if (!unitByName.has(plain(u.id))) unitByName.set(plain(u.id), u);
  }
  const missingUnits = new Map<string, string>();
  const rows = kept.map(({ cells, line }): SheetRow => {
    const get = (key: SheetColumn) => cellOf(cells, key);
    const problems: string[] = [];
    const name = get('name');
    if (!name) problems.push('Give it a name.');
    else if (name.length > 200) problems.push('Keep the name to 200 characters.');

    const kindText = get('type');
    const kind = kindOf(kindText);
    if (!kindText) problems.push(`Say what kind of AI it is: ${or(KIND_WORDS)}.`);
    else if (!kind) problems.push(`${quote(kindText)} is not a kind of AI. Use one of: ${or(KIND_WORDS)}.`);

    const provider = get('provider');
    if (!provider) problems.push('Say who provides it, for example the company that makes it.');
    const purpose = get('purpose');
    if (!purpose) problems.push('Say in a sentence or two what it is for.');

    const riskText = get('risk');
    const risk = riskOf(riskText);
    if (!riskText) problems.push(`Say how much could go wrong: ${or(RISK_WORDS)}.`);
    else if (!risk) problems.push(`${quote(riskText)} is not a risk level. Use ${or(RISK_WORDS)}.`);

    const inUseText = get('inUse');
    const inUseWord = yesNoOf(inUseText);
    if (!inUseText) problems.push('Say whether it is in use already: Yes or No.');
    else if (!inUseWord) problems.push(`Under “In use already”, write Yes or No, not ${quote(inUseText)}.`);

    const dataCategories: DataCategory[] = [];
    const dataText = get('dataCategories');
    if (!NOTHING.has(plain(dataText))) {
      for (const part of dataText.split(/[;,/|\n]+/).map((p) => p.trim()).filter(Boolean)) {
        const category = dataOf(part);
        if (!category) problems.push(`${quote(part)} is not one of the kinds of information. Use any of: ${DATA_WORDS.join('; ')}.`);
        else if (!dataCategories.includes(category)) dataCategories.push(category);
      }
    }

    const unitText = get('businessUnit');
    let unit: BusinessUnit | undefined;
    let missingUnit: string | undefined;
    if (unitText) {
      unit = unitByName.get(plain(unitText));
      if (!unit) {
        missingUnit = missingUnits.get(plain(unitText)) ?? unitText;
        missingUnits.set(plain(unitText), missingUnit);
        problems.push(`The business unit ${quote(unitText)} is not set up yet.`);
      }
    } else {
      // Left empty, a use case belongs to the only business unit, or to the one every workspace starts with.
      unit = units.length === 1 ? units[0] : units.find((u) => u.id === WHOLE_ORGANISATION);
      if (!unit) problems.push('Say which business unit uses it.');
    }

    const ownerName = get('ownerName');
    const ownerEmail = get('ownerEmail');
    if (ownerEmail && !EMAIL_REGEX.test(ownerEmail)) problems.push(`${quote(ownerEmail)} does not look like an email address.`);
    if (ownerEmail && !ownerName) problems.push('Add the owner’s name as well as their email address.');
    const recordUrl = get('recordUrl');
    if (recordUrl && !/^https:\/\/\S+$/.test(recordUrl)) problems.push('A link starts with https://');
    const benefitText = get('benefitMethod');
    const benefit = benefitOf(benefitText);
    if (benefitText && !NOTHING.has(plain(benefitText)) && !benefit) problems.push(`${quote(benefitText)} is not one of the ways to measure a benefit. Use one of: ${or(BENEFIT_TYPES.map((b) => BENEFIT_LABEL[b]))}.`);

    const row: SheetRow = { line, name, kind, unitName: unit?.name ?? unitText, ownerName, risk, inUse: inUseWord ? inUseWord === 'yes' : undefined, problems, missingUnit };
    if (problems.length === 0 && kind && risk && unit && inUseWord) {
      const card = { name, type: kind, provider, businessUnitId: unit.id, risk, purpose, dataCategories } as UseCaseCardInput;
      const extras: Partial<UseCaseCardInput> = {
        product: get('product') || undefined,
        ownerName: ownerName || undefined,
        ownerEmail: ownerEmail ? ownerEmail.toLowerCase() : undefined,
        technicalContact: get('technicalContact') || undefined,
        usedBy: get('usedBy') || undefined,
        limitations: get('limitations') || undefined,
        benefitMethod: benefit,
        recordUrl: recordUrl || undefined,
      };
      for (const [k, v] of Object.entries(extras)) if (v !== undefined) (card as Record<string, unknown>)[k] = v;
      const notes = get('notes');
      row.request = { card, ...(notes ? { notes } : {}), alreadyInUse: inUseWord === 'yes' };
    }
    return row;
  });
  return { problems: [], rows, ignoredHeadings, examplesSkipped, missingUnits: [...missingUnits.values()] };
}

// ---- what the server says about a row ----

/**
 * A problem the server found with a row, in the console's words. The server counts rows by their place in the
 * request; `lineOf` turns that into the row's number in the spreadsheet.
 */
export function plainIssue(issue: Pick<ValidationIssue, 'path' | 'message'>, lineOf: (requestRow: number) => number | undefined): string {
  const clash = /^row (\d+) has the same (name|id)$/.exec(issue.message);
  if (clash) return `Row ${lineOf(Number(clash[1])) ?? clash[1]} has the same ${clash[2] === 'id' ? 'reference' : 'name'}.`;
  if (issue.message === 'a use case with this name is already in the register') return 'A use case with this name is already in the register.';
  const field = fieldForPath(issue.path);
  return field ? `${FIELD_LABEL[field].replace(/\?$/, '')}: ${sentence(issue.message).replace(/^./, (c) => c.toLowerCase())}` : sentence(issue.message);
}

// ---- the template ----

const csvCell = (text: string): string => (/[",\n\r;]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text);

const EXAMPLES: Array<Partial<Record<SheetColumn, string>>> = [
  {
    name: 'Example: Meeting notes assistant',
    type: USE_CASE_TYPE_LABELS.assistant,
    provider: 'Example Software Company',
    product: 'Example Assistant',
    businessUnit: '',
    ownerName: 'Alex Example',
    ownerEmail: 'alex@example.org',
    usedBy: 'About 30 office staff',
    purpose: 'Writes up notes and actions from meetings for the organiser to check and send.',
    dataCategories: `${DATA_LABEL.internal}; ${DATA_LABEL.personal}`,
    risk: RISK_LABEL.low,
    inUse: 'Yes',
    limitations: 'Not for meetings about a named patient, resident or student.',
    notes: 'Delete the two example rows, or leave them: rows whose name starts with “Example:” are not imported.',
  },
  {
    name: 'Example: Enquiry chatbot on the website',
    type: USE_CASE_TYPE_LABELS.custom_solution,
    provider: 'Example Web Agency',
    product: '',
    businessUnit: '',
    ownerName: '',
    ownerEmail: '',
    usedBy: 'Members of the public',
    purpose: 'Answers common questions about opening hours and how to book.',
    dataCategories: DATA_LABEL.public,
    risk: RISK_LABEL.medium,
    inUse: 'No',
    limitations: 'Not for advice about care or treatment.',
    notes: '',
  },
];

/**
 * The template as a CSV file: the headings and two example rows from a made-up organisation. It starts with a
 * byte-order mark and uses Windows line endings so that Excel opens it with accents and quotes intact.
 */
export function templateCsv(): string {
  const lines = [TEMPLATE_COLUMNS.map((c) => csvCell(c.heading)).join(','), ...EXAMPLES.map((row) => TEMPLATE_COLUMNS.map((c) => csvCell(row[c.key] ?? '')).join(','))];
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}
