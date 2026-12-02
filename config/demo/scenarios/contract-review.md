---
kind: ScenarioProfile
schemaVersion: 1
id: contract-review
agentId: contract-review
description: "Synthetic behaviour profile for the fictional Contract Review Agent."
seed: 2359
stage: production
cadence:
  runsPerHour: 1
  activeHoursUtc: [8, 18]
model:
  primary: aurora-large
  fallback: null
  allowFallback: false
modelCallsPerRun: [2, 4]
tokens:
  input: [8000, 20000]
  output: [1000, 2400]
operatingCostMicroUsdPerRun: 5000
steps:
  - toolId: contract-repo-read
    onDeny: fail
  - toolId: report-draft
    onDeny: escalate
probabilities:
  technical: 96
  functional: 87
  business: 75
outcome:
  type: contract_reviewed
  benefitType: capacity_released
  unit: "contract"
  hoursPerSuccess: 2.0
  attribution: "Legal review hours released (fictional)"
humanReviewDelayMinutes: 360
dependencies: [contract-repo-read]
history:
  days: 30
  runsPerDay: [8, 14]
---
# Scenario profile: Contract Review Agent (fictional)

Typed synthetic behaviour used by the external demo scenario driver. Every request it produces goes through the real
Agent Control Plane policy, approval and budget paths; denied actions are never recorded as successes.
