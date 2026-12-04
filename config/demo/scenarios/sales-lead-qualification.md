---
kind: ScenarioProfile
schemaVersion: 1
id: sales-lead-qualification
agentId: sales-lead-qualification
description: "Synthetic behaviour profile for the fictional Sales Lead Qualification Agent."
seed: 1001
stage: production
model:
  primary: aurora-small
modelCallsPerRun: [1, 2]
tokens:
  input: [900, 2200]
  output: [150, 400]
probabilities:
  technical: 97
  functional: 92
  business: 35
  humanReview: 80
history:
  days: 30
  runsPerDay: [90, 140]
---
# Scenario profile: Sales Lead Qualification Agent (fictional)

Shapes the fictional 30-day activity history this entry starts with in a demo workspace. Nothing here describes a
real system.
