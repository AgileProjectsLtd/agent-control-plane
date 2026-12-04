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
modelRefs: [tessera-mini]
budgetRef: finance-reconciliation-budget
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
Run by the owning team. Agent Control Plane records it in the register and does not run it.
