---
kind: ScenarioProfile
schemaVersion: 1
id: compliance-monitoring
agentId: compliance-monitoring
description: "Synthetic behaviour profile for the fictional Compliance Monitoring Agent."
seed: 2262
stage: production
model:
  primary: quill-pro
modelCallsPerRun: [1, 2]
tokens:
  input: [3000, 8000]
  output: [500, 1200]
probabilities:
  technical: 98
  functional: 89
  business: 50
history:
  days: 30
  runsPerDay: [20, 36]
---
# Scenario profile: Compliance Monitoring Agent (fictional)

Shapes the fictional 30-day activity history this entry starts with in a demo workspace. Nothing here describes a
real system.
