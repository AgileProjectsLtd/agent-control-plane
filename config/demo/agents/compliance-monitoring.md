---
kind: AgentCard
schemaVersion: 1
id: compliance-monitoring
name: "Compliance Monitoring Agent (fictional)"
businessUnitId: risk
businessOwnerUserId: mei.tanaka-ross
technicalOwnerUserId: daniel.mensah
risk: high
purpose: "Inspect audit evidence for control exceptions and draft findings for the compliance team."
runtime:
  provider: aws
  service: lambda
  managedByACP: false
accessProfile: iam-managed
modelRefs: [quill-pro]
toolRefs: [audit-evidence-read, report-draft]
budgetRef: compliance-monitoring-budget
evaluationRef: risk-evaluation
successMetric: finding_confirmed
benefitMethod: risk
tags: [demo, fictional]
---
# Compliance Monitoring Agent (fictional)

## Purpose
Inspect audit evidence for control exceptions and draft findings for the compliance team.

## Limitations
43400000

## Notes
Fictional agent used by the Agent Control Plane interactive demo. Its runs are produced by an external synthetic
scenario driver; Agent Control Plane does not run agent code.
