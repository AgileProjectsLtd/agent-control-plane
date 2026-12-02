---
kind: ScenarioProfile
schemaVersion: 1
id: demand-forecast
agentId: demand-forecast
description: "Synthetic behaviour profile for the fictional Demand Forecast Agent."
seed: 2165
stage: production
cadence:
  runsPerHour: 1
  activeHoursUtc: [2, 6]
model:
  primary: meridian-70b
  fallback: meridian-8b
  allowFallback: true
modelCallsPerRun: [2, 4]
tokens:
  input: [6000, 15000]
  output: [1200, 2500]
operatingCostMicroUsdPerRun: 3000
steps:
  - toolId: sales-history-read
    onDeny: fail
  - toolId: report-draft
    onDeny: fail
probabilities:
  technical: 99
  functional: 90
  business: 65
outcome:
  type: waste_avoided
  benefitType: avoided_cost
  unit: "forecast"
  valuePerSuccessMicroUsd: 350000000
  attribution: "Avoided write-offs vs naive forecast (fictional)"
humanReviewDelayMinutes: 0
dependencies: [sales-history-read]
history:
  days: 30
  runsPerDay: [4, 8]
---
# Scenario profile: Demand Forecast Agent (fictional)

Typed synthetic behaviour used by the external demo scenario driver. Every request it produces goes through the real
Agent Control Plane policy, approval and budget paths; denied actions are never recorded as successes.
