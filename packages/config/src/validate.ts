// SPDX-License-Identifier: Apache-2.0
import { Ajv2020, type ErrorObject, type ValidateFunction } from 'ajv/dist/2020.js';
import {
  CONFIG_KINDS,
  KIND_DOC_PREFIX,
  DEMO_ONLY_ADAPTERS,
  MATCH_FIELDS,
  METRIC_IDS,
  SINGLETON_KINDS,
  metricDefinition,
  schemas,
  toolInputSchemas,
  type ConfigKind,
  type ValidationIssue,
  type AgentCardDocument,
  type ModelCatalogueDocument,
  type PolicySetDocument,
  type ToolCatalogueDocument,
  type OrganisationDocument,
  type BudgetsDocument,
  type RolesDocument,
  type DashboardDocument,
  type AgentPermissionsDocument,
  type PermissionsBoundaryDocument,
  type EvaluationTemplateDocument,
} from '@acp/contracts';
import { parseMarkdownDocument, ConfigParseError, type ParsedMarkdown } from './markdown';

const ajv = new Ajv2020({ allErrors: true, strict: true, allowUnionTypes: true, validateFormats: false });
const validators = new Map<string, ValidateFunction>();
for (const [kind, schema] of Object.entries(schemas)) validators.set(kind, ajv.compile(schema));
const toolInputValidators = new Map<string, ValidateFunction>();
for (const [ref, schema] of Object.entries(toolInputSchemas)) toolInputValidators.set(ref, ajv.compile(schema));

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
  return (errors ?? [])
    .filter((e) => e.keyword !== 'oneOf' || true)
    .map((e) => {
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
          warn(`/models/${i}/pricing`, 'pricing unknown: cost will be marked incomplete and budget-controlled production inference is blocked');
        }
        if (m.crossRegionInference && !(m.crossRegionDestinations?.length)) err(`/models/${i}/crossRegionDestinations`, 'cross-region inference requires disclosed destination regions');
        if (m.crossRegionInference && !m.inferenceProfileArn) err(`/models/${i}/inferenceProfileArn`, 'cross-region inference requires an explicitly approved inference profile');
      });
      break;
    }
    case 'PolicySet': {
      const d = fm as unknown as PolicySetDocument;
      for (const dup of duplicates(d.rules.map((r) => r.id))) err('/rules', `duplicate rule id "${dup}"`);
      const scope = d.scope ?? { level: 'enterprise' };
      if (scope.level === 'business_unit' && !scope.businessUnitId) err('/scope/businessUnitId', 'required for business_unit scope');
      if (scope.level === 'agent' && !scope.agentId) err('/scope/agentId', 'required for agent scope');
      if (scope.level === 'stage' && !scope.stage) err('/scope/stage', 'required for stage scope');
      d.rules.forEach((r, i) => {
        for (const [field, cond] of Object.entries(r.match as Record<string, unknown>)) {
          const expected = MATCH_FIELDS[field as keyof typeof MATCH_FIELDS];
          const values: unknown[] =
            typeof cond === 'object' && cond !== null
              ? 'equals' in cond
                ? [(cond as { equals: unknown }).equals]
                : 'in' in cond
                  ? (cond as { in: unknown[] }).in
                  : 'notIn' in cond
                    ? (cond as { notIn: unknown[] }).notIn
                    : []
              : [cond];
          for (const v of values) {
            if (typeof v !== expected) err(`/rules/${i}/match/${field}`, `${field} expects ${expected} values`);
          }
        }
        if (r.effect === 'require_approval' && r.action !== 'tool.invoke') err(`/rules/${i}/effect`, 'require_approval is only supported for tool.invoke in V1');
        if (r.approverRole && r.effect !== 'require_approval') err(`/rules/${i}/approverRole`, 'approverRole only applies to require_approval rules');
        if (r.expiresAt && !r.exceptionReference) warn(`/rules/${i}/exceptionReference`, 'expiring exceptions should cite an exception reference');
      });
      break;
    }
    case 'ToolCatalogue': {
      const d = fm as unknown as ToolCatalogueDocument;
      for (const dup of duplicates(d.tools.map((t) => t.id))) err('/tools', `duplicate tool id "${dup}"`);
      d.tools.forEach((t, i) => {
        const p = `/tools/${i}`;
        if (!toolInputValidators.has(t.inputSchemaRef)) err(`${p}/inputSchemaRef`, `unknown input schema "${t.inputSchemaRef}"`);
        const expected: Record<string, string[]> = {
          'fixture-read': ['read_only', 'draft_write', 'system_of_record_write'],
          // Classification may be more restrictive than the adapter, never less.
          'draft-outbox': ['draft_write', 'system_of_record_write'],
          'simulated-email': ['external_email'],
          'ses-email': ['external_email'],
          'synthetic-read': ['read_only'],
          'synthetic-write': ['draft_write', 'system_of_record_write'],
        };
        if (!expected[t.adapter]!.includes(t.capability)) err(`${p}/capability`, `adapter ${t.adapter} must be classified as ${expected[t.adapter]!.join(' or ')}`);
        if (t.adapter === 'ses-email') {
          if (t.stages.includes('sandbox')) err(`${p}/stages`, 'real email adapter cannot be available in sandbox');
          if (!t.sender) err(`${p}/sender`, 'ses-email requires a fixed verified sender address');
          if (!t.approval) err(`${p}/approval`, 'real outbound email requires an approval configuration');
          if (!t.allowedResourceIds?.length) err(`${p}/allowedResourceIds`, 'ses-email requires an allowlist of recipient addresses or @domains');
        }
        if (t.adapter === 'fixture-read' && !t.fixtureSet) err(`${p}/fixtureSet`, 'fixture-read requires a fixtureSet');
        if (t.secretArn && t.stages.includes('sandbox')) err(`${p}/secretArn`, 'tools with connector secrets cannot be available in sandbox');
      });
      break;
    }
    case 'Roles': {
      const d = fm as unknown as RolesDocument;
      for (const dup of duplicates(d.roles.map((r) => r.id))) err('/roles', `duplicate role "${dup}"`);
      for (const dup of duplicates(d.groupBindings.map((g) => g.group))) err('/groupBindings', `duplicate group "${dup}"`);
      d.roles.forEach((r, i) => {
        if (r.id === 'administrator' && (r.permissions.includes('approvals.decide') || r.permissions.includes('benefits.validate'))) {
          warn(`/roles/${i}/permissions`, 'administrator role should not approve outbound actions or validate benefits');
        }
      });
      break;
    }
    case 'Budgets': {
      const d = fm as unknown as BudgetsDocument;
      for (const dup of duplicates((d.budgets ?? []).map((b) => b.id))) err('/budgets', `duplicate budget id "${dup}"`);
      if (!d.confirmedByAdministrator) warn('/confirmedByAdministrator', 'budgets not confirmed: live inference stays blocked until an administrator confirms amounts');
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
    case 'EvaluationTemplate': {
      const d = fm as unknown as EvaluationTemplateDocument;
      for (const dup of duplicates(d.cases.map((c) => c.id))) err('/cases', `duplicate case id "${dup}"`);
      for (const req of d.acceptance.requiredCaseIds ?? []) if (!d.cases.some((c) => c.id === req)) err('/acceptance/requiredCaseIds', `unknown case "${req}"`);
      break;
    }
    case 'AgentPermissions': {
      const d = fm as unknown as AgentPermissionsDocument;
      d.grants.forEach((g, i) => {
        g.resources.forEach((r, j) => {
          if (r.includes('*')) err(`/grants/${i}/resources/${j}`, 'wildcard resources are not permitted');
          const service = r.split(':')[2];
          const expected = { 's3-read': 's3', 'dynamodb-read': 'dynamodb', 'sqs-consume': 'sqs' }[g.capability];
          if (service !== expected) err(`/grants/${i}/resources/${j}`, `${g.capability} requires ${expected} resource ARNs`);
        });
      });
      break;
    }
    case 'ScenarioProfile': {
      const d = fm as unknown as { id: string; agentId: string; tokens: { input: number[]; output: number[] }; modelCallsPerRun: number[]; history: { runsPerDay: number[] }; cadence: { activeHoursUtc?: number[] }; model: { fallback?: string | null; allowFallback: boolean } };
      if (d.id !== d.agentId) err('/id', 'scenario profile id must equal agentId');
      for (const [path, pair] of [['/tokens/input', d.tokens.input], ['/tokens/output', d.tokens.output], ['/modelCallsPerRun', d.modelCallsPerRun], ['/history/runsPerDay', d.history.runsPerDay]] as const) {
        if (pair[0]! > pair[1]!) err(path, 'range minimum exceeds maximum');
      }
      if (d.model.allowFallback && !d.model.fallback) err('/model/fallback', 'allowFallback requires an explicitly configured fallback model');
      break;
    }
    case 'PermissionsBoundary': {
      const d = fm as unknown as PermissionsBoundaryDocument;
      if (!d.allowedCapabilities.includes('acp-agent-api')) err('/allowedCapabilities', 'boundary must allow acp-agent-api');
      if (d.allowedCapabilities.includes('bedrock-default-project') && !d.allowedCapabilities.includes('bedrock-invoke')) err('/allowedCapabilities', 'bedrock-default-project requires bedrock-invoke');
      break;
    }
    case 'AgentCard': {
      const d = fm as unknown as AgentCardDocument;
      if (d.accessProfile !== 'registered' && !d.permissionsRef) warn('/permissionsRef', 'iam-managed agents should reference a permissions document');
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
  const id = kind === 'Release' ? `${String(fm.agentId)}@${String(fm.version)}` : typeof fm.id === 'string' ? fm.id : undefined;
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

export function validateToolInput(schemaRef: string, input: unknown): ValidationIssue[] {
  const v = toolInputValidators.get(schemaRef);
  if (!v) return [{ path: '/', message: `unknown input schema ${schemaRef}`, severity: 'error' }];
  if (v(input)) return [];
  return dedupeIssues(ajvIssues(v.errors));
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
  const tools = get<ToolCatalogueDocument>('tools');
  const budgets = get<BudgetsDocument>('budgets');
  const boundary = get<PermissionsBoundaryDocument>('permissions-boundary');
  for (const required of ['organisation', 'models', 'tools', 'budgets', 'roles', 'deployment', 'permissions-boundary']) {
    if (!documents.has(required)) err(`${required}`, `required document "${required}" is missing`);
  }
  const hasEnterprisePolicy = [...documents.values()].some(
    (d) => d.kind === 'PolicySet' && ((d.data as unknown as PolicySetDocument).scope?.level ?? 'enterprise') === 'enterprise',
  );
  if (!hasEnterprisePolicy) err('policy', 'at least one enterprise PolicySet is required');
  const unitIds = new Set(org?.businessUnits.map((b) => b.id) ?? []);
  const modelIds = new Set(models?.models.map((m) => m.id) ?? []);
  const toolIds = new Set(tools?.tools.map((t) => t.id) ?? []);
  const budgetIds = new Set(budgets?.budgets?.map((b) => b.id) ?? []);

  for (const [docId, doc] of documents) {
    if (doc.kind === 'PolicySet') {
      const p = doc.data as unknown as PolicySetDocument;
      if (p.scope?.businessUnitId && !unitIds.has(p.scope.businessUnitId)) err(`${docId}/scope/businessUnitId`, `unknown business unit "${p.scope.businessUnitId}"`);
      p.rules.forEach((r, i) => {
        const m = r.match as Record<string, unknown>;
        for (const [field, ids] of [['modelRef', modelIds], ['toolId', toolIds], ['businessUnitId', unitIds]] as const) {
          const cond = m[field];
          const values = typeof cond === 'string' ? [cond] : typeof cond === 'object' && cond !== null ? ((cond as { in?: string[]; notIn?: string[]; equals?: string }).in ?? (cond as { notIn?: string[] }).notIn ?? [(cond as { equals?: string }).equals]) : [];
          for (const v of values) if (typeof v === 'string' && !ids.has(v)) err(`${docId}/rules/${i}/match/${field}`, `dangling reference "${v}"`);
        }
      });
    }
    if (doc.kind === 'Roles') {
      const r = doc.data as unknown as RolesDocument;
      r.groupBindings.forEach((g, i) => g.businessUnits.forEach((u) => u !== '*' && !unitIds.has(u) && err(`${docId}/groupBindings/${i}`, `unknown business unit "${u}"`)));
    }
    if (doc.kind === 'AgentPermissions') {
      const ap = doc.data as unknown as AgentPermissionsDocument;
      ap.grants.forEach((g, i) => {
        if (boundary && !boundary.allowedCapabilities.includes(g.capability)) err(`${docId}/grants/${i}/capability`, `capability ${g.capability} exceeds the permissions boundary`);
      });
    }
  }
  const demoMode = (documents.get('deployment')?.data as { demoMode?: boolean } | undefined)?.demoMode === true;
  for (const [docId, doc] of documents) {
    if (doc.kind === 'ScenarioProfile') {
      if (!demoMode) err(docId, 'scenario profiles are only allowed in demo installations (deployment.demoMode: true)');
      const sp = doc.data as unknown as { steps: Array<{ toolId: string }>; model: { primary: string; fallback?: string | null } };
      sp.steps.forEach((st, i) => !toolIds.has(st.toolId) && err(`${docId}/steps/${i}/toolId`, `dangling tool reference "${st.toolId}"`));
      for (const m of [sp.model.primary, sp.model.fallback]) if (m && !modelIds.has(m)) err(`${docId}/model`, `dangling model reference "${m}"`);
    }
  }
  if (!demoMode) {
    tools?.tools.forEach((t, i) => {
      if (DEMO_ONLY_ADAPTERS.includes(t.adapter)) err(`tools/tools/${i}/adapter`, `adapter ${t.adapter} is only allowed in demo installations (deployment.demoMode: true)`);
    });
  }
  for (const card of agentCards) {
    const p = `agent-card.${card.id}`;
    if (!unitIds.has(card.businessUnitId)) err(`${p}/businessUnitId`, `unknown business unit "${card.businessUnitId}"`);
    card.modelRefs.forEach((m, i) => !modelIds.has(m) && err(`${p}/modelRefs/${i}`, `dangling model reference "${m}"`));
    card.toolRefs.forEach((t, i) => !toolIds.has(t) && err(`${p}/toolRefs/${i}`, `dangling tool reference "${t}"`));
    if (card.budgetRef && !budgetIds.has(card.budgetRef)) err(`${p}/budgetRef`, `dangling budget reference "${card.budgetRef}"`);
    if (card.permissionsRef && !documents.has(`permissions.${card.permissionsRef}`)) err(`${p}/permissionsRef`, `dangling permissions reference "${card.permissionsRef}"`);
    if (card.evaluationRef && !documents.has(`evaluation.${card.evaluationRef}`)) err(`${p}/evaluationRef`, `dangling evaluation reference "${card.evaluationRef}"`);
  }
  return issues;
}
