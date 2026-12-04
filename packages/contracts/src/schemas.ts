// SPDX-License-Identifier: Apache-2.0
// JSON Schema (draft 2020-12) definitions for every Markdown front-matter document.
// Source of truth: this file. `pnpm generate` emits schemas/*.schema.json and
// src/generated/config-types.ts. A unit test verifies the emitted files are current.
import {
  BUILTIN_ROLES,
  DASHBOARD_ROLES,
  DATE_PRESETS,
  GROUP_BY,
  ID_PATTERN,
  MODEL_PROVIDERS,
  PERMISSIONS,
  RISK_LEVELS,
  STAGES,
  WEIGHT_AVAILABILITY,
  WIDGET_TYPES,
  BENEFIT_TYPES,
} from './vocabulary';

type Schema = Record<string, unknown>;

const id: Schema = { type: 'string', pattern: ID_PATTERN };
const name: Schema = { type: 'string', minLength: 1, maxLength: 200 };
const text: Schema = { type: 'string', maxLength: 2000 };
const microUsd: Schema = { type: 'integer', minimum: 0, maximum: 1_000_000_000_000_000 };
const nullableMicroUsd: Schema = { type: ['integer', 'null'], minimum: 0, maximum: 1_000_000_000_000 };
const jurisdiction: Schema = { type: 'string', pattern: '^([A-Z]{2}|EU|unknown)$' };
const isoDate: Schema = { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' };
const enumOf = (values: readonly string[]): Schema => ({ type: 'string', enum: [...values] });
const arrayOf = (items: Schema, maxItems = 200, extra: Schema = {}): Schema => ({
  type: 'array',
  items,
  maxItems,
  ...extra,
});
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
      id: { const: 'default' },
      name,
      currency: { const: 'USD' },
      timezone: { type: 'string', pattern: '^[A-Za-z_]+(/[A-Za-z0-9_+-]+){0,2}$|^UTC$' },
      businessUnits: arrayOf(obj({ id, name }, ['id', 'name']), 100, { minItems: 1 }),
      requireIndependentConfigApprover: { type: 'boolean' },
      requireIndependentBenefitValidator: { type: 'boolean' },
    },
    ['kind', 'schemaVersion', 'id', 'name', 'currency', 'timezone', 'businessUnits'],
  ),

  AgentCard: obj(
    {
      ...header('AgentCard'),
      id,
      name,
      businessUnitId: id,
      businessOwnerUserId: { type: 'string', minLength: 1, maxLength: 128, pattern: '^[A-Za-z0-9@._+-]+$' },
      technicalOwnerUserId: { type: 'string', minLength: 1, maxLength: 128, pattern: '^[A-Za-z0-9@._+-]+$' },
      risk: enumOf(RISK_LEVELS),
      purpose: text,
      modelRefs: arrayOf(id, 20, { uniqueItems: true }),
      budgetRef: id,
      successMetric: { type: 'string', pattern: '^[a-z][a-z0-9_]{0,62}$' },
      benefitMethod: enumOf(BENEFIT_TYPES),
      tags: arrayOf({ type: 'string', pattern: '^[a-z0-9][a-z0-9:_-]{0,62}$' }, 20),
    },
    [
      'kind',
      'schemaVersion',
      'id',
      'name',
      'businessUnitId',
      'risk',
      'purpose',
      'modelRefs',
    ],
  ),

  ModelCatalogue: obj(
    {
      ...header('ModelCatalogue'),
      models: arrayOf(
        obj(
          {
            id,
            displayName: name,
            provider: enumOf(MODEL_PROVIDERS),
            modelId: { type: 'string', minLength: 1, maxLength: 256, pattern: '^[A-Za-z0-9._:/-]+$' },
            inferenceProfileArn: { type: ['string', 'null'] },
            inferenceRegion: { type: 'string', pattern: '^[a-z]{2}(-[a-z]+)+-\\d$' },
            crossRegionInference: { type: 'boolean' },
            crossRegionDestinations: arrayOf({ type: 'string', pattern: '^[a-z]{2}(-[a-z]+)+-\\d$' }, 20),
            developer: { type: 'string', maxLength: 100 },
            originJurisdiction: jurisdiction,
            hostingJurisdictions: arrayOf(jurisdiction, 20),
            weightAvailability: enumOf(WEIGHT_AVAILABILITY),
            enabled: { type: 'boolean' },
            maxInputTokens: { type: 'integer', minimum: 1, maximum: 10_000_000 },
            maxOutputTokens: { type: 'integer', minimum: 1, maximum: 1_000_000 },
            pricing: obj(
              {
                currency: { const: 'USD' },
                inputMicroUsdPerMillionTokens: nullableMicroUsd,
                outputMicroUsdPerMillionTokens: nullableMicroUsd,
                cacheReadMicroUsdPerMillionTokens: nullableMicroUsd,
                cacheWriteMicroUsdPerMillionTokens: nullableMicroUsd,
                sourceUrl: { type: ['string', 'null'], maxLength: 500, pattern: '^https://' },
                effectiveDate: { oneOf: [isoDate, { type: 'null' }] },
              },
              ['currency', 'inputMicroUsdPerMillionTokens', 'outputMicroUsdPerMillionTokens', 'sourceUrl', 'effectiveDate'],
            ),
          },
          [
            'id',
            'provider',
            'modelId',
            'inferenceRegion',
            'originJurisdiction',
            'hostingJurisdictions',
            'weightAvailability',
            'enabled',
            'pricing',
          ],
        ),
        100,
      ),
    },
    ['kind', 'schemaVersion', 'models'],
  ),

  Budgets: obj(
    {
      ...header('Budgets'),
      organisationMonthlyLimitMicroUsd: microUsd,
      defaults: obj(
        {
          production: obj({ monthlyLimitMicroUsd: microUsd }, ['monthlyLimitMicroUsd']),
          sandbox: obj({ monthlyLimitMicroUsd: microUsd }, ['monthlyLimitMicroUsd']),
        },
        ['production', 'sandbox'],
      ),
      dailyAlertThresholdPercent: { type: 'integer', minimum: 1, maximum: 100 },
      budgets: arrayOf(
        obj(
          {
            id,
            production: obj({ monthlyLimitMicroUsd: microUsd }, ['monthlyLimitMicroUsd']),
            sandbox: obj({ monthlyLimitMicroUsd: microUsd }, ['monthlyLimitMicroUsd']),
          },
          ['id'],
        ),
        200,
      ),
    },
    ['kind', 'schemaVersion', 'organisationMonthlyLimitMicroUsd', 'defaults'],
  ),

  Roles: obj(
    {
      ...header('Roles'),
      roles: arrayOf(
        obj(
          {
            id: enumOf(BUILTIN_ROLES),
            description: text,
            permissions: arrayOf(enumOf(PERMISSIONS), PERMISSIONS.length, { uniqueItems: true }),
            ownedAgentsOnly: { type: 'boolean' },
          },
          ['id', 'permissions'],
        ),
        BUILTIN_ROLES.length,
      ),
      groupBindings: arrayOf(
        obj(
          {
            group: { type: 'string', pattern: '^[A-Za-z0-9_.-]{1,128}$' },
            roles: arrayOf(enumOf(BUILTIN_ROLES), BUILTIN_ROLES.length, { minItems: 1, uniqueItems: true }),
            businessUnits: arrayOf({ type: 'string', pattern: '^([a-z][a-z0-9-]{0,62}|\\*)$' }, 100, {
              minItems: 1,
            }),
          },
          ['group', 'roles', 'businessUnits'],
        ),
        100,
      ),
    },
    ['kind', 'schemaVersion', 'roles', 'groupBindings'],
  ),

  Dashboard: obj(
    {
      ...header('Dashboard'),
      id: enumOf(DASHBOARD_ROLES),
      requiredRole: enumOf(DASHBOARD_ROLES),
      title: name,
      period: enumOf(DATE_PRESETS),
      stage: enumOf(['production', 'sandbox', 'combined']),
      widgets: arrayOf(
        obj(
          {
            type: enumOf(WIDGET_TYPES),
            metric: { type: 'string', pattern: '^[a-z][a-z0-9_]{0,62}$' },
            metrics: arrayOf({ type: 'string', pattern: '^[a-z][a-z0-9_]{0,62}$' }, 10, { minItems: 1 }),
            title: name,
            groupBy: enumOf(GROUP_BY),
            limit: { type: 'integer', minimum: 1, maximum: 50 },
          },
          ['type'],
        ),
        30,
        { minItems: 1 },
      ),
    },
    ['kind', 'schemaVersion', 'id', 'requiredRole', 'period', 'stage', 'widgets'],
  ),

  DeploymentSettings: obj(
    {
      ...header('DeploymentSettings'),
      installationName: { type: 'string', pattern: '^[a-z][a-z0-9-]{1,30}$' },
      region: { type: 'string', pattern: '^[a-z]{2}(-[a-z]+)+-\\d$' },
      stageLabel: enumOf(['dev', 'uat', 'prod']),
      demoMode: { type: 'boolean' },
      logRetentionDays: { type: 'integer', enum: [7, 14, 30, 60, 90, 180, 365] },
      retention: obj(
        {
          runSummaryDays: { type: 'integer', minimum: 90, maximum: 3650 },
          auditDays: { type: 'integer', minimum: 365, maximum: 3650 },
        },
        ['runSummaryDays', 'auditDays'],
      ),
      aggregationIntervalMinutes: { type: 'integer', minimum: 1, maximum: 60 },
    },
    ['kind', 'schemaVersion', 'installationName', 'region', 'stageLabel', 'demoMode', 'retention'],
  ),

  /** Synthetic activity profile for one demo use case: it shapes the fictional history a demo workspace starts with. */
  ScenarioProfile: obj(
    {
      ...header('ScenarioProfile'),
      id,
      agentId: id,
      description: text,
      seed: { type: 'integer', minimum: 1, maximum: 2147483647 },
      stage: enumOf(STAGES),
      model: obj({ primary: id }, ['primary']),
      modelCallsPerRun: arrayOf({ type: 'integer', minimum: 0, maximum: 10 }, 2, { minItems: 2 }),
      tokens: obj(
        {
          input: arrayOf({ type: 'integer', minimum: 1, maximum: 200000 }, 2, { minItems: 2 }),
          output: arrayOf({ type: 'integer', minimum: 1, maximum: 8192 }, 2, { minItems: 2 }),
        },
        ['input', 'output'],
      ),
      probabilities: obj(
        {
          technical: { type: 'integer', minimum: 0, maximum: 100 },
          functional: { type: 'integer', minimum: 0, maximum: 100 },
          business: { type: 'integer', minimum: 0, maximum: 100 },
          humanReview: { type: 'integer', minimum: 0, maximum: 100 },
        },
        ['technical', 'functional', 'business'],
      ),
      history: obj(
        {
          days: { type: 'integer', minimum: 0, maximum: 90 },
          runsPerDay: arrayOf({ type: 'integer', minimum: 0, maximum: 2000 }, 2, { minItems: 2 }),
        },
        ['days', 'runsPerDay'],
      ),
    },
    ['kind', 'schemaVersion', 'id', 'agentId', 'seed', 'stage', 'model', 'modelCallsPerRun', 'tokens', 'probabilities', 'history'],
  ),
};

export const SCHEMA_IDS = Object.keys(schemas);

export const withSchemaMeta = (kind: string, schema: Schema): Schema => ({
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: `https://agentcontrolplane.app/schemas/v1/${kind}.schema.json`,
  title: kind,
  ...schema,
});
