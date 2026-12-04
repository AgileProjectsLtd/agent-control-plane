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
modelRefs: [tessera-mini]
budgetRef: hr-onboarding-budget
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
Run by the owning team. Agent Control Plane records it in the register and does not run it.
