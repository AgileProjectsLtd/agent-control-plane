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

## Notes
This is a template. Copy it, change `id`, owners and references, then register it from the console
(Agents → Register) or with the API (`POST /api/v1/agents`). Agent Control Plane records this entry; it never hosts
or runs the tool it describes.
