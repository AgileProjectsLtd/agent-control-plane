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
runtime:
  provider: aws
  service: lambda
  managedByACP: false
accessProfile: iam-managed
modelRefs: [meridian-70b]
toolRefs: [crm-read, report-draft]
budgetRef: customer-retention-budget
evaluationRef: sales-evaluation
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
Runs in the owning team's own workload. Agent Control Plane governs its model and tool access and does not run its
code.
