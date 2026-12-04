---
kind: ScenarioProfile
schemaVersion: 1
id: hr-onboarding
agentId: hr-onboarding
description: "Synthetic behaviour profile for the fictional HR Onboarding Agent."
seed: 1874
stage: production
model:
  primary: tessera-mini
modelCallsPerRun: [1, 2]
tokens:
  input: [1200, 2600]
  output: [400, 900]
probabilities:
  technical: 98
  functional: 94
  business: 90
history:
  days: 30
  runsPerDay: [5, 10]
---
# Scenario profile: HR Onboarding Agent (fictional)

Shapes the fictional 30-day activity history this entry starts with in a demo workspace. Nothing here describes a
real system.
