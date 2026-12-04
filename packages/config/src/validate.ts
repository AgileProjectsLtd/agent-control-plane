// SPDX-License-Identifier: Apache-2.0
import { Ajv2020, type ErrorObject, type ValidateFunction } from 'ajv/dist/2020.js';
import {
  CONFIG_KINDS,
  KIND_DOC_PREFIX,
  METRIC_IDS,
  SINGLETON_KINDS,
  metricDefinition,
  schemas,
  type ConfigKind,
  type ValidationIssue,
  type AgentCardDocument,
  type ModelCatalogueDocument,
  type OrganisationDocument,
  type BudgetsDocument,
  type RolesDocument,
  type DashboardDocument,
} from '@acp/contracts';
import { parseMarkdownDocument, ConfigParseError, type ParsedMarkdown } from './markdown';

const ajv = new Ajv2020({ allErrors: true, strict: true, allowUnionTypes: true, validateFormats: false });
const validators = new Map<string, ValidateFunction>();
for (const [kind, schema] of Object.entries(schemas)) validators.set(kind, ajv.compile(schema));

export interface ValidatedDocument<T = Record<string, unknown>> extends ParsedMarkdown {
  kind: ConfigKind;
  docId: string;
  schemaVersion: number;
  data: T;
  issues: ValidationIssue[]; // warnings only when valid
}

export interface ValidationResult<T = Record<string, unknown>> {
  valid: boolean;
  issues: ValidationIssue[];
  document?: ValidatedDocument<T>;
}

export function docIdFor(kind: ConfigKind, id?: string): string {
  const prefix = KIND_DOC_PREFIX[kind];
  if (SINGLETON_KINDS.includes(kind)) return prefix;
  if (!id) throw new Error(`${kind} requires an id`);
  return `${prefix}.${id}`;
}

export function kindForDocId(docId: string): ConfigKind | undefined {
  const prefix = docId.includes('.') ? docId.slice(0, docId.indexOf('.')) : docId;
  return CONFIG_KINDS.find((k) => KIND_DOC_PREFIX[k] === prefix);
}

function ajvIssues(errors: ErrorObject[] | null | undefined): ValidationIssue[] {
  return (errors ?? []).map((e) => {
    let message = e.message ?? 'invalid';
    if (e.keyword === 'additionalProperties') message = `unknown field "${(e.params as { additionalProperty: string }).additionalProperty}"`;
    if (e.keyword === 'enum') message = `must be one of: ${((e.params as { allowedValues: unknown[] }).allowedValues ?? []).join(', ')}`;
    if (e.keyword === 'const') message = `must equal ${JSON.stringify((e.params as { allowedValue: unknown }).allowedValue)}`;
    return { path: e.instancePath || '/', message, severity: 'error' as const };
  });
}

function dedupeIssues(issues: ValidationIssue[]): ValidationIssue[] {
  const seen = new Set<string>();
  return issues.filter((i) => {
    const k = `${i.path}|${i.message}|${i.severity}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

const duplicates = (ids: string[]): string[] => ids.filter((id, i) => ids.indexOf(id) !== i);

/** Validates a parsed front matter object against schema and per-kind semantic rules. */
export function validateFrontMatter(frontMatter: Record<string, unknown>): { kind?: ConfigKind; issues: ValidationIssue[] } {
  const kind = frontMatter.kind;
  if (typeof kind !== 'string' || !(CONFIG_KINDS as readonly string[]).includes(kind)) {
    return { issues: [{ path: '/kind', message: `kind must be one of: ${CONFIG_KINDS.join(', ')}`, severity: 'error' }] };
  }
  if (frontMatter.schemaVersion !== 1) {
    return { kind: kind as ConfigKind, issues: [{ path: '/schemaVersion', message: `unsupported schemaVersion ${String(frontMatter.schemaVersion)}; supported: 1`, severity: 'error' }] };
  }
  const validate = validators.get(kind)!;
  if (!validate(frontMatter)) return { kind: kind as ConfigKind, issues: dedupeIssues(ajvIssues(validate.errors)) };
  return { kind: kind as ConfigKind, issues: semanticIssues(kind as ConfigKind, frontMatter) };
}

function semanticIssues(kind: ConfigKind, fm: Record<string, unknown>): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const err = (path: string, message: string) => issues.push({ path, message, severity: 'error' });
  const warn = (path: string, message: string) => issues.push({ path, message, severity: 'warning' });
  switch (kind) {
    case 'Organisation': {
      const d = fm as unknown as OrganisationDocument;
      for (const dup of duplicates(d.businessUnits.map((b) => b.id))) err('/businessUnits', `duplicate business unit id "${dup}"`);
      break;
    }
    case 'ModelCatalogue': {
      const d = fm as unknown as ModelCatalogueDocument;
      for (const dup of duplicates(d.models.map((m) => m.id))) err('/models', `duplicate model id "${dup}"`);
      d.models.forEach((m, i) => {
        if (m.enabled && m.provider === 'aws-bedrock' && m.modelId.startsWith('REPLACE_')) err(`/models/${i}/modelId`, 'enabled model must reference a verified model ID');
        if (m.enabled && m.provider === 'aws-bedrock' && (m.pricing.inputMicroUsdPerMillionTokens === null || m.pricing.outputMicroUsdPerMillionTokens === null)) {
          warn(`/models/${i}/pricing`, 'pricing unknown: cost cannot be estimated for this model');
        }
        if (m.crossRegionInference && !(m.crossRegionDestinations?.length)) err(`/models/${i}/crossRegionDestinations`, 'cross-region inference requires disclosed destination regions');
        if (m.crossRegionInference && !m.inferenceProfileArn) err(`/models/${i}/inferenceProfileArn`, 'cross-region inference requires an explicitly approved inference profile');
      });
      break;
    }
    case 'Roles': {
      const d = fm as unknown as RolesDocument;
      for (const dup of duplicates(d.roles.map((r) => r.id))) err('/roles', `duplicate role "${dup}"`);
      for (const dup of duplicates(d.groupBindings.map((g) => g.group))) err('/groupBindings', `duplicate group "${dup}"`);
      d.roles.forEach((r, i) => {
        if (r.id === 'administrator' && r.permissions.includes('benefits.validate')) warn(`/roles/${i}/permissions`, 'administrator role should not validate benefits');
      });
      break;
    }
    case 'Budgets': {
      const d = fm as unknown as BudgetsDocument;
      for (const dup of duplicates((d.budgets ?? []).map((b) => b.id))) err('/budgets', `duplicate budget id "${dup}"`);
      break;
    }
    case 'Dashboard': {
      const d = fm as unknown as DashboardDocument;
      if (d.id !== d.requiredRole) err('/requiredRole', 'requiredRole must match dashboard id in V1');
      d.widgets.forEach((w, i) => {
        const ids = [...(w.metric ? [w.metric] : []), ...(w.metrics ?? [])];
        if (ids.length === 0) err(`/widgets/${i}`, 'widget requires metric or metrics');
        if (w.type === 'kpi' && !w.metric) err(`/widgets/${i}/metric`, 'kpi widget requires a single metric');
        if ((w.type === 'line' || w.type === 'bar' || w.type === 'table') && !w.groupBy) err(`/widgets/${i}/groupBy`, `${w.type} widget requires groupBy`);
        for (const id of ids) {
          if (!METRIC_IDS.includes(id)) err(`/widgets/${i}`, `unknown metric "${id}"`);
          const def = metricDefinition(id);
          if (def && w.groupBy && !def.groupable.includes(w.groupBy)) err(`/widgets/${i}/groupBy`, `metric ${id} cannot be grouped by ${w.groupBy}`);
        }
      });
      break;
    }
    case 'ScenarioProfile': {
      const d = fm as unknown as { id: string; agentId: string; tokens: { input: number[]; output: number[] }; modelCallsPerRun: number[]; history: { runsPerDay: number[] } };
      if (d.id !== d.agentId) err('/id', 'scenario profile id must equal agentId');
      for (const [path, pair] of [['/tokens/input', d.tokens.input], ['/tokens/output', d.tokens.output], ['/modelCallsPerRun', d.modelCallsPerRun], ['/history/runsPerDay', d.history.runsPerDay]] as const) {
        if (pair[0]! > pair[1]!) err(path, 'range minimum exceeds maximum');
      }
      break;
    }
    default:
      break;
  }
  return issues;
}

/** Parses + validates a single Markdown document. */
export function validateMarkdown<T = Record<string, unknown>>(source: string | Uint8Array): ValidationResult<T> {
  let parsed: ParsedMarkdown;
  try {
    parsed = parseMarkdownDocument(source);
  } catch (e) {
    if (e instanceof ConfigParseError) return { valid: false, issues: e.issues };
    throw e;
  }
  const { kind, issues } = validateFrontMatter(parsed.frontMatter);
  const errors = issues.filter((i) => i.severity === 'error');
  if (!kind || errors.length) return { valid: false, issues };
  const fm = parsed.frontMatter;
  const id = typeof fm.id === 'string' ? fm.id : undefined;
  return {
    valid: true,
    issues,
    document: {
      ...parsed,
      kind,
      docId: docIdFor(kind, SINGLETON_KINDS.includes(kind) ? undefined : id),
      schemaVersion: 1,
      data: parsed.frontMatter as T,
      issues,
    },
  };
}

export interface Snapshot {
  documents: Map<string, ValidatedDocument>;
}

/**
 * Validates referential integrity across a candidate snapshot of documents (by docId).
 * Agent Cards supplied in `agentCards` are checked against the snapshot catalogues.
 */
export function validateSnapshot(documents: Map<string, ValidatedDocument>, agentCards: AgentCardDocument[] = []): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const err = (path: string, message: string) => issues.push({ path, message, severity: 'error' });
  const get = <T>(docId: string) => documents.get(docId)?.data as T | undefined;
  const org = get<OrganisationDocument>('organisation');
  const models = get<ModelCatalogueDocument>('models');
  const budgets = get<BudgetsDocument>('budgets');
  for (const required of ['organisation', 'models', 'budgets', 'roles', 'deployment']) {
    if (!documents.has(required)) err(`${required}`, `required document "${required}" is missing`);
  }
  const unitIds = new Set(org?.businessUnits.map((b) => b.id) ?? []);
  const modelIds = new Set(models?.models.map((m) => m.id) ?? []);
  const budgetIds = new Set(budgets?.budgets?.map((b) => b.id) ?? []);

  for (const [docId, doc] of documents) {
    if (doc.kind === 'Roles') {
      const r = doc.data as unknown as RolesDocument;
      r.groupBindings.forEach((g, i) => g.businessUnits.forEach((u) => u !== '*' && !unitIds.has(u) && err(`${docId}/groupBindings/${i}`, `unknown business unit "${u}"`)));
    }
  }
  const demoMode = (documents.get('deployment')?.data as { demoMode?: boolean } | undefined)?.demoMode === true;
  for (const [docId, doc] of documents) {
    if (doc.kind === 'ScenarioProfile') {
      if (!demoMode) err(docId, 'scenario profiles are only allowed in demo installations (deployment.demoMode: true)');
      const sp = doc.data as unknown as { model: { primary: string } };
      if (!modelIds.has(sp.model.primary)) err(`${docId}/model`, `dangling model reference "${sp.model.primary}"`);
    }
  }
  for (const card of agentCards) {
    const p = `agent-card.${card.id}`;
    if (!unitIds.has(card.businessUnitId)) err(`${p}/businessUnitId`, `unknown business unit "${card.businessUnitId}"`);
    card.modelRefs.forEach((m, i) => !modelIds.has(m) && err(`${p}/modelRefs/${i}`, `dangling model reference "${m}"`));
    if (card.budgetRef && !budgetIds.has(card.budgetRef)) err(`${p}/budgetRef`, `dangling budget reference "${card.budgetRef}"`);
  }
  return issues;
}
