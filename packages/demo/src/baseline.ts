// SPDX-License-Identifier: Apache-2.0
// Builds the immutable demo baseline by driving the REAL product services against an
// in-memory store with a fixed virtual clock: configuration seeding, agent registration,
// simulated workload/deployer bindings, governed v1 releases (evaluation → independent
// approval → simulated deployment verification → activation), 30 days of imported history,
// benefits and pending approvals. The result is a dump that is cloned into each new
// workspace (copy, never shared mutable state).
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { loadConfigDirectory, validateMarkdown } from '@acp/config';
import type { AgentCardDocument, BenefitType, ScenarioProfileDocument, Stage } from '@acp/contracts';
import { tokenCostMicroUsd } from '@acp/metrics';
import {
  InMemoryBlobStore,
  InMemoryTableStore,
  benefitService,
  configService,
  importService,
  putAll,
  registryService,
  releaseService,
  reportingService,
  resolveHumanPrincipal,
  silentLogger,
  type Item,
  type TableName,
  type TableStore,
  type BlobStore,
} from '@acp/core';
import { between, chance, hash32, rng } from './rng';
import { DEMO_ACCOUNT, workspaceContext, type Person } from './workspace';
import { saveState, startScheduledRun, workloadPrincipal, workloadRoleArn, workloadRoleId, EventLog, type SimAgent, type SimState } from './driver';

export interface SeedPlan {
  virtualEpoch: string;
  candidateRelease: { agentId: string; fromVersion: string; version: string; summary: string; evaluation: { passRatePercent: number; notes: string }; profileOverrides: Partial<ScenarioProfileDocument> };
  benefits: Array<{ agentId: string; type: BenefitType; periodStart: string; periodEnd: string; quantity: number; unit: string; unitValueMicroUsd: number | null; marginPercent?: number; evidence: string; assumptions: string; attributionRef: string; state: 'claimed' | 'validated' | 'realised' | 'correction_requested'; createdBy: string; validatedBy?: string }>;
  pendingApprovals: { agentIds: string[] };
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

export const simAgents = (content: DemoContent, activeVersions: Map<string, string | undefined> = new Map()): Map<string, SimAgent> => {
  const cards = new Map(content.cards.map((c) => [c.card.id, c.card]));
  const out = new Map<string, SimAgent>();
  for (const p of content.profiles) {
    const card = cards.get(p.agentId);
    if (!card) continue;
    const c = content.seed.candidateRelease;
    const promoted = c.agentId === p.agentId && activeVersions.get(p.agentId) === c.version;
    out.set(p.agentId, { card, profile: promoted ? ({ ...p, ...c.profileOverrides } as ScenarioProfileDocument) : p });
  }
  return out;
};

const digestFor = (agentId: string, version: string) => createHash('sha256').update(`synthetic-artifact:${agentId}:${version}`).digest('hex');
const sandboxRoleArn = (agentId: string) => `arn:aws:iam::${DEMO_ACCOUNT}:role/acp/demo/workloads/${agentId}-sbx`.slice(0, 200);
const deployerArn = (agentId: string, stage: Stage) => `arn:aws:iam::${DEMO_ACCOUNT}:role/ci/${`${agentId}-${stage === 'production' ? 'prod' : 'sbx'}-deploy`.slice(0, 60)}`;
const deployerPrincipal = (agentId: string, stage: Stage) => {
  const roleName = deployerArn(agentId, stage).split('/').pop()!;
  return { kind: 'workload' as const, partition: 'aws', accountId: DEMO_ACCOUNT, roleName, roleId: `AROADEMODEP${hash32(roleName).toString(16).toUpperCase().padStart(9, '0')}`, sourceArn: `arn:aws:sts::${DEMO_ACCOUNT}:assumed-role/${roleName}/simulated-pipeline` };
};

const humanClaims = (userId: string, people: Person[]) => ({ sub: userId, username: userId, token_use: 'access', groups: people.find((p) => p.userId === userId)?.groups ?? [] });

/** Simulated external CI/CD: deploys an approved version and submits deployment evidence (labelled simulated). */
export async function simulateExternalDeployment(ctx: ReturnType<typeof workspaceContext>, agentId: string, version: string, releaseId: string): Promise<void> {
  const fn = `arn:aws:lambda:us-east-1:${DEMO_ACCOUNT}:function:${agentId}-prod`.slice(0, 140);
  const n = String(1 + (hash32(releaseId) % 50));
  ctx.deployments.register({ functionArn: fn, version: n, codeSha256: releaseService.hexToBase64(digestFor(agentId, version)), roleArn: workloadRoleArn(agentId) });
  await releaseService.submitDeploymentEvidence(ctx, deployerPrincipal(agentId, 'production'), agentId, releaseId, { functionArn: fn, functionVersion: n, codeSha256: releaseService.hexToBase64(digestFor(agentId, version)) });
}

async function governedRelease(ctx: ReturnType<typeof workspaceContext>, content: DemoContent, card: AgentCardDocument, version: string, activate: boolean, passRate = 100): Promise<string> {
  const owner = card.technicalOwnerUserId!;
  const cto = resolveHumanPrincipal(humanClaims('demo-cto', content.people), (await configService.loadActiveConfig(ctx)).roles);
  const v = await releaseService.createVersion(ctx, card.id, { version, artifactDigest: digestFor(card.id, version), sourceCommit: hash32(card.id, version).toString(16).padStart(8, '0') }, owner);
  await releaseService.requestTest(ctx, card.id, version, owner);
  const config = await configService.loadActiveConfig(ctx);
  const template = config.evaluation(card.evaluationRef!)!;
  const total = template.cases.length;
  const failing = Math.floor((total * (100 - passRate)) / 100);
  await releaseService.submitEvaluation(ctx, deployerPrincipal(card.id, 'sandbox'), card.id, version, {
    evaluationRunId: `synthetic-${version.replace(/[^A-Za-z0-9_-]/g, "_")}`,
    templateId: template.id,
    templateVersion: template.version,
    evaluatorVersion: 'synthetic-demo',
    syntheticProvider: true,
    results: template.cases.map((c, i) => ({ caseId: c.id, status: i < failing ? 'fail' : 'pass', note: 'Fixed synthetic evaluation evidence' })),
  });
  await releaseService.submitVersion(ctx, card.id, version, owner);
  if (!activate) return v.releaseId;
  await releaseService.approveVersion(ctx, cto, card.id, version, { decision: 'approve', comment: 'Baseline release' });
  await simulateExternalDeployment(ctx, card.id, version, v.releaseId);
  await releaseService.activateVersion(ctx, cto, card.id, version);
  return v.releaseId;
}

/** Why a synthetic historical run was blocked, as percentage shares. All are policy reasons a governed agent meets. */
const BLOCK_REASONS = [
  ['policy_denied', 46],
  ['tool_not_granted', 26],
  ['model_not_granted', 16],
  ['no_matching_rule', 12],
] as const;

function historyFor(profile: ScenarioProfileDocument, card: AgentCardDocument, day: string, pricing: { inputMicroUsdPerMillionTokens: number | null; outputMicroUsdPerMillionTokens: number | null }): importService.DailySummaryImport {
  const r = rng(hash32(profile.seed, 'history', day));
  const started = between(r, profile.history.runsPerDay);
  let succeeded = 0;
  let failed = 0;
  let blocked = 0;
  for (let i = 0; i < started; i++) {
    if (chance(r, 1)) blocked++;
    else if (chance(r, profile.probabilities.technical)) succeeded++;
    else failed++;
  }
  let fPassed = 0;
  let bSuccess = 0;
  for (let i = 0; i < succeeded; i++) {
    if (chance(r, profile.probabilities.functional)) {
      fPassed++;
      if (chance(r, profile.probabilities.business)) bSuccess++;
    }
  }
  const avg = (p: number[]) => (p[0]! + p[1]!) / 2;
  const calls = Math.round(started * avg(profile.modelCallsPerRun));
  const inputTokens = Math.round(calls * avg(profile.tokens.input) * (0.9 + r() * 0.2));
  const outputTokens = Math.round(calls * avg(profile.tokens.output) * (0.9 + r() * 0.2));
  const cost = tokenCostMicroUsd(inputTokens, pricing.inputMicroUsdPerMillionTokens ?? 0) + tokenCostMicroUsd(outputTokens, pricing.outputMicroUsdPerMillionTokens ?? 0);
  const emails = profile.steps.some((s) => s.toolId.includes('email')) ? Math.round(succeeded * 0.8) : 0;
  // Reasons come from their own sequence, so every count above is unchanged by how the blocks are split.
  const why = rng(hash32(profile.seed, 'block-reason', day));
  const policyBlocks: Record<string, number> = {};
  for (let i = 0; i < blocked; i++) {
    let pick = why() * 100;
    const reason = BLOCK_REASONS.find(([, share]) => (pick -= share) < 0)?.[0] ?? 'policy_denied';
    policyBlocks[reason] = (policyBlocks[reason] ?? 0) + 1;
  }
  return {
    agentId: profile.agentId,
    businessUnitId: card.businessUnitId,
    stage: 'production',
    day,
    source: 'synthetic-demo',
    runs: { started, succeeded, failed, cancelled: 0, blocked, withIntervention: emails },
    functional: { evaluated: succeeded, passed: fPassed },
    business: { verified: succeeded, success: bSuccess },
    usage: { modelCalls: calls, inputTokens, outputTokens, costMicroUsd: cost, modelRef: profile.model.primary, typicalLatencyBucket: 3 },
    policyBlocks,
    approvalsRequested: emails,
  };
}

/** Builds the baseline. Deterministic content; identical for every workspace cloned from it. */
export async function buildBaseline(content: DemoContent, release: { version: string; sourceCommit: string | null }): Promise<Baseline> {
  const store = new InMemoryTableStore();
  const blobs = new InMemoryBlobStore();
  const epoch = new Date(content.seed.virtualEpoch);
  const ctx = workspaceContext({ store, blobs, log: silentLogger, prefix: 'WS#baseline00000000000000#1#', virtualNow: new Date(epoch.getTime() - 31 * 86400_000), people: content.people, release });
  await configService.seedDefaults(ctx, content.configDocs, 'system');
  const config = await configService.loadActiveConfig(ctx);
  for (const { card, markdown } of content.cards) {
    await registryService.registerAgent(ctx, markdown, card.technicalOwnerUserId ?? 'system');
    for (const [stage, arn, roleId] of [['production', workloadRoleArn(card.id), workloadRoleId(card.id)], ['sandbox', sandboxRoleArn(card.id), `AROADEMOSBX${hash32('sbx', card.id).toString(16).toUpperCase().padStart(9, '0')}`]] as const) {
      await registryService.createBinding(ctx, { agentId: card.id, stage, kind: 'workload', roleArn: arn, roleId, status: 'active' }, 'demo-cto');
      await ctx.store.put('registry', { pk: `AGENT#${card.id}`, sk: `IAM#${stage}`, agentId: card.id, stage, roleArn: arn, roleName: arn.split('/').pop(), roleId, drift: { status: 'in_sync', critical: false, findings: [] }, adopted: false, simulated: true, lastObservedAt: ctx.clock.now().toISOString(), revision: 1 });
      const dep = deployerPrincipal(card.id, stage);
      await registryService.createBinding(ctx, { agentId: card.id, stage, kind: 'deployer', roleArn: deployerArn(card.id, stage), roleId: dep.roleId, status: 'active' }, 'demo-cto');
    }
    await governedRelease(ctx, content, card, '1.0.0', true);
  }
  // 30 days of imported history ending the day before the epoch.
  const models = new Map(config.models.models.map((m) => [m.id, m.pricing]));
  const cards = new Map(content.cards.map((c) => [c.card.id, c.card]));
  for (const profile of content.profiles) {
    for (let d = profile.history.days; d >= 1; d--) {
      const day = new Date(epoch.getTime() - d * 86400_000).toISOString().slice(0, 10);
      ctx.setVirtualNow(new Date(epoch.getTime() - 60_000));
      await importService.importDailySummary(ctx, historyFor(profile, cards.get(profile.agentId)!, day, models.get(profile.model.primary)!));
    }
  }
  ctx.setVirtualNow(new Date(epoch.getTime() - 2 * 3600_000));
  // Candidate release awaiting independent review.
  const c = content.seed.candidateRelease;
  await governedRelease(ctx, content, cards.get(c.agentId)!, c.version, false, c.evaluation.passRatePercent);
  // Benefits (claimed / validated / realised / correction requested).
  const roles = (await configService.loadActiveConfig(ctx)).roles;
  for (const b of content.seed.benefits) {
    const rec = await benefitService.createBenefit(ctx, b.agentId, { ...b, state: undefined, createdBy: undefined, validatedBy: undefined }, b.createdBy);
    if (b.state === 'claimed') continue;
    const validator = resolveHumanPrincipal(humanClaims(b.validatedBy ?? 'demo-cfo', content.people), roles);
    await benefitService.validateBenefit(ctx, validator, rec.benefitId, { decision: b.state === 'correction_requested' ? 'request_correction' : 'approve', comment: 'Fictional finance review' }, () => true);
    if (b.state === 'realised') await benefitService.realiseBenefit(ctx, validator, rec.benefitId, { comment: 'Fictional: confirmed in ledger' }, () => true);
  }
  // Pending approvals produced by real gateway requests (external email waiting for Compliance).
  const agents = simAgents(content);
  const log = new EventLog(ctx, () => new Date(), new Map(content.cards.map((c) => [c.card.id, c.card.name])));
  for (const [i, agentId] of content.seed.pendingApprovals.agentIds.entries()) {
    const agent = agents.get(agentId);
    if (!agent) continue;
    ctx.setVirtualNow(new Date(epoch.getTime() - (40 - i * 10) * 60_000));
    await startScheduledRun({ ctx, agent, k: 900_000 + i, principal: workloadPrincipal(agentId), log, policyRevision: config.revision });
  }
  ctx.setVirtualNow(epoch);
  await reportingService.runAggregation(ctx, 32);
  const state: SimState = { virtualNow: epoch.toISOString(), virtualEpoch: epoch.toISOString(), playing: true, speed: 5, lastTickReal: null, eventsGenerated: 0, nextRun: {}, revision: 0 };
  await saveState(ctx, state, 0);
  // Dump the scoped baseline (strip the baseline scope prefix).
  const prefix = 'WS#baseline00000000000000#1#';
  const dump = store.dump();
  const items: Partial<Record<TableName, Item[]>> = {};
  for (const [table, list] of Object.entries(dump)) {
    items[table as TableName] = list.map((it) => {
      const out: Item = { ...it, pk: it.pk.slice(prefix.length) };
      for (const k of ['gsi1pk', 'gsi2pk'] as const) if (typeof it[k] === 'string') out[k] = (it[k] as string).slice(prefix.length);
      delete out.ttl;
      return out;
    });
  }
  const blobPrefix = `workspaces/${prefix.replace(/#/g, '_')}`;
  return { items, blobs: [...blobs.objects.entries()].map(([k, v]) => [k.slice(blobPrefix.length), v]), virtualEpoch: epoch.toISOString(), content, builtAt: new Date().toISOString() };
}

/** Copies the baseline into a workspace scope (copy-on-create; nothing mutable is shared). */
export async function cloneBaseline(baseline: Baseline, target: { store: TableStore; blobs: BlobStore }): Promise<void> {
  for (const [table, list] of Object.entries(baseline.items)) await putAll(target.store, table as TableName, list ?? []);
  for (const [key, body] of baseline.blobs) await target.blobs.putImmutable(key, body, 'text/markdown; charset=utf-8');
}
