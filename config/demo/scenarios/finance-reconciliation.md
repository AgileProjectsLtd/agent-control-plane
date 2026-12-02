---
kind: ScenarioProfile
schemaVersion: 1
id: finance-reconciliation
agentId: finance-reconciliation
description: "Synthetic behaviour profile for the fictional Finance Reconciliation Agent."
seed: 2456
stage: production
cadence:
  runsPerHour: 2
  activeHoursUtc: [1, 6]
model:
  primary: tessera-mini
  fallback: null
  allowFallback: false
modelCallsPerRun: [1, 2]
tokens:
  input: [2500, 6000]
  output: [300, 700]
operatingCostMicroUsdPerRun: 1200
steps:
  - toolId: ledger-read
    onDeny: fail
  - toolId: report-draft
    onDeny: fail
probabilities:
  technical: 97
  functional: 91
  business: 80
outcome:
  type: discrepancy_flagged
  benefitType: capacity_released
  unit: "reconciliation"
  hoursPerSuccess: 0.75
  attribution: "Accountant hours released (fictional)"
humanReviewDelayMinutes: 0
dependencies: [ledger-read]
history:
  days: 30
  runsPerDay: [16, 26]
---
# Scenario profile: Finance Reconciliation Agent (fictional)

Typed synthetic behaviour used by the external demo scenario driver. Every request it produces goes through the real
Agent Control Plane policy, approval and budget paths; denied actions are never recorded as successes.
