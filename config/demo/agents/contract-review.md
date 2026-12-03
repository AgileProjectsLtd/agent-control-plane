---
kind: AgentCard
schemaVersion: 1
id: contract-review
name: "Contract Review Agent"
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
# Contract Review Agent

## Purpose
Extract key clauses from supplier contracts and escalate non-standard terms to legal.

## Limitations
Flags clauses for legal review. It gives no legal advice and never amends or signs a contract.

## Notes
Runs in the owning team's own workload. Agent Control Plane governs its model and tool access and does not run its
code.
