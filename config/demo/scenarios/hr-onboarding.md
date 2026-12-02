---
kind: ScenarioProfile
schemaVersion: 1
id: hr-onboarding
agentId: hr-onboarding
description: "Synthetic behaviour profile for the fictional HR Onboarding Agent."
seed: 1874
stage: production
cadence:
  runsPerHour: 1
  activeHoursUtc: [8, 17]
model:
  primary: tessera-mini
  fallback: null
  allowFallback: false
modelCallsPerRun: [1, 2]
tokens:
  input: [1200, 2600]
  output: [400, 900]
operatingCostMicroUsdPerRun: 1500
steps:
  - toolId: hris-read
    onDeny: fail
  - toolId: report-draft
    onDeny: fail
probabilities:
  technical: 98
  functional: 94
  business: 90
outcome:
  type: onboarding_ready
  benefitType: capacity_released
  unit: "new joiner"
  hoursPerSuccess: 1.5
  attribution: "People-operations hours released (fictional)"
humanReviewDelayMinutes: 0
dependencies: [hris-read]
history:
  days: 30
  runsPerDay: [5, 10]
---
# Scenario profile: HR Onboarding Agent (fictional)

Typed synthetic behaviour used by the external demo scenario driver. Every request it produces goes through the real
Agent Control Plane policy, approval and budget paths; denied actions are never recorded as successes.
