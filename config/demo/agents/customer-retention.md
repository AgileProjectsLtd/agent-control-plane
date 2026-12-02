---
kind: AgentCard
schemaVersion: 1
id: customer-retention
name: "Customer Retention Agent (fictional)"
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
# Customer Retention Agent (fictional)

## Purpose
Identify accounts at risk of churn and prepare outreach briefs for account managers.

## Limitations
7100000

## Notes
Fictional agent used by the Agent Control Plane interactive demo. Its runs are produced by an external synthetic
scenario driver; Agent Control Plane does not run agent code.
