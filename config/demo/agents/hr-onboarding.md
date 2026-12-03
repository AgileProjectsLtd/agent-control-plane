---
kind: AgentCard
schemaVersion: 1
id: hr-onboarding
name: "HR Onboarding Agent"
businessUnitId: people
businessOwnerUserId: noah.adeyemi
technicalOwnerUserId: chloe.marchetti
risk: medium
purpose: "Prepare personalised onboarding checklists for new joiners from the HR system."
runtime:
  provider: aws
  service: lambda
  managedByACP: false
accessProfile: iam-managed
modelRefs: [tessera-mini]
toolRefs: [hris-read, report-draft]
budgetRef: hr-onboarding-budget
evaluationRef: service-evaluation
successMetric: onboarding_checklist_accepted
benefitMethod: capacity_released
tags: [demo, fictional]
---
# HR Onboarding Agent

## Purpose
Prepare personalised onboarding checklists for new joiners from the HR system.

## Limitations
Prepares checklists from the HR system. It never changes employee records or pay.

## Notes
Runs in the owning team's own workload. Agent Control Plane governs its model and tool access and does not run its
code.
