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
modelRefs: [aurora-large]
budgetRef: contract-review-budget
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
Run by the owning team. Agent Control Plane records it in the register and does not run it.
