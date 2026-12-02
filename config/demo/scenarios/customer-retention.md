---
kind: ScenarioProfile
schemaVersion: 1
id: customer-retention
agentId: customer-retention
description: "Synthetic behaviour profile for the fictional Customer Retention Agent."
seed: 1195
stage: production
cadence:
  runsPerHour: 4
  activeHoursUtc: [7, 19]
model:
  primary: meridian-70b
  fallback: null
  allowFallback: false
modelCallsPerRun: [1, 2]
tokens:
  input: [1500, 3500]
  output: [300, 700]
operatingCostMicroUsdPerRun: 2000
steps:
  - toolId: crm-read
    onDeny: fail
  - toolId: report-draft
    onDeny: fail
probabilities:
  technical: 96
  functional: 90
  business: 25
outcome:
  type: account_retained
  benefitType: revenue_uplift
  unit: "account"
  valuePerSuccessMicroUsd: 4000000000
  marginPercent: 30
  attribution: "Retained annual revenue on flagged accounts (fictional)"
humanReviewDelayMinutes: 120
dependencies: [crm-read]
history:
  days: 30
  runsPerDay: [30, 45]
---
# Scenario profile: Customer Retention Agent (fictional)

Typed synthetic behaviour used by the external demo scenario driver. Every request it produces goes through the real
Agent Control Plane policy, approval and budget paths; denied actions are never recorded as successes.
