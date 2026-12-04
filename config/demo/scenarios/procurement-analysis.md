---
kind: ScenarioProfile
schemaVersion: 1
id: procurement-analysis
agentId: procurement-analysis
description: "Synthetic behaviour profile for the fictional Procurement Analysis Agent."
seed: 1583
stage: production
model:
  primary: meridian-70b
modelCallsPerRun: [2, 3]
tokens:
  input: [3000, 7000]
  output: [600, 1400]
probabilities:
  technical: 98
  functional: 91
  business: 45
history:
  days: 30
  runsPerDay: [12, 20]
---
# Scenario profile: Procurement Analysis Agent (fictional)

Shapes the fictional 30-day activity history this entry starts with in a demo workspace. Nothing here describes a
real system.
