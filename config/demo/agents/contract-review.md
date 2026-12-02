---
kind: AgentCard
schemaVersion: 1
id: contract-review
name: "Contract Review Agent (fictional)"
businessUnitId: risk
businessOwnerUserId: arjun.desai
technicalOwnerUserId: mei.tanaka-ross
risk: high
purpose: "Extract key clauses from supplier contracts and escalate non-standard terms to legal."
runtime:
  provider: aws
  service: lambda
  managedByACP: false
accessProfile: iam-managed
modelRefs: [aurora-large]
toolRefs: [contract-repo-read, report-draft]
budgetRef: contract-review-budget
evaluationRef: risk-evaluation
successMetric: clause_extraction_accepted
benefitMethod: capacity_released
tags: [demo, fictional]
---
# Contract Review Agent (fictional)

## Purpose
Extract key clauses from supplier contracts and escalate non-standard terms to legal.

## Limitations
97900000

## Notes
Fictional agent used by the Agent Control Plane interactive demo. Its runs are produced by an external synthetic
scenario driver; Agent Control Plane does not run agent code.
