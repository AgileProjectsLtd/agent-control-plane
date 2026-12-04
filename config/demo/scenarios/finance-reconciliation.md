---
kind: ScenarioProfile
schemaVersion: 1
id: finance-reconciliation
agentId: finance-reconciliation
description: "Synthetic behaviour profile for the fictional Finance Reconciliation Agent."
seed: 2456
stage: production
model:
  primary: tessera-mini
modelCallsPerRun: [1, 2]
tokens:
  input: [2500, 6000]
  output: [300, 700]
probabilities:
  technical: 97
  functional: 91
  business: 80
history:
  days: 30
  runsPerDay: [16, 26]
---
# Scenario profile: Finance Reconciliation Agent (fictional)

Shapes the fictional 30-day activity history this entry starts with in a demo workspace. Nothing here describes a
real system.
