---
kind: AgentCard
schemaVersion: 1
id: demand-forecast
name: "Demand Forecast Agent"
businessUnitId: operations
businessOwnerUserId: ravi.kapoor
technicalOwnerUserId: felix.okonkwo
risk: low
purpose: "Produce weekly demand forecasts from historical sales to reduce waste."
modelRefs: [meridian-70b, meridian-8b]
budgetRef: demand-forecast-budget
successMetric: forecast_within_tolerance
benefitMethod: avoided_cost
tags: [demo, fictional]
---
# Demand Forecast Agent

## Purpose
Produce weekly demand forecasts from historical sales to reduce waste.

## Limitations
Produces forecasts for planners. It never places or changes orders.

## Notes
Registered only: the owning team runs it in its own workload and manages its IAM role. Agent Control Plane keeps
its record, decides the requests it sends and does not run its code.
