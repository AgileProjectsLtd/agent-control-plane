---
kind: ScenarioProfile
schemaVersion: 1
id: invoice-processing
agentId: invoice-processing
description: "Synthetic behaviour profile for the fictional Invoice Processing Agent."
seed: 1389
stage: production
model:
  primary: aurora-small
modelCallsPerRun: [1, 2]
tokens:
  input: [1200, 2800]
  output: [200, 500]
probabilities:
  technical: 97
  functional: 93
  business: 85
  humanReview: 80
history:
  days: 30
  runsPerDay: [120, 180]
---
# Scenario profile: Invoice Processing Agent (fictional)

Shapes the fictional 30-day activity history this entry starts with in a demo workspace. Nothing here describes a
real system.
