---
kind: AgentCard
schemaVersion: 1
id: customer-retention
name: "Customer Retention Agent"
businessUnitId: sales
businessOwnerUserId: grace.whitfield
technicalOwnerUserId: omar.siddiq
risk: medium
purpose: "Identify accounts at risk of churn and prepare outreach briefs for account managers."
modelRefs: [meridian-70b]
budgetRef: customer-retention-budget
successMetric: at_risk_account_retained
benefitMethod: revenue_uplift
tags: [demo, fictional]
---
# Customer Retention Agent

## Purpose
Identify accounts at risk of churn and prepare outreach briefs for account managers.

## Limitations
Prepares briefs for account managers. It never contacts customers or changes account terms.

## Notes
Run by the owning team. Agent Control Plane records it in the register and does not run it.
