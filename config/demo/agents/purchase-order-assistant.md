---
kind: AgentCard
schemaVersion: 1
id: purchase-order-assistant
name: "Purchase Order Assistant (fictional)"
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
# Purchase Order Assistant (fictional)

## Purpose
Prepare purchase orders from approved requisitions and create them in the ERP.

## Limitations
3700000

## Notes
Fictional agent used by the Agent Control Plane interactive demo. Its runs are produced by an external synthetic
scenario driver; Agent Control Plane does not run agent code.
