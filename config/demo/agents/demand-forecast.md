---
kind: AgentCard
schemaVersion: 1
id: demand-forecast
name: "Demand Forecast Agent (fictional)"
businessUnitId: operations
businessOwnerUserId: ravi.kapoor
technicalOwnerUserId: felix.okonkwo
risk: low
purpose: "Produce weekly demand forecasts from historical sales to reduce waste."
runtime:
  provider: aws
  service: lambda
  managedByACP: false
accessProfile: iam-managed
modelRefs: [meridian-70b, meridian-8b]
toolRefs: [sales-history-read, report-draft]
budgetRef: demand-forecast-budget
evaluationRef: engineering-evaluation
successMetric: forecast_within_tolerance
benefitMethod: avoided_cost
tags: [demo, fictional]
---
# Demand Forecast Agent (fictional)

## Purpose
Produce weekly demand forecasts from historical sales to reduce waste.

## Limitations
7400000

## Notes
Fictional agent used by the Agent Control Plane interactive demo. Its runs are produced by an external synthetic
scenario driver; Agent Control Plane does not run agent code.
