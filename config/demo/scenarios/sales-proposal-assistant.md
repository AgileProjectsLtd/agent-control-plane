---
kind: ScenarioProfile
schemaVersion: 1
id: sales-proposal-assistant
agentId: sales-proposal-assistant
description: "Synthetic behaviour profile for the fictional Sales Proposal Assistant."
seed: 1098
stage: production
cadence:
  runsPerHour: 3
  activeHoursUtc: [8, 18]
model:
  primary: aurora-large
  fallback: quill-pro
  allowFallback: false
modelCallsPerRun: [2, 3]
tokens:
  input: [2500, 6000]
  output: [800, 1800]
operatingCostMicroUsdPerRun: 6000
steps:
  - toolId: crm-read
    onDeny: fail
  - toolId: proposal-draft
    onDeny: fail
  - toolId: outbound-email
    onDeny: escalate
probabilities:
  technical: 95
  functional: 88
  business: 30
outcome:
  type: proposal_accepted
  benefitType: revenue_uplift
  unit: "proposal"
  valuePerSuccessMicroUsd: 12000000000
  marginPercent: 22
  attribution: "Proposal win margin attributed after sales review (fictional)"
humanReviewDelayMinutes: 45
dependencies: [crm-read]
history:
  days: 30
  runsPerDay: [20, 32]
---
# Scenario profile: Sales Proposal Assistant (fictional)

Typed synthetic behaviour used by the external demo scenario driver. Every request it produces goes through the real
Agent Control Plane policy, approval and budget paths; denied actions are never recorded as successes.
