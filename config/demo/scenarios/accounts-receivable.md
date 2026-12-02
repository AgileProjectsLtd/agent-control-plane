---
kind: ScenarioProfile
schemaVersion: 1
id: accounts-receivable
agentId: accounts-receivable
description: "Synthetic behaviour profile for the fictional Accounts Receivable Agent."
seed: 1486
stage: production
cadence:
  runsPerHour: 3
  activeHoursUtc: [8, 17]
model:
  primary: quill-pro
  fallback: null
  allowFallback: false
modelCallsPerRun: [1, 2]
tokens:
  input: [1500, 3000]
  output: [400, 900]
operatingCostMicroUsdPerRun: 1500
steps:
  - toolId: ledger-read
    onDeny: fail
  - toolId: report-draft
    onDeny: fail
  - toolId: outbound-email
    onDeny: escalate
probabilities:
  technical: 96
  functional: 90
  business: 40
outcome:
  type: overdue_collected
  benefitType: working_capital
  unit: "invoice"
  attribution: "Days sales outstanding indicator; not P&L (fictional)"
humanReviewDelayMinutes: 60
dependencies: [ledger-read]
history:
  days: 30
  runsPerDay: [24, 36]
---
# Scenario profile: Accounts Receivable Agent (fictional)

Typed synthetic behaviour used by the external demo scenario driver. Every request it produces goes through the real
Agent Control Plane policy, approval and budget paths; denied actions are never recorded as successes.
