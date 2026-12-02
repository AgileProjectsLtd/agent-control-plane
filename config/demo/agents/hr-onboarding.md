---
kind: AgentCard
schemaVersion: 1
id: hr-onboarding
name: "HR Onboarding Agent (fictional)"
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
# HR Onboarding Agent (fictional)

## Purpose
Prepare personalised onboarding checklists for new joiners from the HR system.

## Limitations
1100000

## Notes
Fictional agent used by the Agent Control Plane interactive demo. Its runs are produced by an external synthetic
scenario driver; Agent Control Plane does not run agent code.
