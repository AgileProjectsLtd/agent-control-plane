---
kind: AgentCard
schemaVersion: 1
id: finance-reconciliation
name: "Finance Reconciliation Agent"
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
# Finance Reconciliation Agent

## Purpose
Read ledger and bank feeds and flag reconciliation discrepancies for accountants.

## Limitations
Flags discrepancies for accountants. It never posts journals or changes ledger entries.

## Notes
Runs in the owning team's own workload. Agent Control Plane governs its model and tool access and does not run its
code.
