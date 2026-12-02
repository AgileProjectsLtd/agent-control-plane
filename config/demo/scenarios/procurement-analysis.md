---
kind: ScenarioProfile
schemaVersion: 1
id: procurement-analysis
agentId: procurement-analysis
description: "Synthetic behaviour profile for the fictional Procurement Analysis Agent."
seed: 1583
stage: production
cadence:
  runsPerHour: 2
  activeHoursUtc: [8, 18]
model:
  primary: meridian-70b
  fallback: null
  allowFallback: false
modelCallsPerRun: [2, 3]
tokens:
  input: [3000, 7000]
  output: [600, 1400]
operatingCostMicroUsdPerRun: 2500
steps:
  - toolId: erp-read
    onDeny: fail
  - toolId: report-draft
    onDeny: fail
probabilities:
  technical: 98
  functional: 91
  business: 45
outcome:
  type: saving_identified
  benefitType: realised_cost_saving
  unit: "recommendation"
  valuePerSuccessMicroUsd: 600000000
  attribution: "Negotiated unit-cost reduction (fictional)"
humanReviewDelayMinutes: 240
dependencies: [erp-read]
history:
  days: 30
  runsPerDay: [12, 20]
---
# Scenario profile: Procurement Analysis Agent (fictional)

Typed synthetic behaviour used by the external demo scenario driver. Every request it produces goes through the real
Agent Control Plane policy, approval and budget paths; denied actions are never recorded as successes.
