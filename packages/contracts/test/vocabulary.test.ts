// SPDX-License-Identifier: Apache-2.0
// The fixed lists (rules, metrics, executive views, document kinds) have to agree with one another: a view may
// only show a metric that exists, grouped in a way that metric supports.
import { describe, expect, it } from 'vitest';
import { DASHBOARDS } from '../src/dashboards';
import { INDEX_NAMES, INSTALLATION_NAME_PATTERN, STACKS, TABLE_NAMES, opsFunctionName, physicalTableName, stackName, tablePrefix } from '../src/deployment';
import { METRIC_DEFINITIONS, METRIC_IDS, metricDefinition } from '../src/metric-definitions';
import { schemas, SCHEMA_IDS, withSchemaMeta } from '../src/schemas';
import {
  APPROVAL_KINDS,
  BENEFIT_TYPES,
  CONFIG_KINDS,
  DASHBOARD_ROLES,
  DATA_CATEGORIES,
  DATE_PRESETS,
  EMAIL_REGEX,
  EXCEPTION_RULES,
  GROUP_BY,
  ID_REGEX,
  KIND_DOC_PREFIX,
  LIMITS,
  MONTH_REGEX,
  REASON_CODES,
  RISK_LEVELS,
  RULE_DEFINITIONS,
  RULE_IDS,
  SENSITIVE_DATA_CATEGORIES,
  SETUP_STEPS,
  SINGLETON_KINDS,
  USE_CASE_STATES,
  USE_CASE_TYPES,
  USE_CASE_TYPE_LABELS,
  WIDGET_TYPES,
  WORKSPACE_ID_REGEX,
  ruleDefinition,
} from '../src/vocabulary';

const unique = (xs: readonly string[]) => new Set(xs).size === xs.length;

describe('rules', () => {
  it('there is one definition for each rule id, in the same order', () => {
    expect(RULE_DEFINITIONS.map((r) => r.id)).toEqual([...RULE_IDS]);
    expect(unique(RULE_IDS)).toBe(true);
    expect(RULE_IDS).toHaveLength(10);
    for (const id of RULE_IDS) expect(id).toMatch(/^[a-z][a-z_]+$/);
  });

  it('each rule says in plain words what it does and who applies it', () => {
    expect(unique(RULE_DEFINITIONS.map((r) => r.label))).toBe(true);
    for (const r of RULE_DEFINITIONS) {
      expect(r.label.length, r.id).toBeGreaterThan(10);
      expect(r.description.length, r.id).toBeGreaterThan(30);
      expect(r.description.endsWith('.'), r.id).toBe(true);
      expect(['register', 'declared']).toContain(r.appliedBy);
      expect(typeof r.defaultEnabled).toBe('boolean');
    }
    // A rule this register cannot apply has to say so.
    for (const r of RULE_DEFINITIONS.filter((x) => x.appliedBy === 'declared')) expect(r.description, r.id).toMatch(/cannot stop/);
  });

  it('every rule starts switched on except the extra Finance sign-off', () => {
    expect(RULE_DEFINITIONS.filter((r) => !r.defaultEnabled).map((r) => r.id)).toEqual(['finance_signs_off']);
  });

  it('exceptions can be asked for only against rules that flag rather than block', () => {
    expect(EXCEPTION_RULES.length).toBeGreaterThan(0);
    for (const id of EXCEPTION_RULES) expect(ruleDefinition(id)).toMatchObject({ appliedBy: 'declared' });
    expect(ruleDefinition('owner_required')).toMatchObject({ id: 'owner_required', appliedBy: 'register' });
    expect(ruleDefinition('no_such_rule')).toBeUndefined();
    expect(ruleDefinition('__proto__')).toBeUndefined();
  });

  it('the Rules document accepts exactly these ids, each at most once', () => {
    const rules = (schemas.Rules as { properties: { rules: { maxItems: number; items: { properties: { id: { enum: string[] } } } } } }).properties.rules;
    expect(rules.items.properties.id.enum).toEqual([...RULE_IDS]);
    expect(rules.maxItems).toBe(RULE_IDS.length);
  });
});

describe('metrics', () => {
  it('have unique ids and labels, a unit, and group only by known dimensions', () => {
    expect(METRIC_IDS).toEqual(METRIC_DEFINITIONS.map((m) => m.id));
    expect(unique(METRIC_IDS)).toBe(true);
    expect(unique(METRIC_DEFINITIONS.map((m) => m.label))).toBe(true);
    for (const m of METRIC_DEFINITIONS) {
      expect(m.id).toMatch(/^[a-z][a-z_]+$/);
      expect(['count', 'percent', 'money', 'hours']).toContain(m.unit);
      expect(['sum', 'ratio', 'snapshot']).toContain(m.aggregation);
      expect(m.definition.length, m.id).toBeGreaterThan(15);
      for (const g of m.groupable) expect(GROUP_BY, `${m.id}: ${g}`).toContain(g);
      expect(unique(m.groupable), m.id).toBe(true);
    }
    expect(metricDefinition('ai_cost')).toMatchObject({ unit: 'money', aggregation: 'sum' });
    expect(metricDefinition('nope')).toBeUndefined();
    expect(metricDefinition('toString')).toBeUndefined();
  });

  it('a count of the register as it stands is never spread over months', () => {
    for (const m of METRIC_DEFINITIONS.filter((x) => x.aggregation === 'snapshot')) expect(m.groupable, m.id).not.toContain('month');
    // Benefits belong to a use case and a business unit; they are not attributed to a provider, kind or risk.
    for (const id of ['claimed_benefit', 'validated_benefit', 'realised_benefit', 'net_benefit', 'return_on_cost']) {
      expect(metricDefinition(id)!.groupable, id).toEqual(['month', 'use_case', 'business_unit']);
    }
  });

  it('say plainly what recorded cost is and is not', () => {
    expect(metricDefinition('ai_cost')!.definition).toMatch(/not reconciled to a provider bill/);
    expect(metricDefinition('connected_coverage')!.definition).toMatch(/only declared count as not covered/);
    expect(metricDefinition('active_users')!.definition).toMatch(/counts twice/);
  });
});

describe('the executive views', () => {
  it('there is one for each role that has one, asking a question over a known period', () => {
    expect(Object.keys(DASHBOARDS).sort()).toEqual([...DASHBOARD_ROLES].sort());
    for (const role of DASHBOARD_ROLES) {
      const d = DASHBOARDS[role];
      expect(d.id).toBe(role);
      expect(d.title.length).toBeGreaterThan(3);
      expect(d.question.endsWith('?'), role).toBe(true);
      expect(DATE_PRESETS).toContain(d.period);
      expect(d.widgets.length).toBeGreaterThan(3);
      expect(unique(d.widgets.map((w) => w.title)), role).toBe(true);
    }
    expect(unique(DASHBOARD_ROLES.map((r) => DASHBOARDS[r].title))).toBe(true);
  });

  it('every figure shown is a metric that exists', () => {
    for (const role of DASHBOARD_ROLES) {
      for (const w of DASHBOARDS[role].widgets) {
        expect(WIDGET_TYPES).toContain(w.type);
        expect(w.metrics.length, w.title).toBeGreaterThan(0);
        expect(unique(w.metrics), w.title).toBe(true);
        for (const id of w.metrics) expect(METRIC_IDS, `${role} / ${w.title}: ${id}`).toContain(id);
      }
    }
  });

  it('a single figure shows one metric; a chart or table is grouped in a way each of its metrics supports', () => {
    for (const role of DASHBOARD_ROLES) {
      for (const w of DASHBOARDS[role].widgets) {
        if (w.type === 'kpi') {
          expect(w.metrics, w.title).toHaveLength(1);
          expect(w.groupBy, w.title).toBeUndefined();
          expect(w.limit, w.title).toBeUndefined();
          continue;
        }
        expect(GROUP_BY, `${role} / ${w.title}`).toContain(w.groupBy);
        for (const id of w.metrics) expect(metricDefinition(id)!.groupable, `${role} / ${w.title}: ${id} by ${w.groupBy}`).toContain(w.groupBy);
        if (w.type === 'line') expect(w.groupBy, w.title).toBe('month');
        if (w.limit !== undefined) expect(w.limit).toBeGreaterThan(0);
        // One chart or table never mixes units on one axis, except a table (columns) and cost beside benefit.
        if (w.type === 'bar') expect(new Set(w.metrics.map((id) => metricDefinition(id)!.unit)).size, w.title).toBe(1);
      }
    }
  });

  it('a single figure carries the label of its metric unless the view says why not', () => {
    const renamed: string[] = [];
    for (const role of DASHBOARD_ROLES) {
      for (const w of DASHBOARDS[role].widgets.filter((x) => x.type === 'kpi')) {
        if (w.title !== metricDefinition(w.metrics[0]!)!.label) renamed.push(`${role}: ${w.title}`);
      }
    }
    expect(renamed).toEqual([]);
  });
});

describe('documents kept as Markdown', () => {
  it('there is a schema and an id prefix for each kind, and nothing else', () => {
    expect(SCHEMA_IDS.sort()).toEqual([...CONFIG_KINDS].sort());
    expect(Object.keys(KIND_DOC_PREFIX).sort()).toEqual([...CONFIG_KINDS].sort());
    expect(unique(Object.values(KIND_DOC_PREFIX))).toBe(true);
    for (const prefix of Object.values(KIND_DOC_PREFIX)) expect(prefix).toMatch(/^[a-z][a-z-]*$/);
    for (const kind of SINGLETON_KINDS) expect(CONFIG_KINDS).toContain(kind);
    expect([...SINGLETON_KINDS].sort()).toEqual(['Budgets', 'Organisation', 'Rules']);
  });

  it('every schema is closed, names its kind and version, and requires both', () => {
    for (const kind of CONFIG_KINDS) {
      const s = schemas[kind] as { type: string; additionalProperties: boolean; required: string[]; properties: Record<string, { const?: unknown }> };
      expect(s.type).toBe('object');
      expect(s.additionalProperties, kind).toBe(false);
      expect(s.properties.kind!.const).toBe(kind);
      expect(s.properties.schemaVersion!.const).toBe(1);
      expect(s.required).toEqual(expect.arrayContaining(['kind', 'schemaVersion']));
      for (const r of s.required) expect(Object.keys(s.properties), `${kind}.${r}`).toContain(r);
      const meta = withSchemaMeta(kind, s) as { $schema: string; $id: string; title: string };
      expect(meta.$schema).toBe('https://json-schema.org/draft/2020-12/schema');
      expect(meta.$id.endsWith(`/schemas/v1/${kind}.schema.json`)).toBe(true);
      expect(meta.title).toBe(kind);
    }
  });

  it('nested objects are closed too: a document cannot carry fields nobody defined', () => {
    const open: string[] = [];
    const walk = (node: unknown, path: string) => {
      if (Array.isArray(node)) return node.forEach((n, i) => walk(n, `${path}[${i}]`));
      if (!node || typeof node !== 'object') return;
      const o = node as Record<string, unknown>;
      if (o.type === 'object' && o.additionalProperties !== false) open.push(path);
      for (const [k, v] of Object.entries(o)) walk(v, `${path}/${k}`);
    };
    walk(schemas, '');
    expect(open).toEqual([]);
  });

  it('a card uses the shared vocabularies', () => {
    const card = (schemas.UseCaseCard as { properties: Record<string, { enum?: string[]; items?: { enum?: string[] }; pattern?: string }> }).properties;
    expect(card.type!.enum).toEqual([...USE_CASE_TYPES]);
    expect(card.risk!.enum).toEqual([...RISK_LEVELS]);
    expect(card.dataCategories!.items!.enum).toEqual([...DATA_CATEGORIES]);
    expect(card.benefitMethod!.enum).toEqual([...BENEFIT_TYPES]);
    expect(card.recordUrl!.pattern).toBe('^https://');
    // A card holds labels about a use case, never prompts, outputs or credentials.
    for (const field of Object.keys(card)) expect(field).not.toMatch(/prompt|secret|password|token|apiKey|credential/i);
  });
});

describe('shared lists and patterns', () => {
  it('lists have no repeats', () => {
    for (const list of [USE_CASE_STATES, USE_CASE_TYPES, RISK_LEVELS, DATA_CATEGORIES, BENEFIT_TYPES, REASON_CODES, CONFIG_KINDS, DATE_PRESETS, GROUP_BY, WIDGET_TYPES, SETUP_STEPS, APPROVAL_KINDS, DASHBOARD_ROLES]) {
      expect(unique(list as readonly string[]), list.join(',')).toBe(true);
    }
    expect(Object.keys(USE_CASE_TYPE_LABELS).sort()).toEqual([...USE_CASE_TYPES].sort());
    for (const c of SENSITIVE_DATA_CATEGORIES) expect(DATA_CATEGORIES).toContain(c);
    expect([...USE_CASE_STATES]).toEqual(['idea', 'assessed', 'approved', 'live', 'paused', 'retired']);
    for (const code of REASON_CODES) expect(code).toMatch(/^[a-z_]+$/);
  });

  it('ids, months, email addresses and workspace ids have one shape each', () => {
    for (const ok of ['a', 'visit-notes', 'x1', 'a'.repeat(63)]) expect(ID_REGEX.test(ok), ok).toBe(true);
    for (const bad of ['', 'A', '1a', '-a', 'a_b', 'a b', 'a/b', 'a'.repeat(64), 'a\n', 'visit.notes', '../a']) expect(ID_REGEX.test(bad), JSON.stringify(bad)).toBe(false);
    for (const ok of ['2026-01', '2026-12', '1999-09']) expect(MONTH_REGEX.test(ok), ok).toBe(true);
    for (const bad of ['2026-00', '2026-13', '2026-1', '26-01', '2026-01-01', '2026/01', ' 2026-01']) expect(MONTH_REGEX.test(bad), bad).toBe(false);
    for (const ok of ['a@example.org', 'first.last+tag@sub.example.org']) expect(EMAIL_REGEX.test(ok), ok).toBe(true);
    for (const bad of ['', 'a', 'a@b', '@example.org', 'a@@example.org', 'a b@example.org', 'a@example.org ', 'a@example.o', `${'a'.repeat(65)}@example.org`]) expect(EMAIL_REGEX.test(bad), bad).toBe(false);
    expect(WORKSPACE_ID_REGEX.test('a'.repeat(20))).toBe(true);
    expect(WORKSPACE_ID_REGEX.test('01hx'.repeat(10))).toBe(true);
    for (const bad of ['', 'a'.repeat(19), 'a'.repeat(41), 'A'.repeat(20), `${'a'.repeat(20)}#`, `../${'a'.repeat(20)}`, `${'a'.repeat(20)}\n`]) expect(WORKSPACE_ID_REGEX.test(bad), JSON.stringify(bad)).toBe(false);
  });

  it('limits are positive and the default page fits in the largest', () => {
    for (const [name, value] of Object.entries(LIMITS)) expect(value, name).toBeGreaterThan(0);
    expect(LIMITS.pageSizeDefault).toBeLessThanOrEqual(LIMITS.pageSizeMax);
    expect(LIMITS.configDocumentBytes).toBeLessThan(LIMITS.requestBodyBytes);
  });
});

describe('deployment names', () => {
  it('are derived from the installation name', () => {
    expect([...TABLE_NAMES]).toEqual(['registry', 'config', 'ledger', 'audit']);
    expect(tablePrefix('prod')).toBe('acp-prod-');
    expect(physicalTableName('prod', 'audit')).toBe('acp-prod-audit');
    expect(stackName('prod', 'application')).toBe('prod-application');
    expect(opsFunctionName('prod')).toBe('acp-prod-ops');
    expect([...STACKS]).toEqual(['foundation', 'application', 'console']);
    for (const ok of ['acp', 'prod-eu1', 'a1']) expect(INSTALLATION_NAME_PATTERN.test(ok), ok).toBe(true);
    for (const bad of ['', 'a', 'Prod', '1prod', 'prod_eu', 'a'.repeat(22), 'prod/eu']) expect(INSTALLATION_NAME_PATTERN.test(bad), bad).toBe(false);
  });

  it('index names are long enough to deploy', () => {
    expect(INDEX_NAMES).toEqual({ gsi1: 'gsi1', ws: 'workspace' });
    for (const name of Object.values(INDEX_NAMES)) expect(name.length).toBeGreaterThanOrEqual(3);
  });
});
