// SPDX-License-Identifier: Apache-2.0
// Direct tests of the configuration store: revisions, verification, activation, seeding and export.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadConfigDirectory } from '@acp/config';
import { DEFAULTS_DIR } from '../../../scripts/local/harness';
import { createLocalContext } from '../src/local-context';
import * as configService from '../src/services/config';
import * as lifecycleService from '../src/services/lifecycle';
import { activeMarkdown, agentCardMarkdown, errorOf, failNext, registerAgent, setup } from './service-fixtures';

const defaultDoc = (file: string) => readFileSync(join(DEFAULTS_DIR, file), 'utf8');

async function manifestRevision(h: Awaited<ReturnType<typeof setup>>) {
  return (await configService.getManifest(h.ctx))!.revision;
}

describe('config: revisions', () => {
  it('validates uploads', async () => {
    const h = await setup();
    expect(await errorOf(configService.uploadRevision(h.ctx, '# no front matter', 'admin'))).toMatchObject({ code: 'validation_failed', message: 'document failed validation' });
    expect(await errorOf(configService.uploadRevision(h.ctx, defaultDoc('budgets.md'), 'admin', { expectedDocId: 'models' }))).toMatchObject({ message: 'document id budgets does not match models' });
    expect(await errorOf(configService.uploadRevision(h.ctx, agentCardMarkdown(), 'admin'))).toMatchObject({ message: 'Agent Cards are managed through the agent registry API' });
  });

  it('stores immutable numbered revisions and reports their status', async () => {
    const h = await setup();
    const before = await configService.listRevisions(h.ctx, 'budgets');
    expect(before.map((r) => [r.revision, r.status])).toEqual([[1, 'active']]);
    const md = defaultDoc('budgets.md').replace('dailyAlertThresholdPercent: 80', 'dailyAlertThresholdPercent: 70');
    const { meta } = await configService.uploadRevision(h.ctx, md, 'cfo');
    expect(meta).toMatchObject({ docId: 'budgets', kind: 'Budgets', revision: 2, status: 'draft', author: 'cfo' });
    expect((await configService.listRevisions(h.ctx, 'budgets')).map((r) => [r.revision, r.status])).toEqual([[2, 'draft'], [1, 'active']]);
    await configService.activate(h.ctx, [{ docId: 'budgets', revision: 2 }], await manifestRevision(h), 'cfo');
    expect((await configService.listRevisions(h.ctx, 'budgets')).map((r) => [r.revision, r.status])).toEqual([[2, 'active'], [1, 'superseded']]);
    const loaded = await configService.loadRevision(h.ctx, 'budgets', 2, meta.hash);
    expect(loaded.markdown).toBe(md);
    expect(loaded.meta.revision).toBe(2);
  });

  it('gives up uploading after repeated contention', async () => {
    const h = await setup();
    failNext(h.ctx.store, 'transact', 5);
    expect(await errorOf(configService.uploadRevision(h.ctx, defaultDoc('budgets.md').replace('80', '81'), 'admin'))).toMatchObject({ code: 'conflict', retryable: true, message: 'concurrent revision upload; retry' });
    expect((await configService.listRevisions(h.ctx, 'budgets')).map((r) => r.revision)).toEqual([1]);
  });

  it('fails closed on missing, mismatched, absent or tampered content', async () => {
    const h = await setup();
    expect(await errorOf(configService.loadRevision(h.ctx, 'budgets', 99))).toMatchObject({ code: 'not_found', message: 'config revision budgets@99 not found' });
    expect(await errorOf(configService.loadRevision(h.ctx, 'budgets', 1, 'f'.repeat(64)))).toMatchObject({ code: 'config_invalid', status: 503 });
    const meta = (await h.ctx.store.get('config', 'DOC#budgets', 'REV#0000000001'))!;
    h.ctx.blobs.objects.delete(meta.blobKey as string);
    expect(await errorOf(configService.loadRevision(h.ctx, 'budgets', 1))).toMatchObject({ code: 'config_unavailable', message: 'content missing for budgets@1' });
    // A stored revision whose content no longer matches its recorded hash (not cached) fails verification.
    await h.ctx.store.put('config', { ...meta, sk: 'REV#0000000009', revision: 9, hash: 'a'.repeat(64), blobKey: 'config/budgets/tampered.md' });
    await h.ctx.blobs.putImmutable('config/budgets/tampered.md', defaultDoc('budgets.md').replace('80', '1'));
    expect(await errorOf(configService.loadRevision(h.ctx, 'budgets', 9))).toMatchObject({ code: 'config_invalid', message: 'stored document budgets@9 failed verification' });
  });
});

describe('config: active configuration', () => {
  it('maps storage outages and unseeded installations to config_unavailable, other errors propagate', async () => {
    const empty = createLocalContext();
    expect(await errorOf(configService.loadActiveConfig(empty))).toMatchObject({ code: 'config_unavailable', message: 'no active configuration; run installation seeding' });
    empty.store.unavailable = true;
    expect(await errorOf(configService.loadActiveConfig(empty))).toMatchObject({ code: 'config_unavailable', message: 'configuration store unavailable' });
    const h = await setup();
    const boom = new Error('boom');
    h.ctx.store.get = async () => {
      throw boom;
    };
    expect(await errorOf(configService.loadActiveConfig(h.ctx))).toBe(boom);
  });

  it('fails closed when the manifest lacks a required document or a document cannot be verified', async () => {
    const h = await setup();
    const active = (await h.ctx.store.get('config', 'MANIFEST', 'ACTIVE'))!;
    const { models: _models, ...rest } = active.documents as Record<string, unknown>;
    await h.ctx.store.put('config', { ...active, documents: rest });
    expect(await errorOf(configService.loadActiveConfig(h.ctx))).toMatchObject({ code: 'config_unavailable', message: 'active configuration lacks models' });

    const meta = (await h.ctx.store.get('config', 'DOC#budgets', 'REV#0000000001'))!;
    await h.ctx.store.put('config', { ...meta, docId: 'dashboard.extra', pk: 'DOC#dashboard.extra', hash: 'b'.repeat(64), blobKey: 'config/x.md' });
    await h.ctx.store.put('config', { ...active, documents: { ...(active.documents as object), 'dashboard.extra': { revision: 1, hash: 'b'.repeat(64), kind: 'Dashboard', schemaVersion: 1 } } });
    h.ctx.blobs.get = async () => {
      throw new Error('blob store down');
    };
    expect(await errorOf(configService.loadActiveConfig(h.ctx))).toMatchObject({ code: 'config_unavailable', message: 'configuration could not be verified' });
  });

  it('exposes typed accessors over the active documents', async () => {
    const h = await setup();
    const c = await configService.loadActiveConfig(h.ctx);
    expect(c.revision).toBe(c.manifest.revision);
    expect([...c.documents.keys()].sort()).toEqual(Object.keys(c.manifest.documents).sort());
    expect(c.organisation.kind).toBe('Organisation');
    expect(c.models.models.map((m) => m.id)).toEqual(['demo-model', 'primary-model']);
    expect(c.budgets.defaults.production.monthlyLimitMicroUsd).toBe(10_000_000);
    expect(c.roles.roles.map((r) => r.id)).toContain('agent_owner');
    expect(c.deployment.demoMode).toBe(false);
    expect(c.dashboard('cfo')).toMatchObject({ kind: 'Dashboard', id: 'cfo' });
    expect(c.dashboard('nope')).toBeUndefined();
  });
});

describe('config: validation and activation', () => {
  it('lineDiff produces a minimal line diff', () => {
    expect(configService.lineDiff('a\nb\nc', 'a\nc\nd')).toEqual([
      { op: ' ', text: 'a' },
      { op: '-', text: 'b' },
      { op: ' ', text: 'c' },
      { op: '+', text: 'd' },
    ]);
    expect(configService.lineDiff('x\ny', '')).toEqual([
      { op: '-', text: 'x' },
      { op: '-', text: 'y' },
      { op: '+', text: '' },
    ]);
    expect(configService.lineDiff('', 'z')).toEqual([
      { op: '-', text: '' },
      { op: '+', text: 'z' },
    ]);
  });

  it('reports impact per changed kind and skips retired agents', async () => {
    const h = await setup();
    await registerAgent(h);
    await registerAgent(h, 'retiree');
    await lifecycleService.retireAgent(h.ctx, 'retiree', 'cto');
    const up = async (docId: string, edit: (md: string) => string) => (await configService.uploadRevision(h.ctx, edit(await activeMarkdown(h, docId)), 'admin')).meta;
    const budgets = await up('budgets', (md) => md.replace('dailyAlertThresholdPercent: 80', 'dailyAlertThresholdPercent: 75'));
    const models = await up('models', (md) => md.replace('maxOutputTokens: 1024', 'maxOutputTokens: 1000'));
    const dash = await up('dashboard.cfo', (md) => `${md}\nEdited.\n`);
    const report = await configService.validateCandidates(h.ctx, [budgets, models, dash].map((m) => ({ docId: m.docId, revision: m.revision })));
    expect(report.valid).toBe(true);
    expect(report.impact.affectedAgents).toEqual(['invoice-review']);
    expect(report.impact.summary).toEqual([
      'Budgets change applies to all registered agents in scope',
      'ModelCatalogue change affects agents referencing catalogue entries',
      'Dashboard change',
    ]);
    expect(report.diff.find((d) => d.docId === 'budgets')!.lines.filter((l) => l.op !== ' ')).toEqual([
      { op: '-', text: 'dailyAlertThresholdPercent: 80' },
      { op: '+', text: 'dailyAlertThresholdPercent: 75' },
    ]);
  });

  it('refuses to activate Agent Cards, invalid snapshots and stale manifests', async () => {
    const h = await setup();
    await registerAgent(h);
    const card = await configService.validateCandidates(h.ctx, [{ docId: 'agent-card.invoice-review', revision: 1 }]);
    expect(card.valid).toBe(false);
    expect(card.issues[0]).toMatchObject({ path: 'agent-card.invoice-review', message: 'AgentCard documents are not activated through the configuration manifest' });
    const rev = await manifestRevision(h);
    expect(await errorOf(configService.activate(h.ctx, [{ docId: 'agent-card.invoice-review', revision: 1 }], rev, 'admin'))).toMatchObject({ code: 'validation_failed', message: 'candidate configuration is invalid' });
    // Removing a model that a registered card references makes the snapshot invalid.
    const models = (await configService.uploadRevision(h.ctx, (await activeMarkdown(h, 'models')).replace(/ {2}- id: demo-model[\s\S]*?(?= {2}- id: primary-model)/, ''), 'admin')).meta;
    expect(await errorOf(configService.activate(h.ctx, [{ docId: 'models', revision: models.revision }], rev, 'admin'))).toMatchObject({ code: 'validation_failed' });
    const budgets = (await configService.uploadRevision(h.ctx, (await activeMarkdown(h, 'budgets')).replace('80', '79'), 'admin')).meta;
    const stale = await errorOf(configService.activate(h.ctx, [{ docId: 'budgets', revision: budgets.revision }], rev - 1, 'admin'));
    expect(stale).toMatchObject({ code: 'conflict', message: `manifest revision is ${rev}, expected ${rev - 1}`, details: { currentRevision: rev } });
    failNext(h.ctx.store, 'transact', 1);
    expect(await errorOf(configService.activate(h.ctx, [{ docId: 'budgets', revision: budgets.revision }], rev, 'admin'))).toMatchObject({ message: 'configuration was activated concurrently; reload and retry' });
    const m = await configService.activate(h.ctx, [{ docId: 'budgets', revision: budgets.revision }], rev, 'cfo', { reason: 'tune alerts', requestId: 'req' });
    expect(m).toMatchObject({ revision: rev + 1, activatedBy: 'cfo' });
    expect(await h.ctx.store.get('config', 'MANIFEST', `REV#${String(rev + 1).padStart(10, '0')}`)).toMatchObject({ changes: [{ docId: 'budgets' }] });
    const auditItem = h.ctx.store.dump().audit!.find((a) => a.action === 'config.activate' && a.reason === 'tune alerts');
    expect(auditItem).toMatchObject({ actor: { type: 'human', id: 'cfo' }, requestId: 'req', configRevision: rev + 1 });
  });
});

describe('config: seeding and export', () => {
  it('seeds missing defaults once, reusing an interrupted draft, and rejects invalid defaults', async () => {
    const ctx = createLocalContext();
    expect(await configService.exportActive(ctx)).toEqual([]);
    const loaded = loadConfigDirectory(DEFAULTS_DIR);
    const sources = [...loaded.documents.values()].map((d) => ({ docId: d.docId, markdown: loaded.sources.get(d.docId)! }));
    const organisation = sources.find((x) => x.docId === 'organisation')!;
    // An earlier, interrupted seed left a draft revision of one document.
    await configService.uploadRevision(ctx, organisation.markdown, 'system', { expectedDocId: 'organisation' });
    expect(await errorOf(configService.seedDefaults(ctx, [{ docId: 'models', markdown: 'not a document' }]))).toMatchObject({ message: 'default models is invalid' });
    const r = await configService.seedDefaults(ctx, sources);
    expect(r.seeded.sort()).toEqual(sources.map((x) => x.docId).sort());
    expect(r.skipped).toEqual([]);
    expect((await configService.listRevisions(ctx, 'organisation')).map((x) => [x.revision, x.status])).toEqual([[1, 'active']]);
    const again = await configService.seedDefaults(ctx, sources);
    expect(again.seeded).toEqual([]);
    expect(again.skipped).toHaveLength(sources.length);
    expect((await configService.exportActive(ctx)).length).toBe(sources.length);
  });

  it('exports the active documents sorted by id with their markdown', async () => {
    const h = await setup();
    const docs = await configService.exportActive(h.ctx);
    const ids = docs.map((d) => d.docId);
    expect(ids).toEqual([...ids].sort((a, b) => a.localeCompare(b)));
    expect(docs.find((d) => d.docId === 'budgets')!.markdown).toBe(defaultDoc('budgets.md'));
  });

  it('maps documents to their activation permission', () => {
    expect(configService.activationPermissionFor('budgets')).toBe('config.activate.budget');
    expect(configService.activationPermissionFor('models')).toBe('config.activate.models');
    for (const docId of ['organisation', 'roles', 'deployment', 'dashboard.cfo']) expect(configService.activationPermissionFor(docId)).toBeNull();
  });
});
