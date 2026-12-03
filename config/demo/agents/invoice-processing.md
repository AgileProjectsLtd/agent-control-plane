---
kind: AgentCard
schemaVersion: 1
id: invoice-processing
name: "Invoice Processing Agent"
businessUnitId: finance
businessOwnerUserId: hannah.kowal
technicalOwnerUserId: daniel.mensah
risk: medium
purpose: "Extract supplier invoice fields, match them to purchase orders and post matched invoices to the ERP."
runtime:
  provider: aws
  service: lambda
  managedByACP: false
accessProfile: iam-managed
modelRefs: [aurora-small]
toolRefs: [erp-read, erp-write]
budgetRef: invoice-processing-budget
evaluationRef: finance-evaluation
successMetric: invoice_posted_without_rework
benefitMethod: capacity_released
tags: [demo, fictional]
---
# Invoice Processing Agent

## Purpose
Extract supplier invoice fields, match them to purchase orders and post matched invoices to the ERP.

## Limitations
Posts only invoices that match a purchase order. Unmatched invoices go to accounts payable.

## Notes
Runs in the owning team's own workload. Agent Control Plane governs its model and tool access and does not run its
code.
