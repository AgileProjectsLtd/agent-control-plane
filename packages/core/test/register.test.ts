// SPDX-License-Identifier: Apache-2.0
// The register through the API: proposing an idea, recording what is already in use, the card as a document,
// changing a card, the workspace cap and finding entries.
import { describe, expect, it } from 'vitest';
import { LIMITS } from '@acp/contracts';
import { parseMarkdownDocument } from '@acp/config';
import { slugFor } from '../src/services/registry';
import { approved, assessed, card, days, detail, live, ok, organisation, pathOf, refused, register, requestApproval, tick } from './domain-fixtures';

describe('registering a use case', () => {
  it('starts as an idea with nothing approved, and says so in the audit trail', async () => {
    const org = await organisation();
    const u = await register(org);
    expect(u).toMatchObject({
      useCaseId: 'rostering-assistant',
      name: 'Rostering assistant',
      state: 'idea',
      approval: 'none',
      coverage: 'declared',
      flags: [],
      reviewDue: false,
      revision: 1,
      cardRevision: 1,
      createdAt: '2026-12-02T10:00:00.000Z',
      lastReviewedAt: '2026-12-02T10:00:00.000Z',
      purpose: 'Drafts the weekly roster for a manager to check.',
      notes: '',
      budget: { month: '2026-12', limitMicros: 0, spentMicros: 0 },
    });
    expect(u.approvalCurrent).toBeUndefined();
    expect(u.cardHash).toMatch(/^[0-9a-f]{64}$/);
    const [event] = await org.audit({ useCaseId: u.useCaseId });
    expect(event).toMatchObject({ action: 'useCase.register', actor: { type: 'human', id: 'cto' }, target: { type: 'use_case', id: 'rostering-assistant' }, outcome: 'success', afterHash: u.cardHash, details: { state: 'idea' } });
  });

  it('records something already in use as live and not yet approved', async () => {
    const org = await organisation();
    const u = await register(org, { name: 'Copilot for visit notes' }, { alreadyInUse: true });
    expect(u).toMatchObject({ useCaseId: 'copilot-for-visit-notes', state: 'live', approval: 'none' });
    expect(u.flags).toEqual([{ ruleId: 'approval_before_live', message: 'In use without an approval recorded here.', exception: false }]);
    expect((await org.audit({ useCaseId: u.useCaseId }))[0]).toMatchObject({ action: 'useCase.register', details: { state: 'live' } });
    refused(await org.as('cto').post('/api/v1/use-cases', { card: card({ name: 'Another' }), alreadyInUse: 'yes' }), 422, 'validation_failed');
  });

  it('makes the id from the name, with a number when the name is taken', async () => {
    const org = await organisation();
    expect((await register(org)).useCaseId).toBe('rostering-assistant');
    expect((await register(org)).useCaseId).toBe('rostering-assistant-2');
    expect((await register(org)).useCaseId).toBe('rostering-assistant-3');
    expect((await register(org, { name: 'Résumé screening (HR) — 2027!' })).useCaseId).toBe('resume-screening-hr-2027');
    expect((await register(org, { name: '365 Copilot' })).useCaseId).toBe('use-case-365-copilot');
    expect(slugFor('')).toBe('use-case');
    expect(slugFor('x'.repeat(80))).toHaveLength(48);
  });

  it('accepts an id of the caller’s choosing once', async () => {
    const org = await organisation();
    expect((await register(org, { id: 'roster-bot' })).useCaseId).toBe('roster-bot');
    const e = refused(await org.as('cto').post('/api/v1/use-cases', { card: card({ id: 'roster-bot' }) }), 409, 'conflict');
    expect(e.message).toBe('a use case with the id roster-bot already exists');
    expect(ok(await org.as('cto').get('/api/v1/use-cases'))).toHaveLength(1);
  });

  it('rejects unknown fields and bad values, naming each one', async () => {
    const org = await organisation();
    const e = refused(await org.as('cto').post('/api/v1/use-cases', { card: card({ colour: 'blue', risk: 'extreme' }) }), 422, 'validation_failed');
    expect(e.details.issues).toEqual([
      { path: '/', message: 'unknown field "colour"', severity: 'error' },
      { path: '/risk', message: 'must be one of: low, medium, high, critical', severity: 'error' },
    ]);
    const missing = refused(await org.as('cto').post('/api/v1/use-cases', { card: { name: 'No details' } }), 422, 'validation_failed');
    expect(missing.details.issues.length).toBeGreaterThan(0);
    refused(await org.as('cto').post('/api/v1/use-cases', {}), 422, 'validation_failed');
    refused(await org.as('cto').post('/api/v1/use-cases', { card: [] }), 422, 'validation_failed');
    refused(await org.as('cto').post('/api/v1/use-cases', { card: card(), notes: 42 }), 422, 'validation_failed');
    refused(await org.as('cto').post('/api/v1/use-cases', { card: card({ ownerEmail: 'not-an-address' }) }), 422, 'validation_failed');
    refused(await org.as('cto').post('/api/v1/use-cases', { card: card({ recordUrl: 'http://insecure.example.org/x' }) }), 422, 'validation_failed');
    expect(ok(await org.as('cto').get('/api/v1/use-cases'))).toEqual([]);
    expect(await org.actions()).not.toContain('useCase.register');
  });

  it('rejects a business unit the organisation does not have', async () => {
    const org = await organisation();
    const e = refused(await org.as('cto').post('/api/v1/use-cases', { card: card({ businessUnitId: 'warehouse' }) }), 422, 'validation_failed');
    expect(e.message).toBe('choose a business unit');
    expect(e.details.issues).toEqual([{ path: '/businessUnitId', message: 'unknown business unit "warehouse"', severity: 'error' }]);
    const none = refused(await org.as('cto').post('/api/v1/use-cases', { card: card({ businessUnitId: undefined }) }), 422, 'validation_failed');
    expect(none.details.issues[0].path).toBe('/businessUnitId');
  });

  it('lower-cases and trims the owner’s email address', async () => {
    const org = await organisation();
    const u = await register(org, { ownerEmail: '  Owner@Example.ORG ' });
    expect(u.ownerEmail).toBe('owner@example.org');
    expect(u.card.ownerEmail).toBe('owner@example.org');
    // The owner is recognised by it.
    expect((await org.as('owner').put(pathOf(u.useCaseId), { card: card({ purpose: 'Drafts rosters.' }), expectedRevision: 1 })).status).toBe(200);
  });

  it('drops empty fields rather than storing blanks', async () => {
    const org = await organisation();
    const u = await register(org, { product: '  ', usedBy: '', ownerName: null, tags: [], limitations: ' Checked by a manager. ' });
    expect(u.card).not.toHaveProperty('product');
    expect(u.card).not.toHaveProperty('usedBy');
    expect(u.card).not.toHaveProperty('ownerName');
    expect(u.card).not.toHaveProperty('tags');
    expect(u.card.limitations).toBe('Checked by a manager.');
  });

  it('stops at the workspace cap', async () => {
    const org = await organisation();
    for (let i = 0; i < LIMITS.useCasesPerWorkspace; i++) await org.ctx.store.put('registry', { pk: `USECASE#filler-${i}`, sk: 'META', gsi1pk: 'USECASES', gsi1sk: `filler-${i}`, useCaseId: `filler-${i}`, state: 'retired' });
    const e = refused(await org.as('cto').post('/api/v1/use-cases', { card: card() }), 409, 'conflict');
    expect(e.message).toBe('a workspace holds at most 1000 use cases');
    expect(await org.ctx.store.get('registry', 'USECASE#rostering-assistant', 'META')).toBeUndefined();
  });
});

describe('the card as a document', () => {
  it('exports as Markdown that reads back to the same card and notes', async () => {
    const org = await organisation();
    const notes = 'Reviewed with the operations director.\n\n- Night shift only\n- A manager checks every roster';
    const u = await register(org, { product: 'Example Rostering', usedBy: 'Site managers', dataCategories: ['internal', 'personal'], tags: ['rostering', 'pilot'], recordUrl: 'https://admin.example.org/apps/roster' }, { notes });
    const r = await org.as('ceo').get(pathOf(u.useCaseId, '/card'));
    expect(r.status).toBe(200);
    expect(r.body).toBeUndefined(); // a download, not a JSON envelope
    expect(r.text.startsWith('---\nkind: UseCaseCard\nschemaVersion: 1\nid: rostering-assistant\n')).toBe(true);
    const parsed = parseMarkdownDocument(r.text);
    expect(parsed.frontMatter).toEqual(u.card);
    expect(parsed.body.trim()).toBe(notes);
    expect(u.notes).toBe(notes);
    expect(u.card).toEqual({
      kind: 'UseCaseCard',
      schemaVersion: 1,
      id: 'rostering-assistant',
      name: 'Rostering assistant',
      type: 'assistant',
      provider: 'Example Provider',
      product: 'Example Rostering',
      businessUnitId: 'whole-organisation',
      ownerName: 'Olive Owner',
      ownerEmail: 'owner@example.org',
      risk: 'low',
      purpose: 'Drafts the weekly roster for a manager to check.',
      usedBy: 'Site managers',
      dataCategories: ['internal', 'personal'],
      recordUrl: 'https://admin.example.org/apps/roster',
      tags: ['rostering', 'pilot'],
    });
    // Sending the exported card and notes back changes nothing but the revision.
    const { kind: _k, schemaVersion: _v, ...fields } = parsed.frontMatter as Record<string, unknown>;
    const saved = ok(await org.as('cto').put(pathOf(u.useCaseId), { card: fields, notes: parsed.body.trim(), expectedRevision: 1 }));
    expect(saved.card).toEqual(u.card);
    expect(saved.notes).toBe(notes);
    expect(saved.cardHash).toBe(u.cardHash);
  });

  it('keeps awkward text intact: quotes, colons, formula-like values and markup', async () => {
    const org = await organisation();
    const purpose = '=HYPERLINK("https://example.org") says: "hello" # not a comment\n<script>alert(1)</script>';
    const u = await register(org, { name: 'Key: value & more', purpose }, { notes: '---\nnot: front matter\n---\n' });
    expect(u.card.purpose).toBe(purpose);
    expect(u.name).toBe('Key: value & more');
    const parsed = parseMarkdownDocument((await org.as('cto').get(pathOf(u.useCaseId, '/card'))).text);
    expect(parsed.frontMatter).toEqual(u.card);
    expect((await detail(org, u.useCaseId)).notes).toBe(u.notes);
  });

  it('is served with a safe file name and no caching', async () => {
    const org = await organisation();
    const u = await register(org);
    const res = await rawGet(org, pathOf(u.useCaseId, '/card'));
    expect(res.headers).toMatchObject({ 'content-type': 'text/markdown; charset=utf-8', 'content-disposition': 'attachment; filename="rostering-assistant.md"', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
  });
});

/** A request through the router that keeps the response headers. */
async function rawGet(org: Awaited<ReturnType<typeof organisation>>, path: string) {
  const { createRouter } = await import('../src/http');
  const { hostedTenancy } = await import('../src/tenancy');
  const { handlers } = await import('../src/api/handlers');
  return createRouter(org.w.root, { handlers, tenancy: hostedTenancy() })({ method: 'GET', path, query: {}, headers: { 'x-acp-workspace': org.workspaceId }, claims: { sub: 'cto', username: 'cto', token_use: 'access' } });
}

describe('changing a card', () => {
  it('saves a new revision, keeps the old one and records both hashes', async () => {
    const org = await organisation();
    const u = await register(org);
    days(org, 3);
    const saved = ok(await org.as('cto').put(pathOf(u.useCaseId), { card: card({ risk: 'high', provider: 'Another Provider' }), notes: 'Risk raised after review.', expectedRevision: 1 }));
    expect(saved).toMatchObject({ revision: 2, cardRevision: 2, risk: 'high', provider: 'Another Provider', notes: 'Risk raised after review.', state: 'idea', createdAt: '2026-12-02T10:00:00.000Z', updatedAt: '2026-12-05T10:00:00.000Z', lastReviewedAt: '2026-12-05T10:00:00.000Z' });
    expect(saved.cardHash).not.toBe(u.cardHash);
    const [event] = await org.audit({ useCaseId: u.useCaseId, action: 'useCase.card.update' });
    expect(event).toMatchObject({ actor: { type: 'human', id: 'cto' }, beforeHash: u.cardHash, afterHash: saved.cardHash });
    // The list shows the new values too.
    expect(ok(await org.as('ceo').get('/api/v1/use-cases?risk=high')).map((x: { useCaseId: string }) => x.useCaseId)).toEqual([u.useCaseId]);
  });

  it('needs the revision the editor started from', async () => {
    const org = await organisation();
    const u = await register(org);
    refused(await org.as('cto').put(pathOf(u.useCaseId), { card: card() }), 422, 'validation_failed');
    refused(await org.as('cto').put(pathOf(u.useCaseId), { card: card(), expectedRevision: '1' }), 422, 'validation_failed');
    ok(await org.as('cto').put(pathOf(u.useCaseId), { card: card({ risk: 'medium' }), expectedRevision: 1 }));
    const stale = refused(await org.as('owner').put(pathOf(u.useCaseId), { card: card({ risk: 'high' }), expectedRevision: 1 }), 409, 'conflict');
    expect(stale.message).toBe('this use case was changed by someone else; reload and try again');
    expect(stale.details).toEqual({ currentRevision: 2 });
    expect((await detail(org, u.useCaseId)).risk).toBe('medium');
    ok(await org.as('owner').put(pathOf(u.useCaseId), { card: card({ risk: 'high' }), expectedRevision: 2 }));
  });

  it('cannot change the id, and validates like a new card', async () => {
    const org = await organisation();
    const u = await register(org);
    expect(refused(await org.as('cto').put(pathOf(u.useCaseId), { card: card({ id: 'something-else' }), expectedRevision: 1 }), 422).message).toBe('the id of a use case cannot change');
    expect(refused(await org.as('cto').put(pathOf(u.useCaseId), { card: card({ businessUnitId: 'warehouse' }), expectedRevision: 1 }), 422).details.issues[0].path).toBe('/businessUnitId');
    expect(refused(await org.as('cto').put(pathOf(u.useCaseId), { card: card({ colour: 'blue' }), expectedRevision: 1 }), 422).details.issues[0].message).toBe('unknown field "colour"');
    refused(await org.as('cto').put(pathOf('no-such-use-case'), { card: card(), expectedRevision: 1 }), 404, 'not_found');
    expect((await detail(org, u.useCaseId)).revision).toBe(1);
  });

  it('is refused once the use case is retired', async () => {
    const org = await organisation();
    const u = await register(org);
    const retired = ok(await org.as('cto').post(pathOf(u.useCaseId, '/retire')));
    const e = refused(await org.as('cto').put(pathOf(u.useCaseId), { card: card({ risk: 'high' }), expectedRevision: retired.revision }), 409, 'conflict');
    expect(e.message).toBe('a retired use case cannot be changed');
  });

  it('is refused while an approval request is open, and possible again once it is withdrawn', async () => {
    const org = await organisation();
    const u = await assessed(org);
    const request = await requestApproval(org, u.useCaseId);
    const e = refused(await org.as('owner').put(pathOf(u.useCaseId), { card: card({ risk: 'high' }), expectedRevision: u.revision }), 409, 'conflict');
    expect(e.message).toBe('this use case is waiting for approval; withdraw the request to change the card');
    expect((await detail(org, u.useCaseId)).cardHash).toBe(u.cardHash);
    ok(await org.as('owner').post(`/api/v1/approvals/${request.approvalId}/withdraw`));
    ok(await org.as('owner').put(pathOf(u.useCaseId), { card: card({ risk: 'high' }), expectedRevision: u.revision }));
  });
});

describe('finding use cases', () => {
  async function several() {
    const org = await organisation();
    ok(await org.as('admin').put('/api/v1/organisation', { businessUnits: [{ id: 'whole-organisation', name: 'Whole organisation' }, { id: 'operations', name: 'Operations' }] }));
    await register(org, { name: 'Alpha idea', provider: 'Microsoft', product: 'Copilot', risk: 'low' });
    await assessed(org, { name: 'Bravo assessed', businessUnitId: 'operations', risk: 'high', ownerEmail: 'other-owner@example.org', ownerName: 'Otto Other' });
    tick(org);
    await live(org, { name: 'Charlie live', type: 'agent', provider: 'microsoft' });
    await register(org, { name: 'Delta in use', type: 'public_tool', provider: 'Chat Example', dataCategories: ['personal'], ownerEmail: undefined, ownerName: undefined }, { alreadyInUse: true });
    const pending = await assessed(org, { name: 'Echo pending' });
    await requestApproval(org, pending.useCaseId);
    return org;
  }
  const ids = (r: { body: { data: Array<{ useCaseId: string }> } }) => r.body.data.map((u) => u.useCaseId);

  it('lists everything by name, to anyone who can read the register', async () => {
    const org = await several();
    for (const who of ['admin', 'ceo', 'cfo', 'cto', 'compliance', 'owner']) {
      const r = await org.as(who).get('/api/v1/use-cases');
      expect(ids(r), who).toEqual(['alpha-idea', 'bravo-assessed', 'charlie-live', 'delta-in-use', 'echo-pending']);
      expect(r.body.meta).toEqual({ count: 5, total: 5 });
    }
  });

  it('filters by state, business unit, kind, risk, provider, owner, approval, flags and review', async () => {
    const org = await several();
    const list = async (q: string) => ids(await org.as('ceo').get(`/api/v1/use-cases?${q}`));
    expect(await list('state=live')).toEqual(['charlie-live', 'delta-in-use']);
    expect(await list('state=assessed')).toEqual(['bravo-assessed', 'echo-pending']);
    expect(await list('businessUnitId=operations')).toEqual(['bravo-assessed']);
    expect(await list('type=public_tool')).toEqual(['delta-in-use']);
    expect(await list('risk=high')).toEqual(['bravo-assessed']);
    expect(await list('provider=MICROSOFT')).toEqual(['alpha-idea', 'charlie-live']);
    expect(await list('owner=Other-Owner@example.org')).toEqual(['bravo-assessed']);
    expect(await list('approval=approved')).toEqual(['charlie-live']);
    expect(await list('approval=pending')).toEqual(['echo-pending']);
    expect(await list('approval=none')).toEqual(['alpha-idea', 'bravo-assessed', 'delta-in-use']);
    expect(await list('flagged=true')).toEqual(['delta-in-use']);
    expect(await list('reviewDue=true')).toEqual([]);
    expect(await list('state=live&provider=microsoft')).toEqual(['charlie-live']);
    refused(await org.as('ceo').get('/api/v1/use-cases?state=dormant'), 422, 'validation_failed');
  });

  it('searches id, name, provider, product and owner name without regard to case', async () => {
    const org = await several();
    const search = async (s: string) => ids(await org.as('ceo').get(`/api/v1/use-cases?search=${encodeURIComponent(s)}`));
    expect(await search('CHARLIE')).toEqual(['charlie-live']);
    expect(await search('copilot')).toEqual(['alpha-idea']);
    expect(await search('chat ex')).toEqual(['delta-in-use']);
    expect(await search('otto')).toEqual(['bravo-assessed']);
    expect(await search('-in-use')).toEqual(['delta-in-use']);
    expect(await search('no such thing')).toEqual([]);
    // A search is text, never a pattern.
    expect(await search('.*')).toEqual([]);
  });

  it('pages through the list', async () => {
    const org = await several();
    const first = await org.as('ceo').get('/api/v1/use-cases?limit=2');
    expect(ids(first)).toEqual(['alpha-idea', 'bravo-assessed']);
    expect(first.body.meta).toMatchObject({ count: 2, total: 5 });
    const second = await org.as('ceo').get(`/api/v1/use-cases?limit=2&cursor=${first.body.meta.nextCursor}`);
    expect(ids(second)).toEqual(['charlie-live', 'delta-in-use']);
    const third = await org.as('ceo').get(`/api/v1/use-cases?limit=2&cursor=${second.body.meta.nextCursor}`);
    expect(ids(third)).toEqual(['echo-pending']);
    expect(third.body.meta.nextCursor).toBeUndefined();
    refused(await org.as('ceo').get('/api/v1/use-cases?limit=0'), 422, 'validation_failed');
    refused(await org.as('ceo').get('/api/v1/use-cases?limit=201'), 422, 'validation_failed');
    // A cursor that is not one of ours starts from the beginning rather than failing or skipping ahead.
    expect(ids(await org.as('ceo').get('/api/v1/use-cases?limit=2&cursor=not-a-cursor'))).toEqual(['alpha-idea', 'bravo-assessed']);
  });

  it('shows one use case in full, and 404 for one that is not there', async () => {
    const org = await several();
    const d = await detail(org, 'charlie-live', 'ceo');
    expect(d).toMatchObject({ useCaseId: 'charlie-live', state: 'live', approval: 'approved', approvalCurrent: true, flags: [] });
    refused(await org.as('ceo').get(pathOf('zulu')), 404, 'not_found');
    refused(await org.as('ceo').get(pathOf('zulu', '/card')), 404, 'not_found');
  });

  it('marks an approval as out of date once the card changes', async () => {
    const org = await organisation();
    const u = await approved(org);
    expect(u).toMatchObject({ state: 'approved', approval: 'approved', approvalCurrent: true });
    const changed = ok(await org.as('owner').put(pathOf(u.useCaseId), { card: card({ purpose: 'Now also drafts leave plans.' }), expectedRevision: u.revision }));
    expect(changed).toMatchObject({ state: 'approved', approval: 'approved', approvalCurrent: false });
    // Putting the approved text back makes the approval current again: it is the card that was approved.
    const restored = ok(await org.as('owner').put(pathOf(u.useCaseId), { card: card(), expectedRevision: changed.revision }));
    expect(restored).toMatchObject({ approvalCurrent: true, cardHash: u.cardHash });
  });
});
