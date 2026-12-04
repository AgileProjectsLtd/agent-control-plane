---
kind: ScenarioProfile
schemaVersion: 1
id: purchase-order-assistant
agentId: purchase-order-assistant
description: "Synthetic behaviour profile for the fictional Purchase Order Assistant."
seed: 1680
stage: production
model:
  primary: aurora-small
modelCallsPerRun: [1, 2]
tokens:
  input: [1000, 2400]
  output: [200, 500]
probabilities:
  technical: 97
  functional: 92
  business: 88
history:
  days: 30
  runsPerDay: [45, 70]
---
# Scenario profile: Purchase Order Assistant (fictional)

Shapes the fictional 30-day activity history this entry starts with in a demo workspace. Nothing here describes a
real system.
