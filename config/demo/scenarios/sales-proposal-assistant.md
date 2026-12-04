---
kind: ScenarioProfile
schemaVersion: 1
id: sales-proposal-assistant
agentId: sales-proposal-assistant
description: "Synthetic behaviour profile for the fictional Sales Proposal Assistant."
seed: 1098
stage: production
model:
  primary: aurora-large
modelCallsPerRun: [2, 3]
tokens:
  input: [2500, 6000]
  output: [800, 1800]
probabilities:
  technical: 95
  functional: 88
  business: 30
  humanReview: 80
history:
  days: 30
  runsPerDay: [20, 32]
---
# Scenario profile: Sales Proposal Assistant (fictional)

Shapes the fictional 30-day activity history this entry starts with in a demo workspace. Nothing here describes a
real system.
