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
modelRefs: [quill-pro]
budgetRef: compliance-monitoring-budget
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
Run by the owning team. Agent Control Plane records it in the register and does not run it.
