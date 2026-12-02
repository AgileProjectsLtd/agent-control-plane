---
kind: AgentCard
schemaVersion: 1
id: invoice-processing
name: "Invoice Processing Agent (fictional)"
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
# Invoice Processing Agent (fictional)

## Purpose
Extract supplier invoice fields, match them to purchase orders and post matched invoices to the ERP.

## Limitations
7800000

## Notes
Fictional agent used by the Agent Control Plane interactive demo. Its runs are produced by an external synthetic
scenario driver; Agent Control Plane does not run agent code.
