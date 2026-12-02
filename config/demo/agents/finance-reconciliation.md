---
kind: AgentCard
schemaVersion: 1
id: finance-reconciliation
name: "Finance Reconciliation Agent (fictional)"
businessUnitId: finance
businessOwnerUserId: hannah.kowal
technicalOwnerUserId: daniel.mensah
risk: medium
purpose: "Read ledger and bank feeds and flag reconciliation discrepancies for accountants."
runtime:
  provider: aws
  service: lambda
  managedByACP: false
accessProfile: iam-managed
modelRefs: [tessera-mini]
toolRefs: [ledger-read, report-draft]
budgetRef: finance-reconciliation-budget
evaluationRef: finance-evaluation
successMetric: discrepancy_flag_confirmed
benefitMethod: capacity_released
tags: [demo, fictional]
---
# Finance Reconciliation Agent (fictional)

## Purpose
Read ledger and bank feeds and flag reconciliation discrepancies for accountants.

## Limitations
3900000

## Notes
Fictional agent used by the Agent Control Plane interactive demo. Its runs are produced by an external synthetic
scenario driver; Agent Control Plane does not run agent code.
