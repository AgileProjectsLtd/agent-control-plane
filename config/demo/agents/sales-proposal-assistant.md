---
kind: AgentCard
schemaVersion: 1
id: sales-proposal-assistant
name: "Sales Proposal Assistant"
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
# Sales Proposal Assistant

## Purpose
Draft tailored commercial proposals from CRM context and send them to prospects after human approval.

## Limitations
Sends nothing without human approval of the exact email. It never agrees prices or contract terms.

## Notes
Runs in the owning team's own workload. Agent Control Plane governs its model and tool access and does not run its
code.
