---
kind: ScenarioProfile
schemaVersion: 1
id: it-service-desk
agentId: it-service-desk
description: "Synthetic behaviour profile for the fictional IT Service Desk Agent."
seed: 1971
stage: production
model:
  primary: meridian-70b
modelCallsPerRun: [1, 3]
tokens:
  input: [1500, 4000]
  output: [300, 800]
probabilities:
  technical: 71
  functional: 82
  business: 60
  humanReview: 80
history:
  days: 30
  runsPerDay: [110, 160]
---
# Scenario profile: IT Service Desk Agent (fictional)

Shapes the fictional 30-day activity history this entry starts with in a demo workspace. Nothing here describes a
real system.
