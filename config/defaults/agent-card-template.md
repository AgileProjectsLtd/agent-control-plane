---
kind: AgentCard
schemaVersion: 1
id: invoice-review
name: Invoice Review Agent
businessUnitId: finance
businessOwnerUserId: REPLACE_WITH_BUSINESS_OWNER_USER_ID
technicalOwnerUserId: REPLACE_WITH_TECHNICAL_OWNER_USER_ID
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

## Notes
This is a template. Copy it, change `id`, owners and references, then register it from the console
(Agents → Register) or with `pnpm ac agents register --file my-agent.md`.
`managedByACP` is always `false`: Agent Control Plane never hosts or runs agent code.
