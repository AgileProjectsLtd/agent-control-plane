---
kind: AgentCard
schemaVersion: 1
id: procurement-analysis
name: "Procurement Analysis Agent (fictional)"
businessUnitId: operations
businessOwnerUserId: isla.mcrae
technicalOwnerUserId: ravi.kapoor
risk: low
purpose: "Compare supplier quotes and spend history and recommend sourcing options."
runtime:
  provider: aws
  service: lambda
  managedByACP: false
accessProfile: iam-managed
modelRefs: [meridian-70b]
toolRefs: [erp-read, report-draft]
budgetRef: procurement-analysis-budget
evaluationRef: operations-evaluation
successMetric: sourcing_saving_confirmed
benefitMethod: realised_cost_saving
tags: [demo, fictional]
---
# Procurement Analysis Agent (fictional)

## Purpose
Compare supplier quotes and spend history and recommend sourcing options.

## Limitations
9500000

## Notes
Fictional agent used by the Agent Control Plane interactive demo. Its runs are produced by an external synthetic
scenario driver; Agent Control Plane does not run agent code.
