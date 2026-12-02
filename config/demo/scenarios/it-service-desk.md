---
kind: ScenarioProfile
schemaVersion: 1
id: it-service-desk
agentId: it-service-desk
description: "Synthetic behaviour profile for the fictional IT Service Desk Agent."
seed: 1971
stage: production
cadence:
  runsPerHour: 6
  activeHoursUtc: [6, 22]
model:
  primary: meridian-70b
  fallback: null
  allowFallback: false
modelCallsPerRun: [1, 3]
tokens:
  input: [1500, 4000]
  output: [300, 800]
operatingCostMicroUsdPerRun: 1500
steps:
  - toolId: kb-read
    onDeny: fail
  - toolId: ticket-write
    onDeny: escalate
probabilities:
  technical: 71
  functional: 82
  business: 60
outcome:
  type: request_resolved
  benefitType: capacity_released
  unit: "request"
  hoursPerSuccess: 0.3
  attribution: "Service desk hours released (fictional)"
humanReviewDelayMinutes: 0
dependencies: [kb-read]
history:
  days: 30
  runsPerDay: [110, 160]
---
# Scenario profile: IT Service Desk Agent (fictional)

Typed synthetic behaviour used by the external demo scenario driver. Every request it produces goes through the real
Agent Control Plane policy, approval and budget paths; denied actions are never recorded as successes.
**Degraded:** technical success is deliberately low to demonstrate an unhealthy agent.
