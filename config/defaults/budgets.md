---
kind: Budgets
schemaVersion: 1
confirmedByAdministrator: false
organisationMonthlyLimitMicroUsd: 100000000
defaults:
  production:
    monthlyLimitMicroUsd: 10000000
  sandbox:
    monthlyLimitMicroUsd: 2000000
perRun:
  maxModelCalls: 20
  maxToolCalls: 20
  maxTotalTokens: 200000
  timeoutSeconds: 900
maxConcurrentRunsPerAgentStage: 5
dailyAlertThresholdPercent: 80
budgets:
  - id: standard-agent
    production:
      monthlyLimitMicroUsd: 10000000
    sandbox:
      monthlyLimitMicroUsd: 2000000
---
# Budgets

Monetary values are integer **micro-USD** (1 USD = 1,000,000). Trial defaults: organisation 100 USD/month,
production agent 10 USD/month, sandbox agent 2 USD/month.

These are **application-level admission limits** for model permits, not an AWS account spending cap: the
worst-case cost of each call is reserved when the permit is issued. Live (non-synthetic) models get no permits
and no IAM grants until an administrator reviews these amounts and sets `confirmedByAdministrator: true`.
Enforcement periods are UTC calendar months.
