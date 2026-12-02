---
kind: ScenarioProfile
schemaVersion: 1
id: purchase-order-assistant
agentId: purchase-order-assistant
description: "Synthetic behaviour profile for the fictional Purchase Order Assistant."
seed: 1680
stage: production
cadence:
  runsPerHour: 4
  activeHoursUtc: [7, 18]
model:
  primary: aurora-small
  fallback: null
  allowFallback: false
modelCallsPerRun: [1, 2]
tokens:
  input: [1000, 2400]
  output: [200, 500]
operatingCostMicroUsdPerRun: 1000
steps:
  - toolId: erp-read
    onDeny: fail
  - toolId: purchase-order-draft
    onDeny: fail
  - toolId: erp-write
    onDeny: fail
probabilities:
  technical: 97
  functional: 92
  business: 88
outcome:
  type: purchase_order_created
  benefitType: capacity_released
  unit: "purchase order"
  hoursPerSuccess: 0.25
  attribution: "Buyer hours released (fictional)"
humanReviewDelayMinutes: 30
dependencies: [erp-read]
history:
  days: 30
  runsPerDay: [45, 70]
---
# Scenario profile: Purchase Order Assistant (fictional)

Typed synthetic behaviour used by the external demo scenario driver. Every request it produces goes through the real
Agent Control Plane policy, approval and budget paths; denied actions are never recorded as successes.
