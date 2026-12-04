// SPDX-License-Identifier: Apache-2.0
// Builds the immutable demo baseline by driving the REAL product services against an
// in-memory store with a fixed virtual clock: configuration seeding, register entries, 30 days
// of imported synthetic activity summaries and benefit records. The result is a dump that is
// cloned into each new workspace (copy, never shared mutable state).
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { loadConfigDirectory, validateMarkdown } from '@acp/config';
import type { AgentCardDocument, BenefitType, ScenarioProfileDocument } from '@acp/contracts';
import { tokenCostMicroUsd } from '@acp/metrics';
import {
  InMemoryBlobStore,
  InMemoryTableStore,
  benefitService,
  configService,
  importService,
  lifecycleService,
  putAll,
  registryService,
  reportingService,
  resolveHumanPrincipal,
  silentLogger,
  type Item,
  type TableName,
  type TableStore,
  type BlobStore,
} from '@acp/core';
import { between, chance, hash32, rng } from './rng';
import { workspaceContext, type Person } from './workspace';

export interface SeedPlan {
  /** The fixed fictional date every workspace's figures are as of. */
  virtualEpoch: string;
  benefits: Array<{ agentId: string; type: BenefitType; periodStart: string; periodEnd: string; quantity: number; unit: string; unitValueMicroUsd: number | null; marginPercent?: number; evidence: string; assumptions: string; attributionRef: string; state: 'claimed' | 'validated' | 'realised' | 'correction_requested'; createdBy: string; validatedBy?: string }>;
}

export interface DemoContent {
  configDocs: Array<{ docId: string; markdown: string }>;
  cards: Array<{ card: AgentCardDocument; markdown: string }>;
  profiles: ScenarioProfileDocument[];
  people: Person[];
  seed: SeedPlan;
}

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : e.name.endsWith('.md') ? [join(dir, e.name)] : [])).sort();
}

/** Loads demo content (config/demo) from disk. Lambda bundles embed the same structure as JSON. */
export function loadDemoContent(dir: string): DemoContent {
  const loaded = loadConfigDirectory(join(dir, 'config'));
  if (loaded.errors.length) throw new Error(`invalid demo config: ${JSON.stringify(loaded.errors).slice(0, 500)}`);
  const configDocs = [...loaded.documents.values()].map((d) => ({ docId: d.docId, markdown: loaded.sources.get(d.docId)! }));
  for (const f of walk(join(dir, 'scenarios'))) {
    const md = readFileSync(f, 'utf8');
    const r = validateMarkdown(md);
    if (!r.valid || !r.document) throw new Error(`invalid scenario ${f}`);
    configDocs.push({ docId: r.document.docId, markdown: md });
  }
  const cards = walk(join(dir, 'agents')).map((f) => {
    const markdown = readFileSync(f, 'utf8');
    const r = validateMarkdown(markdown);
    if (!r.valid || !r.document || r.document.kind !== 'AgentCard') throw new Error(`invalid agent card ${f}`);
    return { card: r.document.data as unknown as AgentCardDocument, markdown };
  });
  const profiles = configDocs.filter((d) => d.docId.startsWith('scenario.')).map((d) => validateMarkdown(d.markdown).document!.data as unknown as ScenarioProfileDocument);
  return {
    configDocs,
    cards,
    profiles,
    people: JSON.parse(readFileSync(join(dir, 'people.json'), 'utf8')) as Person[],
    seed: JSON.parse(readFileSync(join(dir, 'seed.json'), 'utf8')) as SeedPlan,
  };
}

export interface Baseline {
  items: Partial<Record<TableName, Item[]>>;
  blobs: Array<[string, string]>;
  virtualEpoch: string;
  content: DemoContent;
  builtAt: string;
}

const humanClaims = (userId: string, people: Person[]) => ({ sub: userId, username: userId, token_use: 'access', groups: people.find((p) => p.userId === userId)?.groups ?? [] });

/** One day's synthetic activity summary for an entry: fixed for a given profile seed and day. */
export function historyFor(profile: ScenarioProfileDocument, card: AgentCardDocument, day: string, pricing: { inputMicroUsdPerMillionTokens: number | null; outputMicroUsdPerMillionTokens: number | null }): importService.DailySummaryImport {
  const r = rng(hash32(profile.seed, 'history', day));
  const started = between(r, profile.history.runsPerDay);
  let succeeded = 0;
  let failed = 0;
  for (let i = 0; i < started; i++) {
    if (chance(r, profile.probabilities.technical)) succeeded++;
    else failed++;
  }
  let fPassed = 0;
  let bSuccess = 0;
  let reviewed = 0;
  for (let i = 0; i < succeeded; i++) {
    if (chance(r, profile.probabilities.functional)) {
      fPassed++;
      if (chance(r, profile.probabilities.business)) bSuccess++;
    }
    if (chance(r, profile.probabilities.humanReview ?? 0)) reviewed++;
  }
  const avg = (p: number[]) => (p[0]! + p[1]!) / 2;
  const calls = Math.round(started * avg(profile.modelCallsPerRun));
  const inputTokens = Math.round(calls * avg(profile.tokens.input) * (0.9 + r() * 0.2));
  const outputTokens = Math.round(calls * avg(profile.tokens.output) * (0.9 + r() * 0.2));
  const cost = tokenCostMicroUsd(inputTokens, pricing.inputMicroUsdPerMillionTokens ?? 0) + tokenCostMicroUsd(outputTokens, pricing.outputMicroUsdPerMillionTokens ?? 0);
  return {
    agentId: profile.agentId,
    businessUnitId: card.businessUnitId,
    stage: profile.stage,
    day,
    source: 'synthetic-demo',
    runs: { started, succeeded, failed, cancelled: 0, withIntervention: reviewed },
    functional: { evaluated: succeeded, passed: fPassed },
    business: { verified: succeeded, success: bSuccess },
    usage: { modelCalls: calls, inputTokens, outputTokens, costMicroUsd: cost, modelRef: profile.model.primary },
  };
}

const BASELINE_PREFIX = 'WS#baseline00000000000000#1#';

/** Builds the baseline. Deterministic content; identical for every workspace cloned from it. */
export async function buildBaseline(content: DemoContent, release: { version: string; sourceCommit: string | null }): Promise<Baseline> {
  const store = new InMemoryTableStore();
  const blobs = new InMemoryBlobStore();
  const epoch = new Date(content.seed.virtualEpoch);
  const ctx = workspaceContext({ store, blobs, log: silentLogger, prefix: BASELINE_PREFIX, virtualNow: new Date(epoch.getTime() - 31 * 86400_000), people: content.people, release });
  await configService.seedDefaults(ctx, content.configDocs, 'system');
  const config = await configService.loadActiveConfig(ctx);
  for (const { card, markdown } of content.cards) {
    await registryService.registerAgent(ctx, markdown, card.technicalOwnerUserId ?? card.businessOwnerUserId ?? 'system');
    // Entries with a business owner are in use; the others stay drafts.
    if (card.businessOwnerUserId) await lifecycleService.activateAgent(ctx, card.id, card.businessOwnerUserId);
  }
  // 30 days of imported summaries ending the day before the epoch.
  const models = new Map(config.models.models.map((m) => [m.id, m.pricing]));
  const cards = new Map(content.cards.map((c) => [c.card.id, c.card]));
  ctx.setVirtualNow(new Date(epoch.getTime() - 60_000));
  for (const profile of content.profiles) {
    const card = cards.get(profile.agentId);
    const pricing = models.get(profile.model.primary);
    if (!card || !pricing) throw new Error(`scenario ${profile.id} references an unknown agent or model`);
    for (let d = profile.history.days; d >= 1; d--) {
      const day = new Date(epoch.getTime() - d * 86400_000).toISOString().slice(0, 10);
      await importService.importDailySummary(ctx, historyFor(profile, card, day, pricing));
    }
  }
  ctx.setVirtualNow(new Date(epoch.getTime() - 2 * 3600_000));
  // Benefits (claimed / validated / realised / correction requested).
  for (const b of content.seed.benefits) {
    const rec = await benefitService.createBenefit(ctx, b.agentId, { ...b, state: undefined, createdBy: undefined, validatedBy: undefined }, b.createdBy);
    if (b.state === 'claimed') continue;
    const validator = resolveHumanPrincipal(humanClaims(b.validatedBy ?? 'demo-cfo', content.people), config.roles);
    await benefitService.validateBenefit(ctx, validator, rec.benefitId, { decision: b.state === 'correction_requested' ? 'request_correction' : 'approve', comment: 'Fictional finance review' }, () => true);
    if (b.state === 'realised') await benefitService.realiseBenefit(ctx, validator, rec.benefitId, { comment: 'Fictional: confirmed in ledger' }, () => true);
  }
  ctx.setVirtualNow(epoch);
  await reportingService.runAggregation(ctx, 32);
  // Dump the scoped baseline (strip the baseline scope prefix).
  const dump = store.dump();
  const items: Partial<Record<TableName, Item[]>> = {};
  for (const [table, list] of Object.entries(dump)) {
    items[table as TableName] = list.map((it) => {
      const out: Item = { ...it, pk: it.pk.slice(BASELINE_PREFIX.length) };
      for (const k of ['gsi1pk', 'gsi2pk'] as const) if (typeof it[k] === 'string') out[k] = (it[k] as string).slice(BASELINE_PREFIX.length);
      delete out.ttl;
      return out;
    });
  }
  const blobPrefix = `workspaces/${BASELINE_PREFIX.replace(/#/g, '_')}`;
  return { items, blobs: [...blobs.objects.entries()].map(([k, v]) => [k.slice(blobPrefix.length), v]), virtualEpoch: epoch.toISOString(), content, builtAt: new Date().toISOString() };
}

/** Copies the baseline into a workspace scope (copy-on-create; nothing mutable is shared). */
export async function cloneBaseline(baseline: Baseline, target: { store: TableStore; blobs: BlobStore }): Promise<void> {
  for (const [table, list] of Object.entries(baseline.items)) await putAll(target.store, table as TableName, list ?? []);
  for (const [key, body] of baseline.blobs) await target.blobs.putImmutable(key, body, 'text/markdown; charset=utf-8');
}
