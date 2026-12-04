---
kind: AgentCard
schemaVersion: 1
id: sales-lead-qualification
name: "Sales Lead Qualification Agent"
businessUnitId: sales
businessOwnerUserId: lena.brandt
technicalOwnerUserId: omar.siddiq
risk: medium
purpose: "Score inbound leads against the ideal-customer profile and update the CRM qualification fields."
modelRefs: [aurora-small]
budgetRef: sales-lead-qualification-budget
successMetric: qualified_lead_accepted
benefitMethod: revenue_uplift
tags: [demo, fictional]
---
# Sales Lead Qualification Agent

## Purpose
Score inbound leads against the ideal-customer profile and update the CRM qualification fields.

## Limitations
Updates qualification fields only. It never contacts leads or changes deal values.

## Notes
Run by the owning team. Agent Control Plane records it in the register and does not run it.
