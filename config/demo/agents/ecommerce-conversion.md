---
kind: AgentCard
schemaVersion: 1
id: ecommerce-conversion
name: "E-commerce Conversion Agent (fictional)"
businessUnitId: sales
businessOwnerUserId: tomas.reyes
technicalOwnerUserId: omar.siddiq
risk: low
purpose: "Recommend product bundles and offers from the catalogue for online sessions."
runtime:
  provider: aws
  service: lambda
  managedByACP: false
accessProfile: iam-managed
modelRefs: [meridian-8b]
toolRefs: [catalogue-read]
budgetRef: ecommerce-conversion-budget
evaluationRef: sales-evaluation
successMetric: recommendation_converted
benefitMethod: revenue_uplift
tags: [demo, fictional]
---
# E-commerce Conversion Agent (fictional)

## Purpose
Recommend product bundles and offers from the catalogue for online sessions.

## Limitations
2100000

## Notes
Fictional agent used by the Agent Control Plane interactive demo. Its runs are produced by an external synthetic
scenario driver; Agent Control Plane does not run agent code.
