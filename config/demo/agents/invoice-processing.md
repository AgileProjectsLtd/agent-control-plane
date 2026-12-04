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
modelRefs: [aurora-small]
budgetRef: invoice-processing-budget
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
Run by the owning team. Agent Control Plane records it in the register and does not run it.
