---
kind: ScenarioProfile
schemaVersion: 1
id: customer-support-triage
agentId: customer-support-triage
description: "Synthetic behaviour profile for the fictional Customer Support Triage Agent."
seed: 1777
stage: production
cadence:
  runsPerHour: 12
model:
  primary: meridian-8b
  fallback: tessera-mini
  allowFallback: true
modelCallsPerRun: [1, 1]
tokens:
  input: [500, 1400]
  output: [80, 200]
operatingCostMicroUsdPerRun: 400
steps:
  - toolId: ticket-read
    onDeny: fail
  - toolId: ticket-write
    onDeny: escalate
probabilities:
  technical: 98
  functional: 93
  business: 80
outcome:
  type: ticket_routed
  benefitType: capacity_released
  unit: "ticket"
  hoursPerSuccess: 0.08
  attribution: "Support agent minutes released (fictional)"
humanReviewDelayMinutes: 0
dependencies: [ticket-read]
history:
  days: 30
  runsPerDay: [260, 360]
---
# Scenario profile: Customer Support Triage Agent (fictional)

Typed synthetic behaviour used by the external demo scenario driver. Every request it produces goes through the real
Agent Control Plane policy, approval and budget paths; denied actions are never recorded as successes.
