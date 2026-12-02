---
kind: ScenarioProfile
schemaVersion: 1
id: compliance-monitoring
agentId: compliance-monitoring
description: "Synthetic behaviour profile for the fictional Compliance Monitoring Agent."
seed: 2262
stage: production
cadence:
  runsPerHour: 2
  activeHoursUtc: [0, 23]
model:
  primary: quill-pro
  fallback: null
  allowFallback: false
modelCallsPerRun: [1, 2]
tokens:
  input: [3000, 8000]
  output: [500, 1200]
operatingCostMicroUsdPerRun: 2000
steps:
  - toolId: audit-evidence-read
    onDeny: fail
  - toolId: report-draft
    onDeny: fail
probabilities:
  technical: 98
  functional: 89
  business: 50
outcome:
  type: exception_detected
  benefitType: risk
  unit: "finding"
  attribution: "Control exceptions detected early (fictional risk indicator)"
humanReviewDelayMinutes: 180
dependencies: [audit-evidence-read]
history:
  days: 30
  runsPerDay: [20, 36]
---
# Scenario profile: Compliance Monitoring Agent (fictional)

Typed synthetic behaviour used by the external demo scenario driver. Every request it produces goes through the real
Agent Control Plane policy, approval and budget paths; denied actions are never recorded as successes.
