---
kind: AgentCard
schemaVersion: 1
id: sales-lead-qualification
name: "Sales Lead Qualification Agent (fictional)"
businessUnitId: sales
businessOwnerUserId: lena.brandt
technicalOwnerUserId: omar.siddiq
risk: medium
purpose: "Score inbound leads against the fictional ideal-customer profile and update the CRM qualification fields."
runtime:
  provider: aws
  service: lambda
  managedByACP: false
accessProfile: iam-managed
modelRefs: [aurora-small]
toolRefs: [crm-read, crm-write]
budgetRef: sales-lead-qualification-budget
evaluationRef: sales-evaluation
successMetric: qualified_lead_accepted
benefitMethod: revenue_uplift
tags: [demo, fictional]
---
# Sales Lead Qualification Agent (fictional)

## Purpose
Score inbound leads against the fictional ideal-customer profile and update the CRM qualification fields.

## Limitations
8100000

## Notes
Fictional agent used by the Agent Control Plane interactive demo. Its runs are produced by an external synthetic
scenario driver; Agent Control Plane does not run agent code.
