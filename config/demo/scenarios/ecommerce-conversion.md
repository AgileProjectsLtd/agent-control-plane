---
kind: ScenarioProfile
schemaVersion: 1
id: ecommerce-conversion
agentId: ecommerce-conversion
description: "Synthetic behaviour profile for the fictional E-commerce Conversion Agent."
seed: 1292
stage: production
model:
  primary: meridian-8b
modelCallsPerRun: [1, 1]
tokens:
  input: [400, 1000]
  output: [100, 250]
probabilities:
  technical: 99
  functional: 94
  business: 6
history:
  days: 30
  runsPerDay: [250, 340]
---
# Scenario profile: E-commerce Conversion Agent (fictional)

Shapes the fictional 30-day activity history this entry starts with in a demo workspace. Nothing here describes a
real system.
