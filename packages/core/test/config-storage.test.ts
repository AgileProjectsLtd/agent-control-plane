// SPDX-License-Identifier: Apache-2.0
// How settings and cards are kept: numbered revisions that never change, one pointer to the revisions in effect,
// and content that is checked against its recorded hash before anything relies on it.
import { describe, expect, it } from 'vitest';
import { toMarkdown, validateMarkdown } from '@acp/config';
import { ConditionFailedError, StoreUnavailableError } from '../src/errors';
import { createLocalContext, type LocalContext } from '../src/local-context';
import { listAudit } from '../src/services/audit';
import * as config from '../src/services/config';
import { errorOf, testClock } from './workspace-fixtures';
import { beforeNext, failNext } from './domain-fixtures';

const organisation = (name = 'Wattlebrook Veterinary Group', units = [{ id: 'whole-organisation', name: 'Whole organisation' }]) =>
  toMarkdown({ kind: 'Organisation', schemaVersion: 1, name, currency: 'AUD', businessUnits: units }, 'Organisation details.\n');
const budgets = (organisationLimit = 0) => toMarkdown({ kind: 'Budgets', schemaVersion: 1, organisationMonthlyLimitMicros: organisationLimit, defaultUseCaseMonthlyLimitMicros: 0 }, 'Monthly limits.\n');
const rules = (list: Array<{ id: string; enabled: boolean }> = []) => toMarkdown({ kind: 'Rules', schemaVersion: 1, rules: list }, 'Which rules are on.\n');
const cardMarkdown = (id = 'rostering-assistant', businessUnitId = 'whole-organisation') =>
  toMarkdown({ kind: 'UseCaseCard', schemaVersion: 1, id, name: 'Rostering assistant', type: 'assistant', provider: 'Example Provider', businessUnitId, risk: 'low', purpose: 'Drafts the weekly roster.', dataCategories: ['internal'] }, '');
const scenario = () =>
  toMarkdown({ kind: 'ScenarioProfile', schemaVersion: 1, id: 'rostering-assistant', useCaseId: 'rostering-assistant', seed: 7, months: 6, usesPerMonth: [10, 20], activeUsers: [1, 5], monthlyCostMicros: [0, 1_000_000] }, '');

const DEFAULTS = [
  { docId: 'organisation', markdown: organisation() },
  { docId: 'budgets', markdown: budgets() },
  { docId: 'rules', markdown: rules() },
];

const fresh = (): LocalContext => createLocalContext({ clock: testClock() });
async function seeded(): Promise<LocalContext> {
  const ctx = fresh();
  await config.seedDefaults(ctx, DEFAULTS, 'founder');
  return ctx;
}
const manifestRevision = async (ctx: LocalContext) => (await config.getManifest(ctx))!.revision;
const auditOf = async (ctx: LocalContext) => (await listAudit(ctx, { from: '2026-12-02', to: '2026-12-02', limit: 200 })).items;
const isManifestWrite = ([ops]: unknown[]) => Array.isArray(ops) && ops.some((o: { item?: { pk?: string } }) => o.item?.pk === 'MANIFEST');

describe('revisions', () => {
  it('only valid documents of the expected kind are stored', async () => {
    const ctx = await seeded();
    const notADocument = await errorOf(config.uploadRevision(ctx, '# no front matter', 'admin'));
    expect(notADocument).toMatchObject({ code: 'validation_failed', status: 422, message: 'some details are not valid' });
    expect((notADocument.details as { issues: unknown[] }).issues.length).toBeGreaterThan(0);
    const unknownField = await errorOf(config.uploadRevision(ctx, toMarkdown({ kind: 'Budgets', schemaVersion: 1, organisationMonthlyLimitMicros: 0, defaultUseCaseMonthlyLimitMicros: 0, dailyLimit: 5 }, ''), 'admin'));
    expect(unknownField.details).toMatchObject({ issues: [{ path: '/', message: 'unknown field "dailyLimit"', severity: 'error' }] });
    expect(await errorOf(config.uploadRevision(ctx, budgets(5), 'admin', { expectedDocId: 'rules' }))).toMatchObject({ code: 'validation_failed', message: 'document id budgets does not match rules' });
    expect(await errorOf(config.uploadRevision(ctx, scenario(), 'admin'))).toMatchObject({ code: 'validation_failed', message: 'scenario profiles belong to demo content files, not to a workspace' });
    // Nothing was written by any of them.
    expect(ctx.store.dump().config!.filter((i) => String(i.sk).startsWith('REV#') && i.pk !== 'MANIFEST')).toHaveLength(3);
    expect(ctx.blobs.objects.size).toBe(3);
  });

  it('are numbered from 1, kept word for word and take effect only when the manifest names them', async () => {
    const ctx = await seeded();
    const md = budgets(5_000_000);
    const { meta, doc } = await config.uploadRevision(ctx, md, 'cfo');
    expect(meta).toEqual({ docId: 'budgets', kind: 'Budgets', schemaVersion: 1, revision: 2, hash: doc.hash, author: 'cfo', createdAt: '2026-12-02T10:00:00.000Z', status: 'draft', sizeBytes: doc.sizeBytes });
    expect(meta.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(meta.hash).toBe(validateMarkdown(md).document!.hash);
    // Stored, but not in effect.
    expect((await config.loadActiveConfig(ctx)).budgets.organisationMonthlyLimitMicros).toBe(0);
    expect((await config.getManifest(ctx))!.documents.budgets).toMatchObject({ revision: 1 });
    const loaded = await config.loadRevision(ctx, 'budgets', 2, meta.hash);
    expect(loaded.markdown).toBe(md);
    expect(loaded.meta).toEqual(meta);
    expect(loaded.doc.data).toMatchObject({ kind: 'Budgets', organisationMonthlyLimitMicros: 5_000_000 });
    // The first revision is still there, unchanged.
    expect((await config.loadRevision(ctx, 'budgets', 1)).markdown).toBe(budgets());
    await config.activate(ctx, [{ docId: 'budgets', revision: 2 }], await manifestRevision(ctx), 'cfo');
    expect((await config.loadActiveConfig(ctx)).budgets.organisationMonthlyLimitMicros).toBe(5_000_000);
    expect((await config.loadRevision(ctx, 'budgets', 1)).markdown).toBe(budgets());
  });

  it('saving the same text again makes a new revision; an earlier one is never overwritten', async () => {
    const ctx = await seeded();
    const a = await config.uploadRevision(ctx, budgets(1), 'cfo');
    const b = await config.uploadRevision(ctx, budgets(1), 'cfo');
    expect([a.meta.revision, b.meta.revision]).toEqual([2, 3]);
    expect(a.meta.hash).toBe(b.meta.hash);
    const keys = [...ctx.blobs.objects.keys()].filter((k) => k.startsWith('config/budgets/')).sort();
    expect(keys).toEqual([`config/budgets/0000000001-${(await config.loadRevision(ctx, 'budgets', 1)).meta.hash}.md`, `config/budgets/0000000002-${a.meta.hash}.md`, `config/budgets/0000000003-${a.meta.hash}.md`]);
    // The stores themselves refuse to replace what is there.
    await expect(ctx.blobs.putImmutable(keys[1]!, budgets(2))).rejects.toThrow('refusing to overwrite immutable object');
    const rev = (await ctx.store.get('config', 'DOC#budgets', 'REV#0000000002'))!;
    await expect(ctx.store.transact([{ type: 'put', table: 'config', item: { ...rev, author: 'someone-else' }, condition: { op: 'notExists' } }])).rejects.toBeInstanceOf(ConditionFailedError);
    expect((await config.loadRevision(ctx, 'budgets', 2)).meta.author).toBe('cfo');
  });

  it('two people saving at once get consecutive numbers', async () => {
    const ctx = await seeded();
    let inner: number | undefined;
    beforeNext(ctx.store, 'transact', async () => {
      inner = (await config.uploadRevision(ctx, budgets(1), 'first')).meta.revision;
    });
    const outer = await config.uploadRevision(ctx, budgets(2), 'second');
    expect([inner, outer.meta.revision]).toEqual([2, 3]);
    expect((await config.loadRevision(ctx, 'budgets', 2)).meta.author).toBe('first');
    expect((await config.loadRevision(ctx, 'budgets', 3)).markdown).toBe(budgets(2));
  });

  it('gives up after repeated contention with an error that can be retried', async () => {
    const ctx = await seeded();
    const injected = failNext(ctx.store, 'transact', 5);
    expect(await errorOf(config.uploadRevision(ctx, budgets(9), 'admin'))).toMatchObject({ code: 'conflict', status: 409, retryable: true, message: 'saved at the same time as another change; try again' });
    expect(injected.injected).toBe(5);
    expect(await ctx.store.get('config', 'DOC#budgets', 'REV#0000000002')).toBeUndefined();
    expect((await ctx.store.get('config', 'DOC#budgets', 'HEAD'))!.latestRevision).toBe(1);
  });
});

describe('verification', () => {
  it('fails closed on a missing revision, a hash that is not the one expected, missing content and changed content', async () => {
    const ctx = await seeded();
    expect(await errorOf(config.loadRevision(ctx, 'budgets', 99))).toMatchObject({ code: 'not_found', status: 404, message: 'revision budgets@99 not found' });
    expect(await errorOf(config.loadRevision(ctx, 'budgets', 1, 'f'.repeat(64)))).toMatchObject({ code: 'config_invalid', status: 503, message: 'hash mismatch for budgets@1' });

    // Content that no longer matches the hash recorded for it (a hash nothing has cached).
    const meta = (await ctx.store.get('config', 'DOC#budgets', 'REV#0000000001'))!;
    await ctx.store.put('config', { ...meta, sk: 'REV#0000000009', revision: 9, hash: 'a'.repeat(64), blobKey: 'config/budgets/tampered.md' });
    await ctx.blobs.putImmutable('config/budgets/tampered.md', budgets(123_456));
    expect(await errorOf(config.loadRevision(ctx, 'budgets', 9))).toMatchObject({ code: 'config_invalid', status: 503, message: 'stored document budgets@9 failed verification' });
    // Content that is no longer a valid document at all.
    await ctx.store.put('config', { ...meta, sk: 'REV#0000000010', revision: 10, hash: 'b'.repeat(64), blobKey: 'config/budgets/garbled.md' });
    await ctx.blobs.putImmutable('config/budgets/garbled.md', 'not a document');
    expect(await errorOf(config.loadRevision(ctx, 'budgets', 10))).toMatchObject({ code: 'config_invalid', message: 'stored document budgets@10 failed verification' });

    ctx.blobs.objects.delete(meta.blobKey as string);
    expect(await errorOf(config.loadRevision(ctx, 'budgets', 1))).toMatchObject({ code: 'config_unavailable', message: 'content missing for budgets@1' });
  });

  it('the settings in effect are refused when the manifest names content that does not verify', async () => {
    const ctx = await seeded();
    const active = (await ctx.store.get('config', 'MANIFEST', 'ACTIVE'))!;
    const meta = (await ctx.store.get('config', 'DOC#budgets', 'REV#0000000001'))!;
    // The manifest points at a revision whose stored text is not what its hash says.
    await ctx.store.put('config', { ...meta, sk: 'REV#0000000002', revision: 2, hash: 'c'.repeat(64), blobKey: 'config/budgets/swapped.md' });
    await ctx.blobs.putImmutable('config/budgets/swapped.md', budgets(999_000_000));
    await ctx.store.put('config', { ...active, documents: { ...(active.documents as object), budgets: { revision: 2, hash: 'c'.repeat(64), kind: 'Budgets', schemaVersion: 1 } } });
    expect(await errorOf(config.loadActiveConfig(ctx))).toMatchObject({ code: 'config_invalid', status: 503, message: 'stored document budgets@2 failed verification' });
    // The manifest's hash differs from the one recorded for the revision.
    await ctx.store.put('config', { ...active, documents: { ...(active.documents as object), budgets: { revision: 1, hash: 'd'.repeat(64), kind: 'Budgets', schemaVersion: 1 } } });
    expect(await errorOf(config.loadActiveConfig(ctx))).toMatchObject({ code: 'config_invalid', message: 'hash mismatch for budgets@1' });
    // The manifest names a revision that does not exist.
    await ctx.store.put('config', { ...active, documents: { ...(active.documents as object), budgets: { revision: 7, hash: 'e'.repeat(64), kind: 'Budgets', schemaVersion: 1 } } });
    expect(await errorOf(config.loadActiveConfig(ctx))).toMatchObject({ code: 'not_found' });
  });

  it('a workspace without settings, an unreachable store and unreadable content are all "unavailable"; other errors are not hidden', async () => {
    const empty = fresh();
    expect(await errorOf(config.loadActiveConfig(empty))).toMatchObject({ code: 'config_unavailable', status: 503, message: 'this workspace has no settings yet' });
    empty.store.unavailable = true;
    expect(await errorOf(config.loadActiveConfig(empty))).toMatchObject({ code: 'config_unavailable', message: 'settings store unavailable' });
    expect(await errorOf(config.getManifest(empty))).toBeInstanceOf(StoreUnavailableError);

    const lacking = await seeded();
    const active = (await lacking.store.get('config', 'MANIFEST', 'ACTIVE'))!;
    const { rules: _rules, ...rest } = active.documents as Record<string, unknown>;
    await lacking.store.put('config', { ...active, documents: rest });
    expect(await errorOf(config.loadActiveConfig(lacking))).toMatchObject({ code: 'config_unavailable', message: 'workspace settings lack rules' });

    const unreadable = await seeded();
    const current = (await unreadable.store.get('config', 'MANIFEST', 'ACTIVE'))!;
    const meta = (await unreadable.store.get('config', 'DOC#budgets', 'REV#0000000001'))!;
    await unreadable.store.put('config', { ...meta, sk: 'REV#0000000002', revision: 2, hash: '9'.repeat(64) });
    await unreadable.store.put('config', { ...current, documents: { ...(current.documents as object), budgets: { revision: 2, hash: '9'.repeat(64), kind: 'Budgets', schemaVersion: 1 } } });
    unreadable.blobs.get = async () => {
      throw new Error('blob store down');
    };
    expect(await errorOf(config.loadActiveConfig(unreadable))).toMatchObject({ code: 'config_unavailable', message: 'settings could not be verified' });

    const broken = await seeded();
    const boom = new Error('boom');
    broken.store.get = async () => {
      throw boom;
    };
    expect(await errorOf(config.loadActiveConfig(broken))).toBe(boom);
  });

  it('verifies the text of a revision against its hash every time it is read, even once it has been parsed', async () => {
    const ctx = await seeded();
    const first = await config.loadRevision(ctx, 'rules', 1);
    expect(validateMarkdown(first.markdown).document!.hash).toBe(first.meta.hash);
    // The stored text is swapped for another valid document after the first read.
    const get = ctx.blobs.get.bind(ctx.blobs);
    ctx.blobs.get = async (key) => `${(await get(key)) ?? ''}\nA line added afterwards.\n`;
    expect(await errorOf(config.loadRevision(ctx, 'rules', 1))).toMatchObject({ code: 'config_invalid' });
  });

  it('gives the settings in effect as typed documents', async () => {
    const ctx = await seeded();
    const c = await config.loadActiveConfig(ctx);
    expect(c.revision).toBe(1);
    expect(c.manifest).toMatchObject({ revision: 1, activatedBy: 'founder', activatedAt: '2026-12-02T10:00:00.000Z' });
    expect([...c.documents.keys()].sort()).toEqual(['budgets', 'organisation', 'rules']);
    expect(c.organisation).toEqual({ kind: 'Organisation', schemaVersion: 1, name: 'Wattlebrook Veterinary Group', currency: 'AUD', businessUnits: [{ id: 'whole-organisation', name: 'Whole organisation' }] });
    expect(c.budgets).toEqual({ kind: 'Budgets', schemaVersion: 1, organisationMonthlyLimitMicros: 0, defaultUseCaseMonthlyLimitMicros: 0 });
    expect(c.rules).toEqual({ kind: 'Rules', schemaVersion: 1, rules: [] });
    for (const [docId, ref] of Object.entries(c.manifest.documents)) expect(ref.hash, docId).toBe(c.documents.get(docId)!.hash);
  });
});

describe('putting revisions into effect', () => {
  it('checks the settings as they would be, and refuses cards', async () => {
    const ctx = await seeded();
    const card = await config.uploadRevision(ctx, cardMarkdown(), 'cto');
    expect(card.meta).toMatchObject({ docId: 'use-case-card.rostering-assistant', kind: 'UseCaseCard', revision: 1 });
    const report = await config.validateCandidates(ctx, [{ docId: card.meta.docId, revision: 1 }]);
    expect(report).toEqual({ valid: false, issues: [{ path: 'use-case-card.rostering-assistant', message: 'use-case cards are saved as use cases, not as settings', severity: 'error' }] });
    const rev = await manifestRevision(ctx);
    const e = await errorOf(config.activate(ctx, [{ docId: card.meta.docId, revision: 1 }], rev, 'admin'));
    expect(e).toMatchObject({ code: 'validation_failed', status: 422, message: 'use-case cards are saved as use cases, not as settings' });
    expect(await errorOf(config.validateCandidates(ctx, [{ docId: 'budgets', revision: 42 }]))).toMatchObject({ code: 'not_found', message: 'revision budgets@42 not found' });
    expect(await manifestRevision(ctx)).toBe(rev);
    expect(await config.validateCandidates(ctx, [])).toEqual({ valid: true, issues: [] });
  });

  it('refuses settings that would leave a registered card pointing at nothing', async () => {
    const ctx = await seeded();
    const card = await config.uploadRevision(ctx, cardMarkdown('rostering-assistant', 'whole-organisation'), 'cto');
    const item = { pk: 'USECASE#rostering-assistant', sk: 'META', gsi1pk: 'USECASES', gsi1sk: 'rostering-assistant', useCaseId: 'rostering-assistant', state: 'live', cardRevision: 1, cardHash: card.meta.hash };
    await ctx.store.put('registry', item);
    const renamed = await config.uploadRevision(ctx, organisation('Wattlebrook Veterinary Group', [{ id: 'operations', name: 'Operations' }]), 'admin');
    const rev = await manifestRevision(ctx);
    const e = await errorOf(config.activate(ctx, [{ docId: 'organisation', revision: renamed.meta.revision }], rev, 'admin'));
    expect(e).toMatchObject({ code: 'validation_failed', message: 'unknown business unit "whole-organisation"' });
    expect(e.details).toEqual({ issues: [{ path: 'use-case-card.rostering-assistant/businessUnitId', message: 'unknown business unit "whole-organisation"', severity: 'error' }] });
    expect((await config.loadActiveConfig(ctx)).organisation.businessUnits.map((b) => b.id)).toEqual(['whole-organisation']);
    // A retired use case no longer holds a business unit in place.
    await ctx.store.put('registry', { ...item, state: 'retired' });
    expect((await config.activate(ctx, [{ docId: 'organisation', revision: renamed.meta.revision }], rev, 'admin')).revision).toBe(rev + 1);
  });

  it('replaces the manifest only from the revision the caller saw, and records each change', async () => {
    const ctx = await seeded();
    const rev = await manifestRevision(ctx);
    const before = (await config.getManifest(ctx))!.documents.budgets!.hash;
    const next = (await config.uploadRevision(ctx, budgets(79), 'cfo')).meta;
    const stale = await errorOf(config.activate(ctx, [{ docId: 'budgets', revision: next.revision }], rev - 1, 'cfo'));
    expect(stale).toMatchObject({ code: 'conflict', status: 409, message: 'settings were changed by someone else; reload and try again', details: { currentRevision: rev } });
    failNext(ctx.store, 'transact', 1);
    expect(await errorOf(config.activate(ctx, [{ docId: 'budgets', revision: next.revision }], rev, 'cfo'))).toMatchObject({ code: 'conflict', message: 'settings were changed by someone else; reload and try again' });
    expect(await manifestRevision(ctx)).toBe(rev);
    expect((await auditOf(ctx)).filter((e) => e.reason !== 'first set-up')).toEqual([]);

    const m = await config.activate(ctx, [{ docId: 'budgets', revision: next.revision }], rev, 'cfo', { reason: 'new year', requestId: 'req-1' });
    expect(m).toMatchObject({ revision: rev + 1, activatedBy: 'cfo', activatedAt: '2026-12-02T10:00:00.000Z', documents: { budgets: { revision: 2, hash: next.hash, kind: 'Budgets', schemaVersion: 1 }, organisation: { revision: 1 }, rules: { revision: 1 } } });
    expect(await config.getManifest(ctx)).toEqual(m);
    // Every manifest is kept, with what it changed.
    expect(await ctx.store.get('config', 'MANIFEST', `REV#${String(rev + 1).padStart(10, '0')}`)).toMatchObject({ revision: rev + 1, changes: [{ docId: 'budgets', beforeHash: before, afterHash: next.hash }] });
    expect(await ctx.store.get('config', 'MANIFEST', `REV#${String(rev).padStart(10, '0')}`)).toMatchObject({ revision: rev, activatedBy: 'founder' });
    const [event] = (await auditOf(ctx)).filter((e) => e.reason === 'new year');
    expect(event).toMatchObject({ actor: { type: 'human', id: 'cfo' }, action: 'settings.budgets.change', target: { type: 'settings', id: 'budgets' }, outcome: 'success', beforeHash: before, afterHash: next.hash, requestId: 'req-1', details: { revision: 2 } });
  });
});

describe('saving one settings document', () => {
  it('stores it and puts it into effect in one step', async () => {
    const ctx = await seeded();
    expect(await config.putDocument(ctx, 'budgets', budgets(10), 1, 'cfo', { requestId: 'req-2' })).toBe(2);
    expect((await config.loadActiveConfig(ctx)).budgets.organisationMonthlyLimitMicros).toBe(10);
    expect((await config.getManifest(ctx))!.documents.budgets!.revision).toBe(2);
    expect((await auditOf(ctx)).filter((e) => e.requestId === 'req-2')).toMatchObject([{ action: 'settings.budgets.change', actor: { id: 'cfo' }, details: { revision: 2 } }]);
    // Without an expected revision the save is not checked against what the editor saw.
    expect(await config.putDocument(ctx, 'budgets', budgets(11), undefined, 'cfo')).toBe(3);
  });

  it('refuses a save that started from an older revision, before storing anything', async () => {
    const ctx = await seeded();
    await config.putDocument(ctx, 'budgets', budgets(10), 1, 'cfo');
    const e = await errorOf(config.putDocument(ctx, 'budgets', budgets(20), 1, 'someone-else'));
    expect(e).toMatchObject({ code: 'conflict', status: 409, message: 'this was changed by someone else; reload and try again', details: { currentRevision: 2 } });
    expect(await errorOf(config.putDocument(ctx, 'budgets', budgets(20), 3, 'someone-else'))).toMatchObject({ code: 'conflict', details: { currentRevision: 2 } });
    expect(await ctx.store.get('config', 'DOC#budgets', 'REV#0000000003')).toBeUndefined();
    expect((await config.loadActiveConfig(ctx)).budgets.organisationMonthlyLimitMicros).toBe(10);
  });

  it('refuses when someone else changes the same document while it is being saved', async () => {
    const ctx = await seeded();
    beforeNext(ctx.store, 'transact', async () => {
      await config.putDocument(ctx, 'budgets', budgets(10), 1, 'first');
    });
    const e = await errorOf(config.putDocument(ctx, 'budgets', budgets(20), 1, 'second'));
    expect(e).toMatchObject({ code: 'conflict', status: 409, message: 'this was changed by someone else; reload and try again' });
    expect((await config.loadActiveConfig(ctx)).budgets.organisationMonthlyLimitMicros).toBe(10);
    expect((await config.getManifest(ctx))!.documents.budgets!.revision).toBe(2);
    expect((await auditOf(ctx)).filter((a) => a.action === 'settings.budgets.change' && a.reason !== 'first set-up').map((a) => a.actor.id)).toEqual(['first']);
  });

  it('a change to a different document at the same time is not a conflict', async () => {
    const ctx = await seeded();
    let done = false;
    const original = ctx.store.transact.bind(ctx.store);
    ctx.store.transact = async (ops) => {
      // Just before this save replaces the manifest, someone else saves the rules.
      if (!done && isManifestWrite([ops])) {
        done = true;
        await config.putDocument(ctx, 'rules', rules([{ id: 'approval_before_live', enabled: false }]), 1, 'compliance');
      }
      return original(ops);
    };
    expect(await config.putDocument(ctx, 'budgets', budgets(10), 1, 'cfo')).toBe(2);
    const active = await config.loadActiveConfig(ctx);
    expect(active.revision).toBe(3);
    expect(active.budgets.organisationMonthlyLimitMicros).toBe(10);
    expect(active.rules.rules).toEqual([{ id: 'approval_before_live', enabled: false }]);
  });

  it('gives up when the manifest keeps changing underneath it', async () => {
    const ctx = await seeded();
    const injected = failNext(ctx.store, 'transact', 10, isManifestWrite);
    expect(await errorOf(config.putDocument(ctx, 'budgets', budgets(10), 1, 'cfo'))).toMatchObject({ code: 'conflict', message: 'settings were changed by someone else; reload and try again' });
    expect(injected.injected).toBe(4);
    expect((await config.loadActiveConfig(ctx)).budgets.organisationMonthlyLimitMicros).toBe(0);
  });

  it('refuses a document of another kind, or one that is not valid', async () => {
    const ctx = await seeded();
    expect(await errorOf(config.putDocument(ctx, 'budgets', rules(), 1, 'cfo'))).toMatchObject({ code: 'validation_failed', message: 'document id rules does not match budgets' });
    expect(await errorOf(config.putDocument(ctx, 'budgets', 'nothing', 1, 'cfo'))).toMatchObject({ code: 'validation_failed', message: 'some details are not valid' });
    expect(await manifestRevision(ctx)).toBe(1);
  });
});

describe('first set-up and export', () => {
  it('seeds a workspace once; doing it again changes nothing', async () => {
    const ctx = fresh();
    expect(await config.exportActive(ctx)).toEqual([]);
    expect(await config.seedDefaults(ctx, DEFAULTS, 'founder')).toEqual({ seeded: ['organisation', 'budgets', 'rules'], skipped: [] });
    const manifest = await config.getManifest(ctx);
    expect(manifest).toMatchObject({ revision: 1, activatedBy: 'founder' });
    const events = await auditOf(ctx);
    expect(events.map((e) => [e.action, e.reason, e.actor.id, e.beforeHash]).sort()).toEqual([
      ['settings.budgets.change', 'first set-up', 'founder', undefined],
      ['settings.organisation.change', 'first set-up', 'founder', undefined],
      ['settings.rules.change', 'first set-up', 'founder', undefined],
    ]);
    const writes = ctx.store.dump().config!.length;

    expect(await config.seedDefaults(ctx, DEFAULTS, 'founder')).toEqual({ seeded: [], skipped: ['organisation', 'budgets', 'rules'] });
    // Different defaults do not replace settings that already exist.
    expect(await config.seedDefaults(ctx, [{ docId: 'organisation', markdown: organisation('Another Name') }, { docId: 'budgets', markdown: budgets(5) }, { docId: 'rules', markdown: rules() }])).toEqual({ seeded: [], skipped: ['organisation', 'budgets', 'rules'] });
    expect(await config.getManifest(ctx)).toEqual(manifest);
    expect(ctx.store.dump().config!).toHaveLength(writes);
    expect(await auditOf(ctx)).toHaveLength(3);
    expect((await config.loadActiveConfig(ctx)).organisation.name).toBe('Wattlebrook Veterinary Group');
  });

  it('picks up where an interrupted set-up stopped, and names the system when nobody did it', async () => {
    const ctx = fresh();
    // An earlier attempt stored one document and then stopped.
    await config.uploadRevision(ctx, organisation(), 'system', { expectedDocId: 'organisation' });
    expect(await config.seedDefaults(ctx, DEFAULTS)).toEqual({ seeded: ['organisation', 'budgets', 'rules'], skipped: [] });
    expect((await config.getManifest(ctx))!.documents.organisation!.revision).toBe(1);
    expect(await ctx.store.get('config', 'DOC#organisation', 'REV#0000000002')).toBeUndefined();
    expect((await auditOf(ctx)).map((e) => e.actor)).toEqual([{ type: 'system', id: 'system' }, { type: 'system', id: 'system' }, { type: 'system', id: 'system' }]);
  });

  it('refuses defaults that are not valid or not complete, and seeds nothing', async () => {
    const ctx = fresh();
    expect(await errorOf(config.seedDefaults(ctx, [{ docId: 'budgets', markdown: 'not a document' }]))).toMatchObject({ code: 'validation_failed', message: 'default budgets is invalid' });
    expect(await errorOf(config.seedDefaults(ctx, DEFAULTS.slice(0, 2)))).toMatchObject({ code: 'validation_failed', message: 'required document "rules" is missing' });
    expect(await errorOf(config.seedDefaults(ctx, [{ docId: 'budgets', markdown: rules() }]))).toMatchObject({ code: 'validation_failed', message: 'document id rules does not match budgets' });
    expect(await config.getManifest(ctx)).toBeUndefined();
    expect(await auditOf(ctx)).toEqual([]);
  });

  it('exports the documents in effect, by id, word for word', async () => {
    const ctx = await seeded();
    await config.putDocument(ctx, 'budgets', budgets(42), 1, 'cfo');
    const docs = await config.exportActive(ctx);
    expect(docs.map((d) => [d.docId, d.revision])).toEqual([['budgets', 2], ['organisation', 1], ['rules', 1]]);
    expect(docs.map((d) => d.markdown)).toEqual([budgets(42), organisation(), rules()]);
    for (const d of docs) expect(d.hash, d.docId).toBe(validateMarkdown(d.markdown).document!.hash);
  });
});
