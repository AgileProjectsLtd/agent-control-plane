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
modelRefs: [aurora-large, quill-pro]
budgetRef: sales-proposal-assistant-budget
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
Run by the owning team. Agent Control Plane records it in the register and does not run it.
