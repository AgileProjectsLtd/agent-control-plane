---
kind: ScenarioProfile
schemaVersion: 1
id: code-review
agentId: code-review
description: "Synthetic behaviour profile for the fictional Software Code Review Agent."
seed: 2068
stage: production
cadence:
  runsPerHour: 4
  activeHoursUtc: [8, 20]
model:
  primary: aurora-large
  fallback: meridian-70b
  allowFallback: true
modelCallsPerRun: [1, 3]
tokens:
  input: [4000, 12000]
  output: [600, 1500]
operatingCostMicroUsdPerRun: 1000
steps:
  - toolId: code-repo-read
    onDeny: fail
  - toolId: report-draft
    onDeny: skip
probabilities:
  technical: 97
  functional: 88
  business: 70
outcome:
  type: defect_found_early
  benefitType: quality
  unit: "review"
  hoursPerSuccess: 0.5
  attribution: "Defects caught before merge (fictional)"
humanReviewDelayMinutes: 0
dependencies: [code-repo-read]
history:
  days: 30
  runsPerDay: [40, 70]
---
# Scenario profile: Software Code Review Agent (fictional)

Typed synthetic behaviour used by the external demo scenario driver. Every request it produces goes through the real
Agent Control Plane policy, approval and budget paths; denied actions are never recorded as successes.
