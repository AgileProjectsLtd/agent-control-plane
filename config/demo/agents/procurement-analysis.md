---
kind: AgentCard
schemaVersion: 1
id: procurement-analysis
name: "Procurement Analysis Agent"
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
# Procurement Analysis Agent

## Purpose
Compare supplier quotes and spend history and recommend sourcing options.

## Limitations
Recommends sourcing options. It never commits spend or contacts suppliers.

## Notes
Runs in the owning team's own workload. Agent Control Plane governs its model and tool access and does not run its
code.
