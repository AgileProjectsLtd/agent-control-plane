---
kind: ScenarioProfile
schemaVersion: 1
id: sales-lead-qualification
agentId: sales-lead-qualification
description: "Synthetic behaviour profile for the fictional Sales Lead Qualification Agent."
seed: 1001
stage: production
cadence:
  runsPerHour: 10
  activeHoursUtc: [7, 19]
model:
  primary: aurora-small
  fallback: null
  allowFallback: false
modelCallsPerRun: [1, 2]
tokens:
  input: [900, 2200]
  output: [150, 400]
operatingCostMicroUsdPerRun: 1500
steps:
  - toolId: crm-read
    onDeny: fail
  - toolId: crm-write
    onDeny: escalate
probabilities:
  technical: 97
  functional: 92
  business: 35
outcome:
  type: qualified_opportunity
  benefitType: revenue_uplift
  unit: "opportunity"
  valuePerSuccessMicroUsd: 2500000000
  marginPercent: 18
  attribution: "Pipeline attributed to agent-qualified leads (fictional)"
humanReviewDelayMinutes: 0
dependencies: [crm-read]
history:
  days: 30
  runsPerDay: [90, 140]
---
# Scenario profile: Sales Lead Qualification Agent (fictional)

Typed synthetic behaviour used by the external demo scenario driver. Every request it produces goes through the real
Agent Control Plane policy, approval and budget paths; denied actions are never recorded as successes.
