// SPDX-License-Identifier: Apache-2.0
// JSON Schema (draft 2020-12) definitions for every Markdown front-matter document.
// Source of truth: this file. `pnpm generate` emits schemas/*.schema.json and
// src/generated/config-types.ts. A unit test verifies the emitted files are current.
import {
  ACCESS_PROFILES,
  ASSERTION_TYPES,
  BUILTIN_ROLES,
  CAPABILITIES,
  DASHBOARD_ROLES,
  DATE_PRESETS,
  GROUP_BY,
  ID_PATTERN,
  MATCH_FIELDS,
  MODEL_PROVIDERS,
  PERMISSIONS,
  POLICY_ACTIONS,
  POLICY_EFFECTS,
  RISK_LEVELS,
  STAGES,
  TOOL_ADAPTERS,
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
const isoDateTime: Schema = {
  type: 'string',
  pattern: '^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(\\.\\d{1,3})?Z$',
};
const sha256Hex: Schema = { type: 'string', pattern: '^[a-f0-9]{64}$' };
const arn: Schema = { type: 'string', pattern: '^arn:aws[a-z-]*:[a-z0-9-]+:[a-z0-9-]*:(\\d{12})?:.{1,1000}$' };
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

const scalarMatch: Schema = { type: ['string', 'boolean'] };
const matchOperator: Schema = {
  oneOf: [
    scalarMatch,
    obj({ equals: scalarMatch }, ['equals']),
    obj({ in: arrayOf(scalarMatch, 100, { minItems: 1 }) }, ['in']),
    obj({ notIn: arrayOf(scalarMatch, 100, { minItems: 1 }) }, ['notIn']),
    obj({ exists: { type: 'boolean' } }, ['exists']),
  ],
};
const matchProperties: Record<string, Schema> = Object.fromEntries(
  Object.keys(MATCH_FIELDS).map((field) => [field, matchOperator]),
);

export const schemas: Record<string, Schema> = {
  Organisation: obj(
    {
      ...header('Organisation'),
      id: { const: 'default' },
      name,
      currency: { const: 'USD' },
      timezone: { type: 'string', pattern: '^[A-Za-z_]+(/[A-Za-z0-9_+-]+){0,2}$|^UTC$' },
      businessUnits: arrayOf(obj({ id, name }, ['id', 'name']), 100, { minItems: 1 }),
      requireIndependentReleaseApprover: { type: 'boolean' },
      requireIndependentConfigApprover: { type: 'boolean' },
      requireIndependentBenefitValidator: { type: 'boolean' },
    },
    ['kind', 'schemaVersion', 'id', 'name', 'currency', 'timezone', 'businessUnits', 'requireIndependentReleaseApprover'],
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
      runtime: obj(
        {
          provider: { const: 'aws' },
          service: enumOf(['lambda', 'ecs', 'agentcore', 'other']),
          managedByACP: { const: false },
        },
        ['provider', 'service', 'managedByACP'],
      ),
      accessProfile: enumOf(ACCESS_PROFILES),
      permissionsRef: id,
      modelRefs: arrayOf(id, 20, { uniqueItems: true }),
      toolRefs: arrayOf(id, 50, { uniqueItems: true }),
      budgetRef: id,
      evaluationRef: id,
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
      'runtime',
      'accessProfile',
      'modelRefs',
      'toolRefs',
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

  PolicySet: obj(
    {
      ...header('PolicySet'),
      id,
      description: text,
      scope: obj(
        {
          level: enumOf(['enterprise', 'business_unit', 'agent', 'stage']),
          businessUnitId: id,
          agentId: id,
          stage: enumOf(STAGES),
        },
        ['level'],
      ),
      rules: arrayOf(
        obj(
          {
            id,
            description: text,
            action: enumOf(POLICY_ACTIONS),
            match: obj(matchProperties, []),
            effect: enumOf(POLICY_EFFECTS),
            approverRole: enumOf(BUILTIN_ROLES),
            expiresAt: isoDateTime,
            exceptionReference: { type: 'string', maxLength: 200 },
          },
          ['id', 'action', 'match', 'effect'],
        ),
        500,
      ),
    },
    ['kind', 'schemaVersion', 'id', 'rules'],
  ),

  Budgets: obj(
    {
      ...header('Budgets'),
      confirmedByAdministrator: { type: 'boolean' },
      organisationMonthlyLimitMicroUsd: microUsd,
      defaults: obj(
        {
          production: obj({ monthlyLimitMicroUsd: microUsd }, ['monthlyLimitMicroUsd']),
          sandbox: obj({ monthlyLimitMicroUsd: microUsd }, ['monthlyLimitMicroUsd']),
        },
        ['production', 'sandbox'],
      ),
      perRun: obj(
        {
          maxModelCalls: { type: 'integer', minimum: 1, maximum: 10000 },
          maxToolCalls: { type: 'integer', minimum: 1, maximum: 10000 },
          maxTotalTokens: { type: 'integer', minimum: 1, maximum: 100_000_000 },
          timeoutSeconds: { type: 'integer', minimum: 1, maximum: 86400 },
        },
        ['maxModelCalls', 'maxToolCalls', 'maxTotalTokens', 'timeoutSeconds'],
      ),
      maxConcurrentRunsPerAgentStage: { type: 'integer', minimum: 1, maximum: 10000 },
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
    [
      'kind',
      'schemaVersion',
      'confirmedByAdministrator',
      'organisationMonthlyLimitMicroUsd',
      'defaults',
      'perRun',
      'maxConcurrentRunsPerAgentStage',
    ],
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

  ToolCatalogue: obj(
    {
      ...header('ToolCatalogue'),
      tools: arrayOf(
        obj(
          {
            id,
            name,
            adapter: enumOf(TOOL_ADAPTERS),
            adapterVersion: { type: 'integer', minimum: 1, maximum: 1000 },
            capability: enumOf(CAPABILITIES),
            inputSchemaRef: { type: 'string', pattern: '^[a-z][a-z0-9-]{0,62}$' },
            outputSchemaRef: { type: 'string', pattern: '^[a-z][a-z0-9-]{0,62}$' },
            allowedResourceIds: arrayOf({ type: 'string', minLength: 1, maxLength: 256 }, 100),
            timeoutMs: { type: 'integer', minimum: 100, maximum: 60000 },
            risk: enumOf(RISK_LEVELS),
            stages: arrayOf(enumOf(STAGES), 2, { minItems: 1, uniqueItems: true }),
            enabled: { type: 'boolean' },
            secretArn: { oneOf: [arn, { type: 'null' }] },
            idempotent: { type: 'boolean' },
            fixtureSet: id,
            sender: { type: 'string', maxLength: 320 },
            approval: obj(
              {
                approverRole: enumOf(BUILTIN_ROLES),
                ttlSeconds: { type: 'integer', minimum: 60, maximum: 7 * 86400 },
                allowAgentOwnerApproval: { type: 'boolean' },
              },
              ['approverRole'],
            ),
          },
          ['id', 'name', 'adapter', 'adapterVersion', 'capability', 'inputSchemaRef', 'timeoutMs', 'risk', 'stages', 'enabled', 'idempotent'],
        ),
        200,
      ),
    },
    ['kind', 'schemaVersion', 'tools'],
  ),

  EvaluationTemplate: obj(
    {
      ...header('EvaluationTemplate'),
      id,
      version: { type: 'integer', minimum: 1 },
      description: text,
      evaluatorVersion: { type: 'string', maxLength: 50 },
      requiredHumanReview: { type: 'boolean' },
      acceptance: obj(
        {
          minPassRatePercent: { type: 'integer', minimum: 0, maximum: 100 },
          minCases: { type: 'integer', minimum: 1, maximum: 10000 },
          requiredCaseIds: arrayOf(id, 500),
        },
        ['minPassRatePercent', 'minCases'],
      ),
      cases: arrayOf(
        obj(
          {
            id,
            description: text,
            fixtureRef: { type: 'string', maxLength: 200 },
            assertions: arrayOf(
              obj(
                {
                  type: enumOf(ASSERTION_TYPES),
                  field: { type: 'string', maxLength: 200 },
                  value: { type: ['string', 'number', 'boolean'] },
                  values: arrayOf({ type: 'string', maxLength: 200 }, 50),
                },
                ['type'],
              ),
              50,
              { minItems: 1 },
            ),
          },
          ['id', 'assertions'],
        ),
        1000,
        { minItems: 1 },
      ),
    },
    ['kind', 'schemaVersion', 'id', 'version', 'acceptance', 'cases'],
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

  PermissionsBoundary: obj(
    {
      ...header('PermissionsBoundary'),
      id: { const: 'workload-boundary' },
      allowedCapabilities: arrayOf(enumOf(['s3-read', 'dynamodb-read', 'sqs-consume', 'logs-write', 'xray-write', 'acp-agent-api', 'bedrock-invoke', 'bedrock-default-project']), 20, {
        uniqueItems: true,
      }),
      deniedServicePrefixes: arrayOf({ type: 'string', pattern: '^[a-z0-9-]+$' }, 50, { uniqueItems: true }),
    },
    ['kind', 'schemaVersion', 'id', 'allowedCapabilities'],
  ),

  AgentPermissions: obj(
    {
      ...header('AgentPermissions'),
      id,
      agentId: id,
      grants: arrayOf(
        obj(
          {
            capability: enumOf(['s3-read', 'dynamodb-read', 'sqs-consume']),
            mode: enumOf(['direct']),
            resources: arrayOf(arn, 50, { minItems: 1 }),
            stages: arrayOf(enumOf(STAGES), 2, { minItems: 1, uniqueItems: true }),
          },
          ['capability', 'mode', 'resources', 'stages'],
        ),
        50,
      ),
      mediated: arrayOf(enumOf(['model.invoke', 'tool.invoke']), 2, { uniqueItems: true }),
      prohibited: arrayOf({ type: 'string', maxLength: 100 }, 50),
    },
    ['kind', 'schemaVersion', 'id', 'agentId', 'grants'],
  ),

  DeploymentSettings: obj(
    {
      ...header('DeploymentSettings'),
      installationName: { type: 'string', pattern: '^[a-z][a-z0-9-]{1,30}$' },
      region: { type: 'string', pattern: '^[a-z]{2}(-[a-z]+)+-\\d$' },
      stageLabel: enumOf(['dev', 'uat', 'prod']),
      inferenceMode: enumOf(['demo', 'live']),
      demoMode: { type: 'boolean' },
      sesEnabled: { type: 'boolean' },
      logRetentionDays: { type: 'integer', enum: [7, 14, 30, 60, 90, 180, 365] },
      retention: obj(
        {
          runSummaryDays: { type: 'integer', minimum: 90, maximum: 3650 },
          temporaryPayloadDays: { type: 'integer', minimum: 1, maximum: 7 },
          approvalPayloadDaysAfterClosure: { type: 'integer', minimum: 1, maximum: 365 },
          auditDays: { type: 'integer', minimum: 365, maximum: 3650 },
        },
        ['runSummaryDays', 'temporaryPayloadDays', 'approvalPayloadDaysAfterClosure', 'auditDays'],
      ),
      aggregationIntervalMinutes: { type: 'integer', minimum: 1, maximum: 60 },
      staleRunMinutes: { type: 'integer', minimum: 5, maximum: 1440 },
    },
    ['kind', 'schemaVersion', 'installationName', 'region', 'stageLabel', 'inferenceMode', 'demoMode', 'sesEnabled', 'retention'],
  ),

  Release: obj(
    {
      ...header('Release'),
      agentId: id,
      version: { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$' },
      artifactDigest: sha256Hex,
      sourceCommit: { type: 'string', pattern: '^[a-f0-9]{7,64}$' },
      stage: enumOf(STAGES),
      promptHash: sha256Hex,
      evaluationRefs: arrayOf({ type: 'string', maxLength: 100 }, 50),
    },
    ['kind', 'schemaVersion', 'agentId', 'version', 'artifactDigest', 'sourceCommit'],
  ),

  ScenarioProfile: obj(
    {
      ...header('ScenarioProfile'),
      id,
      agentId: id,
      description: text,
      seed: { type: 'integer', minimum: 1, maximum: 2147483647 },
      stage: enumOf(STAGES),
      cadence: obj({ runsPerHour: { type: 'integer', minimum: 0, maximum: 120 }, activeHoursUtc: arrayOf({ type: 'integer', minimum: 0, maximum: 23 }, 2, { minItems: 2 }) }, ['runsPerHour']),
      model: obj({ primary: id, fallback: { oneOf: [id, { type: 'null' }] }, allowFallback: { type: 'boolean' } }, ['primary', 'allowFallback']),
      modelCallsPerRun: arrayOf({ type: 'integer', minimum: 0, maximum: 10 }, 2, { minItems: 2 }),
      tokens: obj(
        {
          input: arrayOf({ type: 'integer', minimum: 1, maximum: 200000 }, 2, { minItems: 2 }),
          output: arrayOf({ type: 'integer', minimum: 1, maximum: 8192 }, 2, { minItems: 2 }),
        },
        ['input', 'output'],
      ),
      operatingCostMicroUsdPerRun: { type: 'integer', minimum: 0, maximum: 1000000000 },
      steps: arrayOf(obj({ toolId: id, onDeny: enumOf(['fail', 'escalate', 'skip']) }, ['toolId', 'onDeny']), 10),
      probabilities: obj({ technical: { type: 'integer', minimum: 0, maximum: 100 }, functional: { type: 'integer', minimum: 0, maximum: 100 }, business: { type: 'integer', minimum: 0, maximum: 100 } }, ['technical', 'functional', 'business']),
      outcome: obj(
        {
          type: { type: 'string', pattern: '^[a-z][a-z0-9_]{0,62}$' },
          benefitType: enumOf(BENEFIT_TYPES),
          unit: { type: 'string', minLength: 1, maxLength: 30 },
          valuePerSuccessMicroUsd: { type: 'integer', minimum: 0, maximum: 1000000000000 },
          marginPercent: { type: 'integer', minimum: 0, maximum: 100 },
          hoursPerSuccess: { type: 'number', minimum: 0, maximum: 1000 },
          attribution: { type: 'string', maxLength: 200 },
        },
        ['type', 'benefitType', 'unit', 'attribution'],
      ),
      humanReviewDelayMinutes: { type: 'integer', minimum: 0, maximum: 10080 },
      dependencies: arrayOf(id, 10, { uniqueItems: true }),
      history: obj(
        {
          days: { type: 'integer', minimum: 0, maximum: 90 },
          runsPerDay: arrayOf({ type: 'integer', minimum: 0, maximum: 2000 }, 2, { minItems: 2 }),
        },
        ['days', 'runsPerDay'],
      ),
    },
    ['kind', 'schemaVersion', 'id', 'agentId', 'seed', 'stage', 'cadence', 'model', 'modelCallsPerRun', 'tokens', 'steps', 'probabilities', 'outcome', 'history'],
  ),
};

/** JSON Schemas for tool inputs referenced by ToolCatalogue.inputSchemaRef. */
export const toolInputSchemas: Record<string, Schema> = {
  'fixture-read-input': obj(
    {
      resourceId: { type: 'string', minLength: 1, maxLength: 256 },
    },
    ['resourceId'],
  ),
  'draft-input': obj(
    {
      recipient: { type: 'string', minLength: 3, maxLength: 320 },
      subject: { type: 'string', minLength: 1, maxLength: 300 },
      body: { type: 'string', minLength: 1, maxLength: 20000 },
    },
    ['recipient', 'subject', 'body'],
  ),
  'email-input': obj(
    {
      recipient: { type: 'string', minLength: 3, maxLength: 320, pattern: '^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$' },
      subject: { type: 'string', minLength: 1, maxLength: 300 },
      body: { type: 'string', minLength: 1, maxLength: 20000 },
    },
    ['recipient', 'subject', 'body'],
  ),
  'synthetic-record-input': obj(
    {
      recordType: { type: 'string', pattern: '^[a-z][a-z0-9_]{0,40}$' },
      recordId: { type: 'string', pattern: '^[A-Za-z0-9_-]{1,64}$' },
      fields: { type: 'object', maxProperties: 20, additionalProperties: { type: ['string', 'number', 'boolean', 'null'] } },
    },
    ['recordType'],
  ),
  'record-write-input': obj(
    {
      recordId: { type: 'string', minLength: 1, maxLength: 256 },
      fields: { type: 'object', maxProperties: 50 },
    },
    ['recordId', 'fields'],
  ),
};

export const SCHEMA_IDS = Object.keys(schemas);

export const withSchemaMeta = (kind: string, schema: Schema): Schema => ({
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: `https://agentcontrolplane.app/schemas/v1/${kind}.schema.json`,
  title: kind,
  ...schema,
});
