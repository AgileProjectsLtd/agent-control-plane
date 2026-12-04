---
kind: ScenarioProfile
schemaVersion: 1
id: customer-support-triage
agentId: customer-support-triage
description: "Synthetic behaviour profile for the fictional Customer Support Triage Agent."
seed: 1777
stage: production
model:
  primary: meridian-8b
modelCallsPerRun: [1, 1]
tokens:
  input: [500, 1400]
  output: [80, 200]
probabilities:
  technical: 98
  functional: 93
  business: 80
  humanReview: 80
history:
  days: 30
  runsPerDay: [260, 360]
---
# Scenario profile: Customer Support Triage Agent (fictional)

Shapes the fictional 30-day activity history this entry starts with in a demo workspace. Nothing here describes a
real system.
