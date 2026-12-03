---
kind: AgentCard
schemaVersion: 1
id: compliance-monitoring
name: "Compliance Monitoring Agent"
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
# Compliance Monitoring Agent

## Purpose
Inspect audit evidence for control exceptions and draft findings for the compliance team.

## Limitations
Drafts findings for human review. It never closes a control exception or alters evidence.

## Notes
Runs in the owning team's own workload. Agent Control Plane governs its model and tool access and does not run its
code.
