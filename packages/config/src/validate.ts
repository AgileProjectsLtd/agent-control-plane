// SPDX-License-Identifier: Apache-2.0
import { Ajv2020, type ErrorObject, type ValidateFunction } from 'ajv/dist/2020.js';
import {
  CONFIG_KINDS,
  KIND_DOC_PREFIX,
  SINGLETON_KINDS,
  schemas,
  type ConfigKind,
  type ValidationIssue,
  type UseCaseCardDocument,
  type OrganisationDocument,
  type BudgetsDocument,
  type RulesDocument,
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
    if (e.keyword === 'additionalProperties') {
      // The name is the sender's own text: it is repeated only when it looks like a field name.
      const name = String((e.params as { additionalProperty: string }).additionalProperty);
      message = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/.test(name) ? `unknown field "${name}"` : 'unknown field';
    }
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
  switch (kind) {
    case 'Organisation': {
      const d = fm as unknown as OrganisationDocument;
      for (const dup of duplicates(d.businessUnits.map((b) => b.id))) err('/businessUnits', `duplicate business unit id "${dup}"`);
      break;
    }
    case 'Budgets': {
      const d = fm as unknown as BudgetsDocument;
      for (const dup of duplicates((d.useCases ?? []).map((b) => b.useCaseId))) err('/useCases', `more than one limit for use case "${dup}"`);
      break;
    }
    case 'Rules': {
      const d = fm as unknown as RulesDocument;
      for (const dup of duplicates(d.rules.map((r) => r.id))) err('/rules', `rule "${dup}" is listed twice`);
      break;
    }
    case 'ScenarioProfile': {
      const d = fm as unknown as { id: string; useCaseId: string; usesPerMonth: number[]; activeUsers: number[]; monthlyCostMicros: number[] };
      if (d.id !== d.useCaseId) err('/id', 'scenario profile id must equal useCaseId');
      for (const [path, pair] of [['/usesPerMonth', d.usesPerMonth], ['/activeUsers', d.activeUsers], ['/monthlyCostMicros', d.monthlyCostMicros]] as const) {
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

/** The singleton documents every workspace must have. */
export const REQUIRED_DOCUMENTS = ['organisation', 'budgets', 'rules'] as const;

/**
 * Validates referential integrity across a candidate snapshot of documents (by docId).
 * Use-case cards supplied in `useCaseCards` are checked against the snapshot.
 */
export function validateSnapshot(documents: Map<string, ValidatedDocument>, useCaseCards: UseCaseCardDocument[] = []): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const err = (path: string, message: string) => issues.push({ path, message, severity: 'error' });
  const get = <T>(docId: string) => documents.get(docId)?.data as T | undefined;
  for (const required of REQUIRED_DOCUMENTS) {
    if (!documents.has(required)) err(`${required}`, `required document "${required}" is missing`);
  }
  for (const [docId, doc] of documents) {
    if (doc.kind === 'ScenarioProfile') err(docId, 'scenario profiles belong to demo content files, not to a workspace');
  }
  const unitIds = new Set(get<OrganisationDocument>('organisation')?.businessUnits.map((b) => b.id) ?? []);
  for (const card of useCaseCards) {
    if (!unitIds.has(card.businessUnitId)) err(`use-case-card.${card.id}/businessUnitId`, `unknown business unit "${card.businessUnitId}"`);
  }
  return issues;
}
