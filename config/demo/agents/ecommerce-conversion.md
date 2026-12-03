---
kind: AgentCard
schemaVersion: 1
id: ecommerce-conversion
name: "E-commerce Conversion Agent"
businessUnitId: sales
businessOwnerUserId: tomas.reyes
technicalOwnerUserId: omar.siddiq
risk: low
purpose: "Recommend product bundles and offers from the catalogue for online sessions."
runtime:
  provider: aws
  service: lambda
  managedByACP: false
accessProfile: registered
modelRefs: [meridian-8b]
toolRefs: [catalogue-read]
budgetRef: ecommerce-conversion-budget
evaluationRef: sales-evaluation
successMetric: recommendation_converted
benefitMethod: revenue_uplift
tags: [demo, fictional]
---
# E-commerce Conversion Agent

## Purpose
Recommend product bundles and offers from the catalogue for online sessions.

## Limitations
Recommends from the published catalogue only. It never changes prices or stock.

## Notes
Registered only: the owning team runs it in its own workload and manages its IAM role. Agent Control Plane keeps
its record, decides the requests it sends and does not run its code.
