---
kind: ScenarioProfile
schemaVersion: 1
id: invoice-processing
agentId: invoice-processing
description: "Synthetic behaviour profile for the fictional Invoice Processing Agent."
seed: 1389
stage: production
cadence:
  runsPerHour: 8
  activeHoursUtc: [6, 20]
model:
  primary: aurora-small
  fallback: null
  allowFallback: false
modelCallsPerRun: [1, 2]
tokens:
  input: [1200, 2800]
  output: [200, 500]
operatingCostMicroUsdPerRun: 1200
steps:
  - toolId: erp-read
    onDeny: fail
  - toolId: erp-write
    onDeny: escalate
probabilities:
  technical: 97
  functional: 93
  business: 85
outcome:
  type: invoice_posted
  benefitType: capacity_released
  unit: "invoice"
  hoursPerSuccess: 0.2
  attribution: "Accounts payable hours released (fictional)"
humanReviewDelayMinutes: 0
dependencies: [erp-read]
history:
  days: 30
  runsPerDay: [120, 180]
---
# Scenario profile: Invoice Processing Agent (fictional)

Typed synthetic behaviour used by the external demo scenario driver. Every request it produces goes through the real
Agent Control Plane policy, approval and budget paths; denied actions are never recorded as successes.
