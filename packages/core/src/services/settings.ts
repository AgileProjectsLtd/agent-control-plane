// SPDX-License-Identifier: Apache-2.0
// A workspace's settings: organisation details, rules and budgets. People edit them through forms; each change is
// stored as a new revision of a Markdown document (see ./config) so it can be exported and traced.
import { CURRENCIES, RULE_IDS, type BudgetsDocument, type Currency, type OrganisationDocument, type RuleId, type RulesDocument, type RulesView } from '@acp/contracts';
import { toMarkdown } from '@acp/config';
import type { AppContext } from '../ports';
import { conflict, invalid, namedId } from '../errors';
import { queryAll } from '../store';
import { getManifest, loadActiveConfig, putDocument, seedDefaults } from './config';
import { ruleSettings } from './rules';

const NOTES = {
  organisation: 'Organisation details for this workspace. Changed in Settings.\n',
  budgets: 'Monthly limits for AI cost, in millionths of the workspace currency. A limit of 0 means no limit has been set. Changed in Finance.\n',
  rules: 'Which rules are switched on. A rule that is not listed keeps its default. Changed in Rules.\n',
};

/** The business unit a new workspace starts with, so a first use case can be registered straight away. */
export const DEFAULT_BUSINESS_UNIT = { id: 'whole-organisation', name: 'Whole organisation' };

const organisationMarkdown = (o: Omit<OrganisationDocument, 'kind' | 'schemaVersion'>) =>
  toMarkdown({ kind: 'Organisation', schemaVersion: 1, name: o.name, currency: o.currency, businessUnits: o.businessUnits.map((b) => ({ id: b.id, name: b.name })) }, NOTES.organisation);
const budgetsMarkdown = (b: Omit<BudgetsDocument, 'kind' | 'schemaVersion'>) =>
  toMarkdown(
    {
      kind: 'Budgets',
      schemaVersion: 1,
      organisationMonthlyLimitMicros: b.organisationMonthlyLimitMicros,
      defaultUseCaseMonthlyLimitMicros: b.defaultUseCaseMonthlyLimitMicros,
      ...(b.alertThresholdPercent !== undefined ? { alertThresholdPercent: b.alertThresholdPercent } : {}),
      useCases: (b.useCases ?? []).map((u) => ({ useCaseId: u.useCaseId, monthlyLimitMicros: u.monthlyLimitMicros })),
    },
    NOTES.budgets,
  );
const rulesMarkdown = (rules: Array<{ id: RuleId; enabled: boolean }>) => toMarkdown({ kind: 'Rules', schemaVersion: 1, rules: rules.map((r) => ({ id: r.id, enabled: r.enabled })) }, NOTES.rules);

/** Gives a new workspace its settings: the organisation as named, every rule at its default and no limits. Safe to repeat. */
export async function seedWorkspace(ctx: AppContext, org: { name: string; currency: Currency }, actor: string): Promise<void> {
  await seedDefaults(
    ctx,
    [
      { docId: 'organisation', markdown: organisationMarkdown({ name: org.name, currency: org.currency, businessUnits: [DEFAULT_BUSINESS_UNIT] }) },
      { docId: 'budgets', markdown: budgetsMarkdown({ organisationMonthlyLimitMicros: 0, defaultUseCaseMonthlyLimitMicros: 0, alertThresholdPercent: 80, useCases: [] }) },
      { docId: 'rules', markdown: rulesMarkdown([]) },
    ],
    actor,
  );
}

/** The current revision of each settings document. */
export async function settingsRevisions(ctx: AppContext): Promise<{ organisation: number; budgets: number; rules: number }> {
  const docs = (await getManifest(ctx))?.documents ?? {};
  return { organisation: docs.organisation?.revision ?? 0, budgets: docs.budgets?.revision ?? 0, rules: docs.rules?.revision ?? 0 };
}

const expected = (body: Record<string, unknown>): number | undefined => {
  const v = body.expectedRevision;
  if (v === undefined) return undefined;
  if (!Number.isInteger(v) || (v as number) < 0) throw invalid('expectedRevision must be a whole number');
  return v as number;
};

// ---- organisation ----

export async function getOrganisation(ctx: AppContext): Promise<{ organisation: OrganisationDocument; revision: number }> {
  const active = await loadActiveConfig(ctx);
  return { organisation: active.organisation, revision: active.manifest.documents.organisation!.revision };
}

/** Changes the organisation name, currency or business units. A business unit that still has use cases cannot be removed. */
export async function putOrganisation(ctx: AppContext, body: Record<string, unknown>, actor: string, requestId?: string): Promise<{ organisation: OrganisationDocument; revision: number }> {
  const current = (await loadActiveConfig(ctx)).organisation;
  const name = body.name ?? current.name;
  const currency = body.currency ?? current.currency;
  const businessUnits = body.businessUnits ?? current.businessUnits;
  if (typeof name !== 'string' || !name.trim() || name.trim().length > 100) throw invalid('the organisation needs a name of at most 100 characters');
  if (!CURRENCIES.includes(currency as Currency)) throw invalid(`currency must be one of ${CURRENCIES.join(', ')}`);
  if (!Array.isArray(businessUnits)) throw invalid('businessUnits must be a list');
  const units = businessUnits.map((b: { id?: unknown; name?: unknown }) => ({ id: String(b?.id ?? ''), name: String(b?.name ?? '').trim() }));
  if (new Set(units.map((u) => u.id)).size !== units.length) throw invalid('two business units have the same id');
  const removed = current.businessUnits.filter((b) => !units.some((u) => u.id === b.id));
  if (removed.length) {
    // Every use case, retired ones included, names its business unit: a card must not point at one that is gone.
    const inUse = new Set((await queryAll(ctx.store, 'registry', { index: 'gsi1', pk: 'USECASES' }, 5000)).map((i) => i.businessUnitId));
    const kept = removed.filter((b) => inUse.has(b.id));
    if (kept.length) throw conflict(`${kept.map((b) => b.name).join(', ')} still ${kept.length === 1 ? 'has' : 'have'} use cases; move them to another business unit first`);
  }
  if (currency !== current.currency) {
    // Amounts are stored as plain numbers in the workspace currency: changing it would silently relabel them.
    const recorded = (await queryAll(ctx.store, 'ledger', { index: 'gsi1', pk: 'ACTIVITY', limit: 1 }, 1)).length + (await queryAll(ctx.store, 'registry', { index: 'gsi1', pk: 'BENEFITS', limit: 1 }, 1)).length;
    if (recorded > 0) throw conflict('the currency cannot be changed once costs or benefits have been recorded');
  }
  await putDocument(ctx, 'organisation', organisationMarkdown({ name: name.trim(), currency: currency as Currency, businessUnits: units }), expected(body), actor, { requestId });
  return getOrganisation(ctx);
}

// ---- rules ----

export async function getRules(ctx: AppContext): Promise<RulesView> {
  const active = await loadActiveConfig(ctx);
  return { rules: ruleSettings(active.rules), revision: active.manifest.documents.rules!.revision };
}

/** Switches rules on or off. Rules that are not mentioned stay as they are. */
export async function putRules(ctx: AppContext, body: Record<string, unknown>, actor: string, requestId?: string): Promise<RulesView> {
  if (!Array.isArray(body.rules)) throw invalid('rules must be a list of { id, enabled }');
  const active = await loadActiveConfig(ctx);
  const next = new Map(ruleSettings(active.rules).map((r) => [r.id, r.enabled]));
  for (const r of body.rules as Array<{ id?: unknown; enabled?: unknown }>) {
    if (!RULE_IDS.includes(r?.id as RuleId)) throw invalid(`unknown rule${namedId(r?.id)}`);
    if (typeof r.enabled !== 'boolean') throw invalid(`rule ${String(r.id)}: enabled must be true or false`);
    next.set(r.id as RuleId, r.enabled);
  }
  await putDocument(ctx, 'rules', rulesMarkdown(RULE_IDS.map((id) => ({ id, enabled: next.get(id)! }))), expected(body), actor, { requestId });
  return getRules(ctx);
}

export const rulesDocument = async (ctx: AppContext): Promise<RulesDocument> => (await loadActiveConfig(ctx)).rules;

// ---- budgets ----

const limit = (v: unknown, name: string): number => {
  if (!Number.isSafeInteger(v) || (v as number) < 0) throw invalid(`${name} must be a whole number of millionths, 0 or more`);
  return v as number;
};

/** Changes monthly limits. Limits for use cases that are not mentioned stay as they are; a limit of 0 removes it. */
export async function putBudgets(ctx: AppContext, body: Record<string, unknown>, knownUseCaseIds: ReadonlySet<string>, actor: string, requestId?: string): Promise<number> {
  const current = (await loadActiveConfig(ctx)).budgets;
  const perUseCase = new Map((current.useCases ?? []).map((u) => [u.useCaseId, u.monthlyLimitMicros]));
  if (body.useCases !== undefined) {
    if (!Array.isArray(body.useCases)) throw invalid('useCases must be a list of { useCaseId, monthlyLimitMicros }');
    for (const u of body.useCases as Array<{ useCaseId?: unknown; monthlyLimitMicros?: unknown }>) {
      if (typeof u?.useCaseId !== 'string' || !knownUseCaseIds.has(u.useCaseId)) throw invalid(`unknown use case${namedId(u?.useCaseId)}`);
      const value = limit(u.monthlyLimitMicros, `limit for ${u.useCaseId}`);
      if (value === 0) perUseCase.delete(u.useCaseId);
      else perUseCase.set(u.useCaseId, value);
    }
  }
  const threshold = body.alertThresholdPercent ?? current.alertThresholdPercent;
  if (threshold !== undefined && (!Number.isInteger(threshold) || (threshold as number) < 1 || (threshold as number) > 100)) throw invalid('alertThresholdPercent must be 1-100');
  const markdown = budgetsMarkdown({
    organisationMonthlyLimitMicros: body.organisationMonthlyLimitMicros === undefined ? current.organisationMonthlyLimitMicros : limit(body.organisationMonthlyLimitMicros, 'organisationMonthlyLimitMicros'),
    defaultUseCaseMonthlyLimitMicros: body.defaultUseCaseMonthlyLimitMicros === undefined ? current.defaultUseCaseMonthlyLimitMicros : limit(body.defaultUseCaseMonthlyLimitMicros, 'defaultUseCaseMonthlyLimitMicros'),
    alertThresholdPercent: threshold as number | undefined,
    useCases: [...perUseCase.entries()].filter(([id]) => knownUseCaseIds.has(id)).sort(([a], [b]) => a.localeCompare(b)).map(([useCaseId, monthlyLimitMicros]) => ({ useCaseId, monthlyLimitMicros })),
  });
  return putDocument(ctx, 'budgets', markdown, expected(body), actor, { requestId });
}
