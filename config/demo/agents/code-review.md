---
kind: AgentCard
schemaVersion: 1
id: code-review
name: "Software Code Review Agent"
businessUnitId: technology
businessOwnerUserId: felix.okonkwo
technicalOwnerUserId: ravi.kapoor
risk: low
purpose: "Review pull requests for common defects and summarise findings for engineers."
modelRefs: [aurora-large, meridian-70b]
budgetRef: code-review-budget
successMetric: review_defect_confirmed
benefitMethod: quality
tags: [demo, fictional]
---
# Software Code Review Agent

## Purpose
Review pull requests for common defects and summarise findings for engineers.

## Limitations
Comments on pull requests only. It never approves, merges or changes code.

## Notes
Registered only: the owning team runs it in its own workload and manages its IAM role. Agent Control Plane keeps
its record, decides the requests it sends and does not run its code.
