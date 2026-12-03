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
# Sales Lead Qualification Agent

## Purpose
Score inbound leads against the ideal-customer profile and update the CRM qualification fields.

## Limitations
Updates qualification fields only. It never contacts leads or changes deal values.

## Notes
Runs in the owning team's own workload. Agent Control Plane governs its model and tool access and does not run its
code.
