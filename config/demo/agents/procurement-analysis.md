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
modelRefs: [meridian-70b]
budgetRef: procurement-analysis-budget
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
Run by the owning team. Agent Control Plane records it in the register and does not run it.
