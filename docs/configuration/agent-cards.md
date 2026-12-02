# Agent Cards

An Agent Card describes the **business asset**: purpose, owners, risk, permitted models and tools, budget and how
value is measured. Model details live in the model catalogue; runtime state (status, metrics, coverage) is joined
from ACP state and never written back into the card.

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
runtime:
  provider: aws
  service: lambda
  managedByACP: false
accessProfile: iam-managed
permissionsRef: invoice-review-permissions
modelRefs: [demo-model]
toolRefs: [fixture-invoices, draft-email, simulated-email, record-write]
budgetRef: standard-agent
evaluationRef: invoice-review-basic
successMetric: reviewed_invoice_accepted
benefitMethod: capacity_released
---
# Invoice Review Agent
## Purpose
Review invoice data and prepare an exception summary.
## Limitations
Does not pay invoices or change accounting records.
```

## Fields

| Field | Notes |
|---|---|
| `id` | Stable machine-safe ID `^[a-z][a-z0-9-]{0,62}$`; unique; never encodes stage; cannot change |
| `businessUnitId` | Must exist in `organisation.md` |
| `businessOwnerUserId`, `technicalOwnerUserId` | Must resolve to active users; **both are required before a release can be submitted** |
| `risk` | `low`, `medium`, `high`, `critical` |
| `runtime` | `provider: aws`, `service` one of `lambda`, `ecs`, `agentcore`, `other`; `managedByACP` is always `false` |
| `accessProfile` | `registered`, `iam-managed` or `restricted-network` (see [coverage](../architecture/coverage-and-limits.md)) |
| `permissionsRef` | `permissions/<id>.md` used to compile the workload role |
| `modelRefs`, `toolRefs` | Grants: an action must be granted here **and** permitted by policy |
| `budgetRef` | Entry in `budgets.md`; otherwise stage defaults apply |
| `evaluationRef` | Evaluation template required for release |
| `successMetric`, `benefitMethod` | Used for value reporting |

## Lifecycle

Agent states: `draft` → `sandbox_ready` → `in_review` → `production_active`, plus `suspended` and `retired`.
Version states: `draft`, `tested`, `submitted`, `approved`, `active`, `superseded`, `rejected`, `withdrawn`.

Editing a card (`PATCH /api/v1/agents/{id}` with `expectedRevision`) creates a new card revision. Each release pins
the card revision it was created from, so draft edits never change the active production release.

Register from the console (Agents → Register) or `POST /api/v1/agents` with the Markdown. Export with
`GET /api/v1/agents/{id}/card`.
