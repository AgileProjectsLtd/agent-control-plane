---
kind: AgentCard
schemaVersion: 1
id: sales-proposal-assistant
name: "Sales Proposal Assistant (fictional)"
businessUnitId: sales
businessOwnerUserId: lena.brandt
technicalOwnerUserId: omar.siddiq
risk: high
purpose: "Draft tailored commercial proposals from CRM context and send them to prospects after human approval."
runtime:
  provider: aws
  service: lambda
  managedByACP: false
accessProfile: iam-managed
modelRefs: [aurora-large, quill-pro]
toolRefs: [crm-read, proposal-draft, outbound-email]
budgetRef: sales-proposal-assistant-budget
evaluationRef: sales-evaluation
successMetric: proposal_sent_and_accepted
benefitMethod: revenue_uplift
tags: [demo, fictional]
---
# Sales Proposal Assistant (fictional)

## Purpose
Draft tailored commercial proposals from CRM context and send them to prospects after human approval.

## Limitations
110500000

## Notes
Fictional agent used by the Agent Control Plane interactive demo. Its runs are produced by an external synthetic
scenario driver; Agent Control Plane does not run agent code.
