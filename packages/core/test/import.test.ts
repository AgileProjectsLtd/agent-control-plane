// SPDX-License-Identifier: Apache-2.0
// Loading a list of use cases in one request: every row is checked before anything is written, a check writes
// nothing, a file loaded twice adds nothing, and a write that fails part-way says what became of each row.
import { describe, expect, it } from 'vitest';
import { LIMITS } from '@acp/contracts';
import { slugFor } from '../src/services/registry';
import { card, detail, ok, organisation, refused, register, type Org } from './domain-fixtures';

const IMPORT = '/api/v1/use-cases/import';
const row = (name: string, extra: Record<string, unknown> = {}, rest: Record<string, unknown> = {}) => ({ card: card({ name, ...extra }), ...rest });
const names = async (org: Org): Promise<string[]> => ok<Array<{ name: string }>>(await org.as('cto').get('/api/v1/use-cases?limit=200')).map((u) => u.name).sort();

describe('checking a list', () => {
  it('says each row is ready and what id it would get, and writes nothing', async () => {
    const org = await organisation();
    await register(org);
    const r = ok(await org.as('cto').post(IMPORT, { check: true, useCases: [row('Meeting notes'), row('Rostering assistant 2'), row('Meeting notes helper')] }));
    expect(r).toEqual({
      check: true,
      total: 3,
      imported: 0,
      complete: true,
      rows: [
        { row: 1, name: 'Meeting notes', useCaseId: 'meeting-notes', outcome: 'ready', issues: [] },
        // The id made from this name is taken by the entry already in the register, so it is numbered on.
        { row: 2, name: 'Rostering assistant 2', useCaseId: 'rostering-assistant-2', outcome: 'ready', issues: [] },
        { row: 3, name: 'Meeting notes helper', useCaseId: 'meeting-notes-helper', outcome: 'ready', issues: [] },
      ],
    });
    expect(await names(org)).toEqual(['Rostering assistant']);
    expect(await org.actions()).not.toContain('useCase.import');
    expect((await org.audit({ action: 'useCase.register' })).length).toBe(1);
  });

  it('reports every problem in every row, the way a single registration would', async () => {
    const org = await organisation();
    const r = ok(
      await org.as('cto').post(IMPORT, {
        check: true,
        useCases: [row('Good one'), row('Bad risk', { risk: 'extreme', colour: 'blue' }), row('No such unit', { businessUnitId: 'warehouse' }), { card: { name: 'Only a name' } }, 'not a row', { card: card({ name: 'Bad extras' }), notes: 42, alreadyInUse: 'yes' }],
      }),
    );
    expect(r.complete).toBe(false);
    expect(r.rows.map((x: { outcome: string }) => x.outcome)).toEqual(['ready', 'needs_fixing', 'needs_fixing', 'needs_fixing', 'needs_fixing', 'needs_fixing']);
    expect(r.rows[1].issues).toEqual([
      { path: '/', message: 'unknown field "colour"', severity: 'error' },
      { path: '/risk', message: 'must be one of: low, medium, high, critical', severity: 'error' },
    ]);
    expect(r.rows[2].issues).toEqual([{ path: '/businessUnitId', message: 'unknown business unit "warehouse"', severity: 'error' }]);
    expect(r.rows[3].issues.length).toBeGreaterThan(0);
    // A missing business unit is reported once, not as both missing and unknown.
    expect(r.rows[3].issues.filter((i: { path: string }) => i.path === '/businessUnitId')).toHaveLength(1);
    expect(r.rows[4]).toEqual({ row: 5, outcome: 'needs_fixing', issues: [{ path: '/card', message: 'card is required', severity: 'error' }] });
    expect(r.rows[5].issues).toEqual([
      { path: '/notes', message: 'must be text', severity: 'error' },
      { path: '/alreadyInUse', message: 'must be true or false', severity: 'error' },
    ]);
  });

  it('refuses a name or id that is already in the register or earlier in the file', async () => {
    const org = await organisation();
    await register(org, { id: 'roster-bot' });
    const r = ok(
      await org.as('cto').post(IMPORT, {
        check: true,
        useCases: [row('  rostering   ASSISTANT '), row('Visit notes'), row('visit notes'), row('Picked id', { id: 'roster-bot' }), row('First with id', { id: 'shared' }), row('Second with id', { id: 'shared' }), row('Reserved', { id: 'import' })],
      }),
    );
    expect(r.rows.map((x: { issues: Array<{ path: string; message: string }> }) => x.issues.map((i) => `${i.path} ${i.message}`))).toEqual([
      ['/name a use case with this name is already in the register'],
      [],
      ['/name row 2 has the same name'],
      ['/id a use case with the id roster-bot already exists'],
      [],
      ['/id row 5 has the same id'],
      ['/id import cannot be the id of a use case'],
    ]);
  });

  it('does not count a retired use case’s name as taken', async () => {
    const org = await organisation();
    const u = await register(org);
    ok(await org.as('cto').post(`/api/v1/use-cases/${u.useCaseId}/retire`));
    const r = ok(await org.as('cto').post(IMPORT, { check: true, useCases: [row('Rostering assistant')] }));
    expect(r.rows[0]).toMatchObject({ outcome: 'ready', useCaseId: 'rostering-assistant-2' });
  });

  it('refuses a request that is not a list of 1 to 200 rows', async () => {
    const org = await organisation();
    refused(await org.as('cto').post(IMPORT, {}), 422, 'validation_failed');
    refused(await org.as('cto').post(IMPORT, { useCases: [] }), 422, 'validation_failed');
    refused(await org.as('cto').post(IMPORT, { useCases: 'all of them' }), 422, 'validation_failed');
    refused(await org.as('cto').post(IMPORT, { useCases: [row('One')], check: 'yes' }), 422, 'validation_failed');
    const many = Array.from({ length: LIMITS.importRows + 1 }, (_, i) => row(`Use case ${i}`));
    expect(refused(await org.as('cto').post(IMPORT, { useCases: many, check: true }), 422, 'validation_failed').message).toBe('one import takes at most 200 use cases; this one has 201');
    expect(await names(org)).toEqual([]);
  });

  it('refuses a list that would take the register past what a workspace holds', async () => {
    const org = await organisation();
    for (let i = 0; i < LIMITS.useCasesPerWorkspace - 1; i++) await org.ctx.store.put('registry', { pk: `USECASE#filler-${i}`, sk: 'META', gsi1pk: 'USECASES', gsi1sk: `filler-${i}`, useCaseId: `filler-${i}`, name: `Filler ${i}`, state: 'retired' });
    const e = refused(await org.as('cto').post(IMPORT, { check: true, useCases: [row('One'), row('Two')] }), 409, 'conflict');
    expect(e.message).toBe('a workspace holds at most 1000 use cases; the register has 999 and this import would add 2');
    ok(await org.as('cto').post(IMPORT, { check: true, useCases: [row('One')] }));
  });
});

describe('importing a list', () => {
  it('registers every row with its own audit event, marked as imported', async () => {
    const org = await organisation();
    const r = ok(
      await org.as('cto').post(IMPORT, { useCases: [row('Meeting notes', {}, { notes: 'From the first list.' }), row('Visit chatbot', { risk: 'high', dataCategories: ['health'] }, { alreadyInUse: true }), row('Import'), row('New')] }),
    );
    expect(r).toMatchObject({ check: false, total: 4, imported: 4, complete: true });
    expect(r.rows.map((x: { useCaseId: string; outcome: string }) => [x.useCaseId, x.outcome])).toEqual([
      ['meeting-notes', 'imported'],
      ['visit-chatbot', 'imported'],
      // The console has pages called "import" and "new", so neither word becomes an id.
      ['use-case-import', 'imported'],
      ['use-case-new', 'imported'],
    ]);
    expect(await detail(org, 'meeting-notes')).toMatchObject({ state: 'idea', approval: 'none', notes: 'From the first list.', coverage: 'declared' });
    const chatbot = await detail(org, 'visit-chatbot');
    expect(chatbot).toMatchObject({ state: 'live', risk: 'high', approval: 'none' });
    // Imported use cases meet the rules like any other: in use and not approved is flagged.
    expect(chatbot.flags.map((f) => f.ruleId)).toContain('approval_before_live');
    const events = await org.audit({ action: 'useCase.register' });
    expect(events).toHaveLength(4);
    expect(events.find((e) => e.useCaseId === 'visit-chatbot')).toMatchObject({ actor: { type: 'human', id: 'cto' }, details: { state: 'live', imported: true }, afterHash: chatbot.cardHash });
    expect(slugFor('Import')).toBe('use-case-import');
  });

  it('writes nothing when any row needs fixing, and says which', async () => {
    const org = await organisation();
    const e = refused(await org.as('cto').post(IMPORT, { useCases: [row('Good one'), row('Bad one', { risk: 'extreme' }), row('Another good one')] }), 422, 'validation_failed');
    expect(e.message).toBe('1 row needs fixing; nothing was imported');
    expect(e.details).toMatchObject({ check: true, imported: 0, complete: false });
    expect(e.details.rows.map((x: { outcome: string }) => x.outcome)).toEqual(['ready', 'needs_fixing', 'ready']);
    expect(await names(org)).toEqual([]);
    expect(await org.actions()).not.toContain('useCase.register');
  });

  it('adds nothing when the same file is loaded a second time', async () => {
    const org = await organisation();
    const useCases = [row('Meeting notes'), row('Visit chatbot')];
    ok(await org.as('cto').post(IMPORT, { useCases }));
    const e = refused(await org.as('cto').post(IMPORT, { useCases }), 422, 'validation_failed');
    expect(e.message).toBe('2 rows need fixing; nothing was imported');
    expect(await names(org)).toEqual(['Meeting notes', 'Visit chatbot']);
  });

  it('takes a full file of 200 rows', async () => {
    const org = await organisation();
    const useCases = Array.from({ length: LIMITS.importRows }, (_, i) => row(`Use case number ${i + 1}`));
    const r = ok(await org.as('cto').post(IMPORT, { useCases }));
    expect(r.imported).toBe(200);
    expect((await names(org)).length).toBe(200);
    expect(await org.audit({ action: 'useCase.register' })).toHaveLength(200);
  });

  it('says what became of each row when a write fails part-way, and starts no more', async () => {
    const org = await organisation();
    const store = org.w.root.store as unknown as { put: (...a: unknown[]) => Promise<void> };
    const put = store.put.bind(store);
    let registered = 0;
    store.put = async (...args: unknown[]) => {
      const item = args[1] as { sk?: string; useCaseId?: string } | undefined;
      // The fifth register entry cannot be written, as if storage had stopped answering.
      if (args[0] === 'registry' && item?.sk?.endsWith('META') && item.useCaseId && ++registered === 5) throw new Error('storage stopped answering');
      return put(...args);
    };
    const useCases = Array.from({ length: 30 }, (_, i) => row(`Use case number ${i + 1}`));
    const r = ok(await org.as('cto').post(IMPORT, { useCases }));
    store.put = put;
    expect(r.check).toBe(false);
    expect(r.complete).toBe(false);
    const by = (outcome: string) => r.rows.filter((x: { outcome: string }) => x.outcome === outcome);
    expect(by('failed')).toHaveLength(1);
    expect(by('failed')[0].issues).toEqual([{ path: '/', message: 'could not be saved; try again', severity: 'error' }]);
    expect(by('imported').length).toBe(r.imported);
    expect(r.imported).toBeGreaterThanOrEqual(4);
    expect(by('not_attempted').length).toBeGreaterThan(0);
    expect(by('imported').length + by('not_attempted').length + 1).toBe(30);
    // What the reply calls imported is exactly what the register now holds.
    expect(await names(org)).toEqual(by('imported').map((x: { name: string }) => x.name).sort());
    // Loading the same file again is refused for the rows that went in, so nothing is added twice.
    const again = refused(await org.as('cto').post(IMPORT, { useCases }), 422, 'validation_failed');
    expect(again.details.rows.filter((x: { outcome: string }) => x.outcome === 'needs_fixing')).toHaveLength(r.imported);
  });
});

describe('who can load a list', () => {
  it('lets the people who look after the whole register, and nobody who only owns use cases', async () => {
    const org = await organisation();
    // The owner is named on every row and could have added each one singly; a whole list is still refused.
    const e = refused(await org.as('owner').post(IMPORT, { check: true, useCases: [row('Mine')] }), 403, 'forbidden');
    expect(e.message).toBe('loading a list needs permission to add any use case, not only your own');
    refused(await org.as('ceo').post(IMPORT, { check: true, useCases: [row('Not mine to add')] }), 403, 'forbidden');
    refused(await org.as('cfo').post(IMPORT, { useCases: [row('Not mine to add')] }), 403, 'forbidden');
    // An administrator manages people and settings, not the register.
    refused(await org.as('admin').post(IMPORT, { check: true, useCases: [row('Not mine to add')] }), 403, 'forbidden');
    // The founder holds every role, so a first list can be loaded by the person who set the workspace up.
    ok(await org.as('founder').post(IMPORT, { check: true, useCases: [row('Fine')] }));
    ok(await org.as('cto').post(IMPORT, { check: true, useCases: [row('Fine')] }));
    expect(await names(org)).toEqual([]);
  });

  it('keeps a list inside the workspace it was loaded into', async () => {
    const org = await organisation();
    const other = await org.w.workspace('stranger', 'Another Organisation');
    ok(await org.as('cto').post(IMPORT, { useCases: [row('Meeting notes')] }));
    expect(ok(await org.w.as('stranger', other).get('/api/v1/use-cases'))).toEqual([]);
    // The same name is free in the other workspace.
    const r = ok(await org.w.as('stranger', other).post(IMPORT, { check: true, useCases: [{ card: card({ name: 'Meeting notes' }) }] }));
    expect(r.rows[0]).toMatchObject({ outcome: 'ready', useCaseId: 'meeting-notes' });
  });
});
