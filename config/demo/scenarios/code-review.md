---
kind: ScenarioProfile
schemaVersion: 1
id: code-review
agentId: code-review
description: "Synthetic behaviour profile for the fictional Software Code Review Agent."
seed: 2068
stage: production
model:
  primary: aurora-large
modelCallsPerRun: [1, 3]
tokens:
  input: [4000, 12000]
  output: [600, 1500]
probabilities:
  technical: 97
  functional: 88
  business: 70
history:
  days: 30
  runsPerDay: [40, 70]
---
# Scenario profile: Software Code Review Agent (fictional)

Shapes the fictional 30-day activity history this entry starts with in a demo workspace. Nothing here describes a
real system.
