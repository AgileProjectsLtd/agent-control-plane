---
kind: ScenarioProfile
schemaVersion: 1
id: customer-retention
agentId: customer-retention
description: "Synthetic behaviour profile for the fictional Customer Retention Agent."
seed: 1195
stage: production
model:
  primary: meridian-70b
modelCallsPerRun: [1, 2]
tokens:
  input: [1500, 3500]
  output: [300, 700]
probabilities:
  technical: 96
  functional: 90
  business: 25
history:
  days: 30
  runsPerDay: [30, 45]
---
# Scenario profile: Customer Retention Agent (fictional)

Shapes the fictional 30-day activity history this entry starts with in a demo workspace. Nothing here describes a
real system.
