# Configuration

Every setting in ACP is a Markdown document with YAML front matter: the organisation, roles, the model list, budgets,
dashboards, deployment settings and each register entry's Agent Card. Defaults ship in
[`config/defaults/`](../config/defaults/). Records of what happened (activity summaries, benefits, audit) live in
DynamoDB, and credentials never belong in Markdown.

Each upload is validated and stored as an **immutable revision**; a single active manifest names the revision of each
document in force, and changing it (activation) is conditional, permissioned and audited. The API reads the active
manifest from authoritative storage on every request and answers 503 `config_unavailable` if any document cannot be
verified. Run `pnpm validate-config` to validate `config/defaults/` offline, or `pnpm ac validate <dir>` for any
directory; both report errors and warnings by field path.

The console writes Agent Cards from a form, so registering an entry needs no Markdown. The organisation, budgets,
model catalogue and roles have no editing screens yet: they are changed by posting a new revision to the API, and the
console's Settings page only exports them. The Markdown is documented here because it is the record of what was
decided, and what the API accepts.

## Markdown documents

The **front matter** is the only machine-readable part. It is validated against the JSON Schema for its `kind`
(`packages/contracts/schemas/<Kind>.schema.json`, generated from
[`packages/contracts/src/schemas.ts`](../packages/contracts/src/schemas.ts)) with unknown fields rejected, then by
semantic checks such as duplicate IDs. The **body** is explanation for people: never interpreted by a model, never
executed and rendered escaped (no raw HTML). The [Agent Card example](#agent-cards) shows the shape.

| Parsing rule | Behaviour |
|---|---|
| Encoding and size | UTF-8 only, at most 256 KiB per document |
| Duplicate keys, anchors and aliases, custom tags (`!foo`, `!!binary`, …) | Rejected |
| Value types | JSON types only; YAML 1.2 core schema, so `yes` and `2026-01-01` are strings |
| Non-finite numbers, unsafe integers, non-string keys, `__proto__` | Rejected |
| Expressions, includes, scripts | Never evaluated |
| `schemaVersion` | Integer, versioned per kind (currently `1`); unsupported versions rejected |

Errors point to field paths, for example `/models/0/provider: must be one of: aws-bedrock, synthetic-demo`. IDs follow
`^[a-z][a-z0-9-]{0,62}$` unless stated otherwise. Monetary values are integer micro-USD (1 USD = 1,000,000).

| Kind | Document ID | Default file |
|---|---|---|
| `Organisation` | `organisation` | `organisation.md` |
| `DeploymentSettings` | `deployment` | `deployment.md` |
| `Roles` | `roles` | `roles.md` |
| `ModelCatalogue` | `models` | `models.md` |
| `Budgets` | `budgets` | `budgets.md` |
| `Dashboard` | `dashboard.<id>` | `dashboards/*.md` |
| `AgentCard` | `agent-card.<id>` | `agent-card-template.md` (template only) |

`ScenarioProfile` (`scenario.<id>`) is accepted only in demo installations; see [demo.md](demo.md). An active
configuration must contain every singleton above (all but `Dashboard` and `AgentCard`). Agent Cards are versioned per
entry through the register API, not activated in the manifest.

### Revisions and activation

Each revision is hashed as SHA-256 over canonical JSON (recursively sorted keys) of the front matter and normalised
body.

1. **Upload a draft**: `POST /api/v1/config/{id}/revisions` stores an immutable object in S3 and a revision record.
2. **Validate**: `POST /api/v1/config/{id}/validate` re-validates the candidate against the active snapshot,
   including references (no dangling model, budget or business unit, including from registered Agent Cards), and
   returns a line diff and impact summary.
3. **Activate**: `POST /api/v1/config/{id}/activate` with `expectedManifestRevision`. The manifest pointer is replaced
   conditionally; a concurrent change returns **409**. The audit log records the actor and before/after hashes.

Rollback is a new activation of an earlier revision; history is never changed. Activation needs `config.activate`, or
`config.activate.budget` for `Budgets` and `config.activate.models` for the `ModelCatalogue`. With
`requireIndependentConfigApprover`, the activator must differ from the revision author.

`GET /api/v1/config-export` returns all active documents as Markdown (or JSON with `?format=json`). The CLI offers
`pnpm ac export --out <dir>` and `pnpm ac import <dir>` (`--activate` to activate), through the same validation and
activation; these commands have not been verified against AWS.

### Organisation and deployment settings

`organisation.md` (`id: default`) holds `name`, `currency` (always `USD`), `timezone` (IANA name or `UTC`; reporting
only, budget periods always use UTC), `businessUnits` (`id` and `name`, at least one) and two separation-of-duties
flags: `requireIndependentConfigApprover` and `requireIndependentBenefitValidator` (a benefit is validated by someone
other than the person who entered it; on by default).

`deployment.md` holds `installationName`, `region`, `stageLabel` (`dev`, `uat`, `prod`), `demoMode` (marks an
installation holding fictional data; default `false`), `logRetentionDays` (7, 14, 30, 60, 90, 180 or 365),
`retention` (`runSummaryDays`, at least 90; `auditDays`, at least 365; recorded, but nothing is deleted on them in
this version) and `aggregationIntervalMinutes`.

## Agent Cards

An Agent Card describes one register entry: an AI tool, agent or use case, who owns it, what it is for, how risky it
is, which models it uses, its budget and how its value is measured. What the register knows about the entry at any
moment (its state, coverage and figures) is kept beside the card and never written back into it.

```markdown
---
kind: AgentCard
schemaVersion: 1
id: invoice-review
name: Invoice Review Agent
businessUnitId: finance
businessOwnerUserId: user-123
technicalOwnerUserId: user-456
risk: medium
purpose: Review invoice data and prepare an exception summary.
modelRefs: [demo-model]
budgetRef: standard-agent
successMetric: reviewed_invoice_accepted
benefitMethod: capacity_released
---
# Invoice Review Agent
## Purpose
Review invoice data and prepare an exception summary.
## Limitations
Does not pay invoices or change accounting records.
```

| Field | Notes |
|---|---|
| `id` | Required. Unique; cannot change |
| `name`, `purpose` | Required |
| `businessUnitId` | Required. Must exist in `organisation.md` |
| `businessOwnerUserId`, `technicalOwnerUserId` | Optional on a draft; must resolve to active users. **A business owner is required before the entry can be activated** |
| `risk` | Required. `low`, `medium`, `high`, `critical` |
| `modelRefs` | Required (may be empty). IDs from `models.md`, up to 20 |
| `budgetRef` | Entry in `budgets.md`; otherwise the defaults apply |
| `successMetric`, `benefitMethod` | Value reporting; `benefitMethod` is `realised_cost_saving`, `capacity_released`, `revenue_uplift`, `avoided_cost`, `working_capital`, `quality` or `risk` |
| `tags` | Optional, up to 20 lower-case tags |

Register from the console or `POST /api/v1/agents`; export with `GET /api/v1/agents/{id}/card`. Editing
(`PATCH /api/v1/agents/{id}` with `expectedRevision`) creates a new card revision.

### States

| State | Meaning | How it gets there |
|---|---|---|
| `draft` | Recorded, not yet in use | Registering |
| `active` | In use | `POST /api/v1/agents/{id}/activate` (`agents.activate`); needs a business owner |
| `suspended` | Someone has decided it should not be used | `POST /api/v1/agents/{id}/suspend` with a reason; `…/resume` returns it to its earlier state (`agents.suspend`) |
| `retired` | No longer used; history kept | `POST /api/v1/agents/{id}/retire` (`agents.retire`) |

`POST /api/v1/suspensions` suspends every entry in a business unit, or every entry using a model, that the caller may
suspend. These are recorded decisions: ACP is not connected to the tools, so suspending or retiring an entry does not
switch anything off (see [coverage](overview.md#coverage-declared-connected-enforced)).

## Roles

`roles.md` maps sign-in groups to a **closed set** of application permissions. It is not IAM and can never confer AWS
credentials.

Built-in roles: `ceo`, `cfo`, `cto`, `compliance`, `agent_owner`, `administrator`.

Permissions: `agents.read`, `agents.write`, `agents.activate`, `agents.suspend`, `agents.retire`, `config.read`,
`config.write`, `config.activate`, `config.activate.budget`, `config.activate.models`, `benefits.write`,
`benefits.validate`, `audit.read`, `dashboards.ceo`, `dashboards.cfo`, `dashboards.cto`, `dashboards.compliance`,
`users.admin`, `setup.admin`, `health.read`.

```yaml
roles:
  - id: agent_owner
    ownedAgentsOnly: true
    permissions: [agents.read, agents.write, agents.activate, benefits.write]
groupBindings:
  - group: acp-agent-owners
    roles: [agent_owner]
    businessUnits: ['*']
```

- A role may also have a `description`. `ownedAgentsOnly` limits it to entries where the user is a named owner;
  `businessUnits` limits a binding to listed units (`'*'` for all).
- Scopes are enforced on the server for every object; out-of-scope objects return 404.
- Roles are additive, but separation-of-duties checks always apply: benefits need an independent validator, and
  configuration an independent activator when the organisation asks for one.
- Members of `acp-administrators` always keep minimum recovery permissions (`users.admin`, `setup.admin`,
  `config.read`, `config.write`, `config.activate`, `health.read`). The last administrator cannot be removed.
- Administrators do not validate benefits by default.

By default each `acp-<role>` group maps to its role (`acp-agent-owners` and `acp-administrators` for the last two).
The CFO activates budgets and validates benefits; the CTO maintains the model list and the register; Compliance can
suspend entries and read the audit trail.

## Models

`models.md` is the list of AI models the organisation uses. Agent Cards refer to a model by its `id`, and the prices
here label recorded cost. ACP never calls a model, and listing one here neither permits nor blocks its use anywhere.

```yaml
models:
  - id: primary-model
    displayName: Primary model
    provider: aws-bedrock
    modelId: REPLACE_WITH_VERIFIED_REGION_MODEL_ID
    inferenceRegion: us-east-1
    originJurisdiction: unknown
    hostingJurisdictions: [US]
    weightAvailability: unknown
    enabled: false
    pricing:
      currency: USD
      inputMicroUsdPerMillionTokens: null
      outputMicroUsdPerMillionTokens: null
      sourceUrl: null
      effectiveDate: null
```

| Field | Notes |
|---|---|
| `provider` | `aws-bedrock` or `synthetic-demo`. The list of providers is still the first version's and will widen |
| `modelId` | The provider's model ID; an enabled model cannot keep the `REPLACE_` placeholder |
| `inferenceRegion`, `crossRegionInference`, `crossRegionDestinations`, `inferenceProfileArn` | Where the model is called. Descriptive only |
| `originJurisdiction`, `hostingJurisdictions` | Where it is developed and hosted; a two-letter country code, `EU` or `unknown` |
| `weightAvailability` | `open`, `closed`, `unknown` |
| `enabled` | Whether new entries should select it |
| `maxInputTokens`, `maxOutputTokens` | Optional, descriptive |
| `pricing` | Integer micro-USD per million tokens; optional `cacheReadMicroUsdPerMillionTokens` and `cacheWriteMicroUsdPerMillionTokens`; `sourceUrl` (`https://`) and `effectiveDate` (`YYYY-MM-DD`) are nullable |

Optional descriptive fields: `displayName`, `developer`. Unknown values are shown as unknown, never guessed.
`demo-model` (provider `synthetic-demo`) is a placeholder with no model behind it and a price of zero, so a new
installation has something to select. The model list is changed by uploading and activating a new `models` revision
(`config.activate.models`); the console has no form for it yet.

## Budgets

A budget is a **monthly limit compared with recorded spend**. It is a threshold on a report, not a spending cap.

```yaml
kind: Budgets
schemaVersion: 1
organisationMonthlyLimitMicroUsd: 100000000   # 100 USD
defaults:
  production: {monthlyLimitMicroUsd: 10000000} # 10 USD per entry
  sandbox: {monthlyLimitMicroUsd: 2000000}     # 2 USD per entry
dailyAlertThresholdPercent: 80
budgets:
  - id: standard-agent
    production: {monthlyLimitMicroUsd: 10000000}
    sandbox: {monthlyLimitMicroUsd: 2000000}
```

- An Agent Card's `budgetRef` names an entry under `budgets`; without one the `defaults` apply.
- Periods are **UTC calendar months**; reporting uses the organisation's timezone.
- Spend is the cost in recorded daily activity summaries. Budget utilisation is that spend for the current month as a
  share of the limit, and is reported for the current month only.
- Nothing is refused or stopped when a limit is passed, and no alert is sent: `dailyAlertThresholdPercent` is recorded
  but not acted on yet.
- Recorded spend is not reconciled with any provider's bill.

Activity summaries carry a stage (`production` or `sandbox`), which is why a budget has both. The demo and the default
dashboards use `production`.

## Dashboards

Four dashboards ship as Markdown: `dashboard.ceo`, `dashboard.cfo`, `dashboard.cto`, `dashboard.compliance`. Each
requires the matching `dashboards.<role>` permission.

```yaml
kind: Dashboard
schemaVersion: 1
id: cfo
requiredRole: cfo
period: last_30_days
stage: production
widgets:
  - type: kpi
    metric: model_cost_usd
    title: AI running cost (recorded)
  - type: table
    metrics: [model_cost_usd, budget_utilisation]
    groupBy: agent
```

- `id` and `requiredRole` must be equal (`ceo`, `cfo`, `cto` or `compliance`); `title` is optional.
- `period`: `last_7_days`, `last_30_days`, `last_90_days`, `month_to_date`, `previous_month`. `stage`: `production`,
  `sandbox` or `combined`.
- Widget types: `kpi` (one `metric`), `line`, `bar`, `table` (`metric` or up to 10 `metrics`), each with optional
  `title` and `limit` (1–50). Non-KPI widgets need `groupBy`: `day`, `month`, `agent`, `business_unit`, `model` or
  `stage` (only where the metric supports it).
- Only metric IDs from [`packages/contracts/src/metric-definitions.ts`](../packages/contracts/src/metric-definitions.ts)
  are allowed. No SQL, scripts, URLs or arbitrary queries.

Counts of entries (registered, draft, active, suspended, missing owners) come from the register. Runs, outcomes,
tokens and cost come only from recorded daily activity summaries. Ratios are recomputed from summed numerators and
denominators, never averaged across entries. Unknown values display as **N/A**, never zero; ROI is N/A without
validated benefit and cost data. Capacity released is reported in hours and is not cash unless Finance converts it.
Rollups are recomputed from the records about every five minutes, with a stale-data warning when the last computation
is older than 15 minutes. CSV export (`/api/v1/metrics-export?dashboard=cfo`) neutralises spreadsheet formula
injection.
