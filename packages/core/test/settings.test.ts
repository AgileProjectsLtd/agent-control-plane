// SPDX-License-Identifier: Apache-2.0
// Organisation details: name, currency and business units, changed through the API and kept as a document.
import { describe, expect, it } from 'vitest';
import { CURRENCIES } from '@acp/contracts';
import { parseMarkdownDocument } from '@acp/config';
import * as settings from '../src/services/settings';
import { benefitBody, ok, organisation, pathOf, refused, register, tick } from './domain-fixtures';

const UNITS = [{ id: 'whole-organisation', name: 'Whole organisation' }, { id: 'operations', name: 'Operations' }, { id: 'finance', name: 'Finance' }];

describe('organisation details', () => {
  it('a new workspace has its name, its currency and one business unit to start with', async () => {
    const org = await organisation();
    const view = ok(await org.as('owner').get('/api/v1/workspace'));
    expect(view.organisation).toEqual({ kind: 'Organisation', schemaVersion: 1, name: 'Wattlebrook Veterinary Group', currency: 'AUD', businessUnits: [{ id: 'whole-organisation', name: 'Whole organisation' }] });
    expect(view.organisationRevision).toBe(1);
    expect(settings.DEFAULT_BUSINESS_UNIT).toEqual({ id: 'whole-organisation', name: 'Whole organisation' });
    expect(await settings.settingsRevisions(org.ctx)).toEqual({ organisation: 1, budgets: 1, rules: 1 });
  });

  it('the administrator changes the business units; use cases can then be put in them', async () => {
    const org = await organisation();
    tick(org);
    const saved = ok(await org.as('admin').put('/api/v1/organisation', { businessUnits: [...UNITS.slice(0, 2), { id: 'finance', name: '  Finance  ' }], expectedRevision: 1 }));
    expect(saved).toEqual({ organisation: { kind: 'Organisation', schemaVersion: 1, name: 'Wattlebrook Veterinary Group', currency: 'AUD', businessUnits: UNITS }, revision: 2 });
    expect((await register(org, { businessUnitId: 'operations' })).businessUnitId).toBe('operations');
    const [event] = await org.audit({ action: 'settings.organisation.change' });
    expect(event).toMatchObject({ actor: { type: 'human', id: 'admin' }, target: { type: 'settings', id: 'organisation' }, details: { revision: 2 }, at: '2026-12-02T10:00:01.000Z' });
    // It is a document: the export carries it, with the note that says where it is changed.
    const exported = ok(await org.as('admin').get('/api/v1/workspace/export')).documents.find((d: { docId: string }) => d.docId === 'organisation');
    const parsed = parseMarkdownDocument(exported.markdown);
    expect(parsed.frontMatter).toEqual(saved.organisation);
    expect(parsed.body).toBe('Organisation details for this workspace. Changed in Settings.\n');
  });

  it('nobody but the administrator changes them', async () => {
    const org = await organisation();
    for (const who of ['ceo', 'cfo', 'cto', 'compliance', 'owner']) refused(await org.as(who).put('/api/v1/organisation', { name: 'Taken over' }), 403, 'forbidden');
    expect(ok(await org.as('owner').get('/api/v1/workspace')).name).toBe('Wattlebrook Veterinary Group');
  });

  it('rejects business units that are malformed or share an id', async () => {
    const org = await organisation();
    const put = (body: unknown) => org.as('admin').put('/api/v1/organisation', body);
    expect(refused(await put({ businessUnits: [{ id: 'operations', name: 'Operations' }, { id: 'operations', name: 'Operations again' }] }), 422, 'validation_failed').message).toBe('two business units have the same id');
    expect(refused(await put({ businessUnits: 'operations' }), 422, 'validation_failed').message).toBe('businessUnits must be a list');
    const empty = refused(await put({ businessUnits: [] }), 422, 'validation_failed');
    expect(empty.details.issues[0].path).toBe('/businessUnits');
    for (const unit of [{ id: 'Operations North', name: 'Operations' }, { id: '9-north', name: 'Nine north' }, { id: 'operations', name: '' }, { name: 'No id' }, null, 'operations']) {
      const e = refused(await put({ businessUnits: [unit] }), 422, 'validation_failed');
      expect(e.details.issues.length, JSON.stringify(unit)).toBeGreaterThan(0);
    }
    expect(ok(await org.as('owner').get('/api/v1/workspace')).organisationRevision).toBe(1);
  });

  it('refuses to remove a business unit that still has use cases, naming them', async () => {
    const org = await organisation();
    ok(await org.as('admin').put('/api/v1/organisation', { businessUnits: UNITS }));
    await register(org, { name: 'Visit notes', businessUnitId: 'operations' });
    const gone = await register(org, { name: 'Old ledger bot', businessUnitId: 'finance' });
    const e = refused(await org.as('admin').put('/api/v1/organisation', { businessUnits: [UNITS[0]] }), 409, 'conflict');
    expect(e.message).toBe('Operations, Finance still have use cases; move them to another business unit first');
    expect(ok(await org.as('owner').get('/api/v1/workspace')).organisation.businessUnits).toEqual(UNITS);
    // A retired use case still names its business unit, so it holds the unit open too.
    ok(await org.as('cto').post(pathOf(gone.useCaseId, '/retire')));
    expect(refused(await org.as('admin').put('/api/v1/organisation', { businessUnits: UNITS.slice(0, 2) }), 409, 'conflict').message).toBe('Finance still has use cases; move them to another business unit first');
    expect(ok(await org.as('owner').get('/api/v1/workspace'))).toMatchObject({ organisationRevision: 2, organisation: { businessUnits: UNITS } });
    // A unit nothing refers to can go, and one can be added in the same change.
    const saved = ok(await org.as('admin').put('/api/v1/organisation', { businessUnits: [...UNITS, { id: 'estates', name: 'Estates' }] }));
    expect(saved.organisation.businessUnits.map((b: { id: string }) => b.id)).toEqual([...UNITS.map((u) => u.id), 'estates']);
    expect(ok(await org.as('admin').put('/api/v1/organisation', { businessUnits: UNITS })).organisation.businessUnits).toEqual(UNITS);
    // Renaming a unit is always fine: use cases refer to its id.
    expect(ok(await org.as('admin').put('/api/v1/organisation', { businessUnits: [UNITS[0], { id: 'operations', name: 'Operations and supply' }, UNITS[2]] })).organisation.businessUnits[1].name).toBe('Operations and supply');
  });

  it('refuses an edit made from an out-of-date page', async () => {
    const org = await organisation();
    ok(await org.as('admin').put('/api/v1/organisation', { businessUnits: UNITS, expectedRevision: 1 }));
    const stale = refused(await org.as('founder').put('/api/v1/organisation', { businessUnits: [UNITS[0]], expectedRevision: 1 }), 409, 'conflict');
    expect(stale.message).toBe('this was changed by someone else; reload and try again');
    expect(stale.details).toEqual({ currentRevision: 2 });
    refused(await org.as('admin').put('/api/v1/organisation', { name: 'X', expectedRevision: 'two' }), 422, 'validation_failed');
    expect(ok(await org.as('owner').get('/api/v1/workspace')).organisation.businessUnits).toEqual(UNITS);
    // Rules and budgets are separate documents: changing them does not make an organisation edit stale.
    ok(await org.as('compliance').put('/api/v1/rules', { rules: [{ id: 'finance_signs_off', enabled: true }] }));
    ok(await org.as('cfo').put('/api/v1/budgets', { organisationMonthlyLimitMicros: 1_000_000 }));
    expect(ok(await org.as('admin').put('/api/v1/organisation', { name: 'Wattlebrook Veterinary Services', expectedRevision: 2 })).revision).toBe(3);
  });
});

describe('the name', () => {
  it('changing it renames the workspace wherever it is listed', async () => {
    const org = await organisation();
    const saved = ok(await org.as('admin').put('/api/v1/organisation', { name: '  Wattlebrook Veterinary Services  ' }));
    expect(saved.organisation.name).toBe('Wattlebrook Veterinary Services');
    expect(ok(await org.as('owner').get('/api/v1/workspace'))).toMatchObject({ name: 'Wattlebrook Veterinary Services', organisation: { name: 'Wattlebrook Veterinary Services' } });
    const me = ok(await org.as('owner').get('/api/v1/me'));
    expect(me.workspaces).toEqual([{ workspaceId: org.workspaceId, name: 'Wattlebrook Veterinary Services', roles: ['owner'] }]);
    expect(me.workspace.name).toBe('Wattlebrook Veterinary Services');
    // Deleting the workspace now asks for the new name.
    refused(await org.as('admin').del('/api/v1/workspace', { confirmName: 'Wattlebrook Veterinary Group' }), 422, 'validation_failed');
  });

  it('must be there and of a sensible length', async () => {
    const org = await organisation();
    for (const name of ['', '   ', 'x'.repeat(101), 42]) {
      const e = refused(await org.as('admin').put('/api/v1/organisation', { name }), 422, 'validation_failed');
      expect(e.message).toBe('the organisation needs a name of at most 100 characters');
    }
    expect(ok(await org.as('owner').get('/api/v1/me')).workspaces[0].name).toBe('Wattlebrook Veterinary Group');
  });
});

describe('the currency', () => {
  it('can be changed while nothing has been recorded in it', async () => {
    const org = await organisation();
    await register(org); // a use case alone carries no money
    for (const currency of CURRENCIES) expect(ok(await org.as('admin').put('/api/v1/organisation', { currency })).organisation.currency).toBe(currency);
    expect(ok(await org.as('owner').get('/api/v1/me')).workspace.currency).toBe(CURRENCIES[CURRENCIES.length - 1]);
    expect(refused(await org.as('admin').put('/api/v1/organisation', { currency: 'XXX' }), 422, 'validation_failed').message).toBe(`currency must be one of ${CURRENCIES.join(', ')}`);
    refused(await org.as('admin').put('/api/v1/organisation', { currency: 'aud' }), 422, 'validation_failed');
  });

  it('cannot be changed once a cost has been recorded', async () => {
    const org = await organisation();
    const u = await register(org);
    ok(await org.as('cfo').put(pathOf(u.useCaseId, '/activity/2026-11'), { uses: 3 }));
    const e = refused(await org.as('admin').put('/api/v1/organisation', { currency: 'SGD' }), 409, 'conflict');
    expect(e.message).toBe('the currency cannot be changed once costs or benefits have been recorded');
    expect(ok(await org.as('owner').get('/api/v1/workspace')).organisation.currency).toBe('AUD');
    // Other details can still change, and saving the same currency again is not a change of currency.
    expect((await org.as('admin').put('/api/v1/organisation', { name: 'Wattlebrook', currency: 'AUD' })).status).toBe(200);
  });

  it('cannot be changed once a benefit has been entered', async () => {
    const org = await organisation();
    const u = await register(org);
    ok(await org.as('owner').post(pathOf(u.useCaseId, '/benefits'), benefitBody('ref-001')), 201);
    refused(await org.as('admin').put('/api/v1/organisation', { currency: 'MYR' }), 409, 'conflict');
  });
});
