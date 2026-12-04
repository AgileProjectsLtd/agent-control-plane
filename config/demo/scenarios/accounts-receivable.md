---
kind: ScenarioProfile
schemaVersion: 1
id: accounts-receivable
agentId: accounts-receivable
description: "Synthetic behaviour profile for the fictional Accounts Receivable Agent."
seed: 1486
stage: production
model:
  primary: quill-pro
modelCallsPerRun: [1, 2]
tokens:
  input: [1500, 3000]
  output: [400, 900]
probabilities:
  technical: 96
  functional: 90
  business: 40
  humanReview: 80
history:
  days: 30
  runsPerDay: [24, 36]
---
# Scenario profile: Accounts Receivable Agent (fictional)

Shapes the fictional 30-day activity history this entry starts with in a demo workspace. Nothing here describes a
real system.
