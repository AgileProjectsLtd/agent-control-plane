// SPDX-License-Identifier: Apache-2.0
// Reading a spreadsheet of use cases: the text as rows, the headings people write, what each cell means, and
// the problems a row is given in plain words.
import { describe, expect, it } from 'vitest';
import type { UseCaseImportResult } from '@acp/contracts';
import { TEMPLATE_COLUMNS, decodeSheet, fileProblem, parseSheet, plainIssue, readSheet, templateCsv, type SheetRow } from '../src/importSheet';
import { outcomeText, problemsByLine } from '../src/pages/UseCaseImport';

const UNITS = [
  { id: 'depots', name: 'Depots' },
  { id: 'finance', name: 'Finance and Payroll' },
];
const ONE = [{ id: 'whole-organisation', name: 'Whole organisation' }];
const HEAD = 'Name,Kind of AI,Provider,Business unit,What it is for,Risk,In use already';
const sheet = (lines: string[], units = UNITS, head = HEAD) => readSheet([head, ...lines].join('\n'), units);

describe('the text of a spreadsheet as rows', () => {
  it('reads commas, quoted cells, doubled quotes and line breaks inside a cell', () => {
    expect(parseSheet('a,b,c\r\n"one, two","say ""hi""","line 1\nline 2"\r\n')).toEqual([
      ['a', 'b', 'c'],
      ['one, two', 'say "hi"', 'line 1\nline 2'],
    ]);
  });

  it('reads semicolons, which Excel writes where a comma is the decimal mark', () => {
    expect(parseSheet('Name;Risk;Notes\nRoster helper;Low;"costs 1,50 a day; cheap"')).toEqual([
      ['Name', 'Risk', 'Notes'],
      ['Roster helper', 'Low', 'costs 1,50 a day; cheap'],
    ]);
  });

  it('reads tabs, which is what copying rows from Excel gives', () => {
    expect(parseSheet('Name\tRisk\tNotes\nRoster helper\tLow\tUsed at two sites, nights only\n')).toEqual([
      ['Name', 'Risk', 'Notes'],
      ['Roster helper', 'Low', 'Used at two sites, nights only'],
    ]);
  });

  it('drops the byte-order mark, surrounding spaces and empty rows, and keeps a quote inside a word', () => {
    expect(parseSheet('\uFEFFName, Risk \n\n , \n  5" screens  ,Low\r\r')).toEqual([
      ['Name', 'Risk'],
      ['5" screens', 'Low'],
    ]);
    expect(parseSheet('')).toEqual([]);
    expect(parseSheet('\n \n')).toEqual([]);
  });

  it('reads a file whichever way the spreadsheet saved it', () => {
    const utf8 = new TextEncoder().encode('Name\nRésumé screening');
    expect(decodeSheet(utf8)).toBe('Name\nRésumé screening');
    // Excel's plain "CSV": the Windows character set, where é is one byte.
    expect(decodeSheet(new Uint8Array([0x52, 0xe9, 0x73, 0x75, 0x6d, 0xe9]))).toBe('Résumé');
    // Excel's "Unicode Text": UTF-16 with a byte-order mark.
    expect(decodeSheet(new Uint8Array([0xff, 0xfe, 0x52, 0x00, 0xe9, 0x00]))).toBe('Ré');
  });

  it('says why a workbook or an enormous file cannot be read', () => {
    expect(fileProblem({ name: 'AI list.xlsx', size: 9000 })).toMatch(/Save As and pick CSV/);
    expect(fileProblem({ name: 'list.csv', size: 3 * 1024 * 1024 })).toMatch(/too large/);
    expect(fileProblem({ name: 'list.csv', size: 9000 })).toBeUndefined();
    expect(fileProblem({ name: 'list.txt', size: 10 })).toBeUndefined();
  });
});

describe('the rows as use cases', () => {
  it('turns a full row into the request the register takes', () => {
    const head = TEMPLATE_COLUMNS.map((c) => c.heading).join(',');
    const s = sheet(['Copilot for visit notes,Licensed assistant,Example Provider,Example Assistant,Depots,Olive Owner,Olive.Owner@Example.org,About 40 people,"Drafts notes, for a person to check.",Health information; Personal information,High,Yes,Not for prescribing.,Reviewed in May.'], UNITS, head);
    expect(s.problems).toEqual([]);
    expect(s.rows).toHaveLength(1);
    expect(s.rows[0]).toMatchObject({ line: 2, name: 'Copilot for visit notes', kind: 'assistant', unitName: 'Depots', ownerName: 'Olive Owner', risk: 'high', inUse: true, problems: [] });
    expect(s.rows[0]!.request).toEqual({
      card: {
        name: 'Copilot for visit notes',
        type: 'assistant',
        provider: 'Example Provider',
        product: 'Example Assistant',
        businessUnitId: 'depots',
        ownerName: 'Olive Owner',
        ownerEmail: 'olive.owner@example.org',
        usedBy: 'About 40 people',
        risk: 'high',
        purpose: 'Drafts notes, for a person to check.',
        dataCategories: ['health', 'personal'],
        limitations: 'Not for prescribing.',
      },
      notes: 'Reviewed in May.',
      alreadyInUse: true,
    });
  });

  it('leaves empty cells out of the request, not in it as blanks', () => {
    const s = sheet(['Roster helper,Agent,Example Provider,finance,Drafts rosters.,low,no']);
    expect(s.rows[0]!.request).toEqual({ card: { name: 'Roster helper', type: 'agent', provider: 'Example Provider', businessUnitId: 'finance', risk: 'low', purpose: 'Drafts rosters.', dataCategories: [] }, alreadyInUse: false });
  });

  it('finds the headings in any order, however they are capitalised, and by the words people use', () => {
    const s = readSheet(['RISK LEVEL\tdepartment\tUse case\tVendor\tType\tDescription\tLive?\tOwner’s e-mail\tOwner name\tData\tColour', 'Medium\tDepots\tRoster helper\tExample Provider\tPublic AI tool\tDrafts rosters.\tY\towner@example.org\tOlive Owner\thealth, children\tBlue'].join('\n'), UNITS);
    expect(s.problems).toEqual([]);
    expect(s.ignoredHeadings).toEqual(['Colour']);
    expect(s.rows[0]!.request).toEqual({
      card: { name: 'Roster helper', type: 'public_tool', provider: 'Example Provider', businessUnitId: 'depots', risk: 'medium', purpose: 'Drafts rosters.', dataCategories: ['health', 'children'], ownerName: 'Olive Owner', ownerEmail: 'owner@example.org' },
      alreadyInUse: true,
    });
  });

  it('takes the kinds, risk levels, kinds of information and yes or no the way the console words them', () => {
    const kinds = ['Licensed assistant', 'AI feature inside an application', 'Agent that acts on its own', 'Built for us', 'Public AI tool', 'embedded_feature', ' assistant '];
    const s = sheet(kinds.map((k, i) => `Use case ${i},${k},Example Provider,Depots,Does things.,${['Low', 'MEDIUM', 'high', 'Critical'][i % 4]},${['Yes', 'no', 'TRUE', 'false', 'In use', 'Idea', 'n'][i]}`));
    expect(s.rows.map((r) => r.problems)).toEqual(kinds.map(() => []));
    expect(s.rows.map((r) => r.kind)).toEqual(['assistant', 'embedded_feature', 'agent', 'custom_solution', 'public_tool', 'embedded_feature', 'assistant']);
    expect(s.rows.map((r) => r.risk)).toEqual(['low', 'medium', 'high', 'critical', 'low', 'medium', 'high']);
    expect(s.rows.map((r) => r.inUse)).toEqual([true, false, true, false, true, false, false]);
    const data = readSheet(`${HEAD},Information it handles\nA,Agent,P,Depots,Does things.,Low,No,"Public information; Internal information; Confidential business information; Financial information; Personal information; Health information; Information about children"\nB,Agent,P,Depots,Does things.,Low,No,None\nC,Agent,P,Depots,Does things.,Low,No,personal / Personal information`, UNITS);
    expect(data.rows.map((r) => r.request?.card.dataCategories)).toEqual([['public', 'internal', 'confidential', 'financial', 'personal', 'health', 'children'], [], ['personal']]);
  });

  it('says in plain words what is wrong with a row, and does not offer it for import', () => {
    const s = readSheet(
      [
        `${HEAD},Owner,Owner email,Information it handles,Link`,
        ',,,,,,,,,,',
        'Chatbot,Robot,Example Provider,Depots,Answers questions.,Extreme,Maybe,,not-an-address,Secrets,http://example.org/x',
        '   ,   ,   ',
        `${'x'.repeat(201)},Agent,Example Provider,,Does things.,Low,Yes,,owner@example.org,,`,
      ].join('\n'),
      UNITS,
    );
    // The row of nothing but commas and the blank row are not rows at all.
    expect(s.rows.map((r) => r.line)).toEqual([3, 5]);
    expect(s.rows[0]!.request).toBeUndefined();
    expect(s.rows[0]!.problems).toEqual([
      '“Robot” is not a kind of AI. Use one of: Licensed assistant, AI feature inside an application, Agent that acts on its own, Built for us or Public AI tool.',
      '“Extreme” is not a risk level. Use Low, Medium, High or Critical.',
      'Under “In use already”, write Yes or No, not “Maybe”.',
      '“Secrets” is not one of the kinds of information. Use any of: Public information; Internal information; Confidential business information; Financial information; Personal information; Health information; Information about children.',
      '“not-an-address” does not look like an email address.',
      'Add the owner’s name as well as their email address.',
      'A link starts with https://',
    ]);
    expect(s.rows[1]!.problems).toEqual(['Keep the name to 200 characters.', 'Say which business unit uses it.', 'Add the owner’s name as well as their email address.']);
    const blanks = sheet(['Named,,,,,,']);
    expect(blanks.rows[0]!.problems).toEqual([
      'Say what kind of AI it is: Licensed assistant, AI feature inside an application, Agent that acts on its own, Built for us or Public AI tool.',
      'Say who provides it, for example the company that makes it.',
      'Say in a sentence or two what it is for.',
      'Say how much could go wrong: Low, Medium, High or Critical.',
      'Say whether it is in use already: Yes or No.',
      'Say which business unit uses it.',
    ]);
  });

  it('uses the only business unit when the cell is empty, and names the ones that are not set up', () => {
    expect(sheet(['Roster helper,Agent,Example Provider,,Drafts rosters.,Low,No'], ONE).rows[0]!.request?.card.businessUnitId).toBe('whole-organisation');
    // With several units, an empty cell means the one every workspace starts with, while the organisation still has it.
    expect(sheet(['Roster helper,Agent,Example Provider,,Drafts rosters.,Low,No'], [...UNITS, ...ONE]).rows[0]!.request?.card.businessUnitId).toBe('whole-organisation');
    expect(sheet(['Roster helper,Agent,Example Provider,,Drafts rosters.,Low,No']).rows[0]!.problems).toEqual(['Say which business unit uses it.']);
    const s = sheet(['A,Agent,P,Pharmacy,Does things.,Low,No', 'B,Agent,P, pharmacy ,Does things.,Low,No', 'C,Agent,P,Kitchens,Does things.,Low,No', 'D,Agent,P,FINANCE AND PAYROLL,Does things.,Low,No']);
    expect(s.missingUnits).toEqual(['Pharmacy', 'Kitchens']);
    expect(s.rows.map((r) => r.missingUnit)).toEqual(['Pharmacy', 'Pharmacy', 'Kitchens', undefined]);
    expect(s.rows[0]!.problems).toEqual(['The business unit “Pharmacy” is not set up yet.']);
    expect(s.rows[0]!.request).toBeUndefined();
    expect(s.rows[3]!.request?.card.businessUnitId).toBe('finance');
    // Once they are set up, the same text reads cleanly.
    const after = sheet(['A,Agent,P,Pharmacy,Does things.,Low,No'], [...UNITS, { id: 'pharmacy', name: 'Pharmacy' }]);
    expect(after.missingUnits).toEqual([]);
    expect(after.rows[0]!.request?.card.businessUnitId).toBe('pharmacy');
  });

  it('says what stops the whole file from being read', () => {
    expect(readSheet('', UNITS).problems[0]).toMatch(/nothing to read yet/);
    expect(readSheet('Thing,Cost\nChatbot,12', UNITS).problems[0]).toMatch(/one of them has to be “Name”/);
    expect(readSheet('Name,Provider\nChatbot,Example Provider', UNITS).problems).toEqual(['Some columns are missing: “Kind of AI”, “What it is for”, “Risk”, “In use already”. Add them to the file, using the headings from the template.']);
    expect(readSheet(HEAD, UNITS).problems).toEqual(['Only the headings were found. Add a row for each use case.']);
    const many = sheet(Array.from({ length: 201 }, (_, i) => `Use case ${i},Agent,P,Depots,Does things.,Low,No`));
    expect(many.problems).toEqual(['That is 201 rows. One import takes up to 200: split the list and import it in parts.']);
    expect(many.rows).toEqual([]);
    expect(sheet(Array.from({ length: 200 }, (_, i) => `Use case ${i},Agent,P,Depots,Does things.,Low,No`)).rows).toHaveLength(200);
  });
});

describe('the template', () => {
  it('has the headings in plain words and two example rows from a made-up organisation', () => {
    const csv = templateCsv();
    expect(csv.startsWith('\uFEFF')).toBe(true);
    const rows = parseSheet(csv);
    expect(rows[0]).toEqual(['Name', 'Kind of AI', 'Provider', 'Product', 'Business unit', 'Owner', 'Owner email', 'Who uses it', 'What it is for', 'Information it handles', 'Risk', 'In use already', 'What it should not be used for', 'Notes']);
    expect(rows).toHaveLength(3);
    expect(rows.slice(1).every((r) => r[0]!.startsWith('Example: '))).toBe(true);
    expect(csv).toContain('alex@example.org');
    expect(csv).not.toMatch(/@(?!example\.org)/);
  });

  it('reads back cleanly, and its example rows are left out of an import', () => {
    const s = readSheet(templateCsv(), ONE);
    expect(s.ignoredHeadings).toEqual([]);
    expect(s.examplesSkipped).toBe(2);
    expect(s.rows).toEqual([]);
    expect(s.problems).toEqual(['Only the template’s example rows were found. Add your own rows under the headings.']);
    // With the "Example:" taken off, each example is a row the register would take.
    const mine = readSheet(templateCsv().replaceAll('Example: ', ''), ONE);
    expect(mine.problems).toEqual([]);
    expect(mine.rows.map((r) => r.problems)).toEqual([[], []]);
    expect(mine.rows.map((r) => Boolean(r.request))).toEqual([true, true]);
    const withOne = readSheet(`${templateCsv()}Roster helper,Agent that acts on its own,Example Provider,,,,,,Drafts rosters.,,Low,No,,\r\n`, ONE);
    expect(withOne.examplesSkipped).toBe(2);
    expect(withOne.rows.map((r) => [r.line, r.name])).toEqual([[4, 'Roster helper']]);
  });
});

describe('what the server says about the rows', () => {
  const row = (line: number, extra: Partial<SheetRow> = {}): SheetRow => ({ line, name: `Row ${line}`, unitName: 'Depots', ownerName: '', problems: [], request: { card: {} as never }, ...extra });
  const sent = [row(2), row(5), row(9, { inUse: true })];

  it('is put next to the spreadsheet row it is about, in the console’s words', () => {
    const problems = problemsByLine(sent, [
      { row: 1, outcome: 'ready', issues: [] },
      { row: 2, outcome: 'needs_fixing', issues: [{ path: '/name', message: 'a use case with this name is already in the register', severity: 'error' }] },
      {
        row: 3,
        outcome: 'needs_fixing',
        issues: [
          { path: '/name', message: 'row 2 has the same name', severity: 'error' },
          { path: '/purpose', message: 'must be at most 2000 characters', severity: 'error' },
          { path: '/', message: 'something to know', severity: 'warning' },
        ],
      },
    ]);
    expect([...problems]).toEqual([
      [5, ['A use case with this name is already in the register.']],
      // The server counts the rows it was sent; the page shows the spreadsheet's own row numbers.
      [9, ['Row 5 has the same name.', 'What is it for: must be at most 2000 characters.']],
    ]);
    expect(plainIssue({ path: '/', message: 'this row could not be read' }, () => undefined)).toBe('This row could not be read.');
    expect(plainIssue({ path: '/id', message: 'row 7 has the same id' }, () => undefined)).toBe('Row 7 has the same reference.');
  });

  it('is summed up after an import, including one that stopped part-way', () => {
    const all: UseCaseImportResult = { check: false, total: 3, imported: 3, complete: true, rows: sent.map((_, i) => ({ row: i + 1, outcome: 'imported', issues: [] })) };
    expect(outcomeText(all, sent)).toEqual({ tone: 'ok', lines: ['3 use cases were added to the register.', '1 is recorded as in use and not yet approved, so it shows as needing approval.'] });
    expect(outcomeText({ ...all, total: 1, imported: 1, rows: [all.rows[0]!] }, [sent[0]!]).lines).toEqual(['1 use case was added to the register.']);
    const partial: UseCaseImportResult = {
      check: false,
      total: 3,
      imported: 1,
      complete: false,
      rows: [
        { row: 1, outcome: 'imported', issues: [] },
        { row: 2, outcome: 'failed', issues: [{ path: '/', message: 'could not be saved; try again', severity: 'error' }] },
        { row: 3, outcome: 'not_attempted', issues: [] },
      ],
    };
    expect(outcomeText(partial, sent)).toEqual({
      tone: 'warn',
      lines: ['1 use case was added to the register.', 'Row 5 could not be saved, and 1 row after it was not tried.', 'To finish, choose the same file again: rows that are already in the register are marked, and the rest can be imported.'],
    });
    expect(outcomeText({ ...partial, imported: 0, total: 1, rows: [{ ...partial.rows[1]!, row: 1 }] }, [sent[1]!]).lines.slice(0, 2)).toEqual(['Nothing was added to the register.', 'Row 5 could not be saved.']);
  });
});
