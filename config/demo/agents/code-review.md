---
kind: AgentCard
schemaVersion: 1
id: code-review
name: "Software Code Review Agent (fictional)"
businessUnitId: technology
businessOwnerUserId: felix.okonkwo
technicalOwnerUserId: ravi.kapoor
risk: low
purpose: "Review pull requests for common defects and summarise findings for engineers."
runtime:
  provider: aws
  service: lambda
  managedByACP: false
accessProfile: iam-managed
modelRefs: [aurora-large, meridian-70b]
toolRefs: [code-repo-read, report-draft]
budgetRef: code-review-budget
evaluationRef: engineering-evaluation
successMetric: review_defect_confirmed
benefitMethod: quality
tags: [demo, fictional]
---
# Software Code Review Agent (fictional)

## Purpose
Review pull requests for common defects and summarise findings for engineers.

## Limitations
181100000

## Notes
Fictional agent used by the Agent Control Plane interactive demo. Its runs are produced by an external synthetic
scenario driver; Agent Control Plane does not run agent code.
