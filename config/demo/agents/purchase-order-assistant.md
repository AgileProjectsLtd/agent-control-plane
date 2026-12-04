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
modelRefs: [aurora-small]
budgetRef: purchase-order-assistant-budget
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
Run by the owning team. Agent Control Plane records it in the register and does not run it.
