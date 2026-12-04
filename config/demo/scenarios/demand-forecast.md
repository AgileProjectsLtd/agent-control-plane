---
kind: ScenarioProfile
schemaVersion: 1
id: demand-forecast
agentId: demand-forecast
description: "Synthetic behaviour profile for the fictional Demand Forecast Agent."
seed: 2165
stage: production
model:
  primary: meridian-70b
modelCallsPerRun: [2, 4]
tokens:
  input: [6000, 15000]
  output: [1200, 2500]
probabilities:
  technical: 99
  functional: 90
  business: 65
history:
  days: 30
  runsPerDay: [4, 8]
---
# Scenario profile: Demand Forecast Agent (fictional)

Shapes the fictional 30-day activity history this entry starts with in a demo workspace. Nothing here describes a
real system.
