// SPDX-License-Identifier: Apache-2.0
// JSON Schema (draft 2020-12) definitions for every Markdown front-matter document.
// Source of truth: this file. `pnpm generate` emits schemas/*.schema.json and
// src/generated/config-types.ts. A unit test verifies the emitted files are current.
import { BENEFIT_TYPES, CURRENCIES, DATA_CATEGORIES, EMAIL_PATTERN, ID_PATTERN, RISK_LEVELS, RULE_IDS, USE_CASE_TYPES } from './vocabulary';

type Schema = Record<string, unknown>;

const id: Schema = { type: 'string', pattern: ID_PATTERN };
const name: Schema = { type: 'string', minLength: 1, maxLength: 200 };
const text: Schema = { type: 'string', maxLength: 2000 };
const micros: Schema = { type: 'integer', minimum: 0, maximum: 1_000_000_000_000_000 };
const enumOf = (values: readonly string[]): Schema => ({ type: 'string', enum: [...values] });
const arrayOf = (items: Schema, maxItems = 200, extra: Schema = {}): Schema => ({
  type: 'array',
  items,
  maxItems,
  ...extra,
});
const range = (minimum: number, maximum: number): Schema => arrayOf({ type: 'integer', minimum, maximum }, 2, { minItems: 2 });
const obj = (properties: Record<string, Schema>, required: string[], extra: Schema = {}): Schema => ({
  type: 'object',
  additionalProperties: false,
  properties,
  required,
  ...extra,
});
const header = (kind: string): Record<string, Schema> => ({
  kind: { const: kind },
  schemaVersion: { const: 1 },
});

export const schemas: Record<string, Schema> = {
  Organisation: obj(
    {
      ...header('Organisation'),
      name,
      currency: enumOf(CURRENCIES),
      businessUnits: arrayOf(obj({ id, name }, ['id', 'name']), 100, { minItems: 1 }),
    },
    ['kind', 'schemaVersion', 'name', 'currency', 'businessUnits'],
  ),

  /** One AI use case: a licence, a tool, a feature inside an application, an agent or something built in-house. */
  UseCaseCard: obj(
    {
      ...header('UseCaseCard'),
      id,
      name,
      type: enumOf(USE_CASE_TYPES),
      /** The company the AI comes from, e.g. "Microsoft", or "Built in-house". */
      provider: { type: 'string', minLength: 1, maxLength: 100 },
      /** The product or application it is part of, e.g. "Microsoft 365 Copilot". */
      product: { type: 'string', maxLength: 200 },
      businessUnitId: id,
      ownerName: { type: 'string', maxLength: 200 },
      ownerEmail: { type: 'string', maxLength: 320, pattern: EMAIL_PATTERN },
      technicalContact: { type: 'string', maxLength: 200 },
      risk: enumOf(RISK_LEVELS),
      purpose: text,
      /** Who uses it, in the organisation's own words, e.g. "Ward nurses on night shift". */
      usedBy: { type: 'string', maxLength: 200 },
      dataCategories: arrayOf(enumOf(DATA_CATEGORIES), DATA_CATEGORIES.length, { uniqueItems: true }),
      limitations: text,
      benefitMethod: enumOf(BENEFIT_TYPES),
      /** Link to this use case's record in a technical registry or the provider's admin console. */
      recordUrl: { type: 'string', maxLength: 500, pattern: '^https://' },
      tags: arrayOf({ type: 'string', pattern: '^[a-z0-9][a-z0-9:_-]{0,62}$' }, 20),
    },
    ['kind', 'schemaVersion', 'id', 'name', 'type', 'provider', 'businessUnitId', 'risk', 'purpose', 'dataCategories'],
  ),

  Budgets: obj(
    {
      ...header('Budgets'),
      organisationMonthlyLimitMicros: micros,
      defaultUseCaseMonthlyLimitMicros: micros,
      alertThresholdPercent: { type: 'integer', minimum: 1, maximum: 100 },
      useCases: arrayOf(obj({ useCaseId: id, monthlyLimitMicros: micros }, ['useCaseId', 'monthlyLimitMicros']), 1000),
    },
    ['kind', 'schemaVersion', 'organisationMonthlyLimitMicros', 'defaultUseCaseMonthlyLimitMicros'],
  ),

  /** Which rules are switched on. A rule not listed keeps its default. */
  Rules: obj(
    {
      ...header('Rules'),
      rules: arrayOf(obj({ id: enumOf(RULE_IDS), enabled: { type: 'boolean' } }, ['id', 'enabled']), RULE_IDS.length),
    },
    ['kind', 'schemaVersion', 'rules'],
  ),

  /** Synthetic activity profile for one demo use case: it shapes the fictional history a demo workspace starts with. */
  ScenarioProfile: obj(
    {
      ...header('ScenarioProfile'),
      id,
      useCaseId: id,
      description: text,
      seed: { type: 'integer', minimum: 1, maximum: 2147483647 },
      /** Months of history, ending with the demo's "as of" month. */
      months: { type: 'integer', minimum: 1, maximum: 24 },
      usesPerMonth: range(0, 1_000_000),
      activeUsers: range(0, 100_000),
      monthlyCostMicros: range(0, 1_000_000_000_000),
      /** Month-on-month growth in uses, for a believable trend. */
      growthPercent: { type: 'integer', minimum: -50, maximum: 100 },
    },
    ['kind', 'schemaVersion', 'id', 'useCaseId', 'seed', 'months', 'usesPerMonth', 'activeUsers', 'monthlyCostMicros'],
  ),
};

export const SCHEMA_IDS = Object.keys(schemas);

export const withSchemaMeta = (kind: string, schema: Schema): Schema => ({
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: `https://agentcontrolplane.app/schemas/v1/${kind}.schema.json`,
  title: kind,
  ...schema,
});
