---
kind: AgentCard
schemaVersion: 1
id: purchase-order-assistant
name: "Purchase Order Assistant"
businessUnitId: operations
businessOwnerUserId: isla.mcrae
technicalOwnerUserId: ravi.kapoor
risk: high
purpose: "Prepare purchase orders from approved requisitions and create them in the ERP."
runtime:
  provider: aws
  service: lambda
  managedByACP: false
accessProfile: iam-managed
modelRefs: [aurora-small]
toolRefs: [erp-read, purchase-order-draft, erp-write]
budgetRef: purchase-order-assistant-budget
evaluationRef: operations-evaluation
successMetric: po_created_first_time_right
benefitMethod: capacity_released
tags: [demo, fictional]
---
# Purchase Order Assistant

## Purpose
Prepare purchase orders from approved requisitions and create them in the ERP.

## Limitations
Creates purchase orders only from approved requisitions. It never approves spend.

## Notes
Runs in the owning team's own workload. Agent Control Plane governs its model and tool access and does not run its
code.
