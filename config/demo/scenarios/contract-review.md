---
kind: ScenarioProfile
schemaVersion: 1
id: contract-review
agentId: contract-review
description: "Synthetic behaviour profile for the fictional Contract Review Agent."
seed: 2359
stage: production
model:
  primary: aurora-large
modelCallsPerRun: [2, 4]
tokens:
  input: [8000, 20000]
  output: [1000, 2400]
probabilities:
  technical: 96
  functional: 87
  business: 75
  humanReview: 80
history:
  days: 30
  runsPerDay: [8, 14]
---
# Scenario profile: Contract Review Agent (fictional)

Shapes the fictional 30-day activity history this entry starts with in a demo workspace. Nothing here describes a
real system.
