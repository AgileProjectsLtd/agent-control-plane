---
kind: Budgets
schemaVersion: 1
organisationMonthlyLimitMicroUsd: 688000000
defaults:
  production:
    monthlyLimitMicroUsd: 10000000
  sandbox:
    monthlyLimitMicroUsd: 2000000
dailyAlertThresholdPercent: 80
budgets:
  - id: sales-lead-qualification-budget
    production:
      monthlyLimitMicroUsd: 8100000
    sandbox:
      monthlyLimitMicroUsd: 2000000
  - id: sales-proposal-assistant-budget
    production:
      monthlyLimitMicroUsd: 110500000
    sandbox:
      monthlyLimitMicroUsd: 2000000
  - id: customer-retention-budget
    production:
      monthlyLimitMicroUsd: 7100000
    sandbox:
      monthlyLimitMicroUsd: 2000000
  - id: ecommerce-conversion-budget
    production:
      monthlyLimitMicroUsd: 2100000
    sandbox:
      monthlyLimitMicroUsd: 2000000
  - id: invoice-processing-budget
    production:
      monthlyLimitMicroUsd: 7800000
    sandbox:
      monthlyLimitMicroUsd: 2000000
  - id: accounts-receivable-budget
    production:
      monthlyLimitMicroUsd: 25300000
    sandbox:
      monthlyLimitMicroUsd: 2000000
  - id: procurement-analysis-budget
    production:
      monthlyLimitMicroUsd: 9500000
    sandbox:
      monthlyLimitMicroUsd: 2000000
  - id: purchase-order-assistant-budget
    production:
      monthlyLimitMicroUsd: 3700000
    sandbox:
      monthlyLimitMicroUsd: 2000000
  - id: customer-support-triage-budget
    production:
      monthlyLimitMicroUsd: 4400000
    sandbox:
      monthlyLimitMicroUsd: 2000000
  - id: hr-onboarding-budget
    production:
      monthlyLimitMicroUsd: 1100000
    sandbox:
      monthlyLimitMicroUsd: 2000000
  - id: it-service-desk-budget
    production:
      monthlyLimitMicroUsd: 37500000
    sandbox:
      monthlyLimitMicroUsd: 2000000
  - id: code-review-budget
    production:
      monthlyLimitMicroUsd: 181100000
    sandbox:
      monthlyLimitMicroUsd: 2000000
  - id: demand-forecast-budget
    production:
      monthlyLimitMicroUsd: 7400000
    sandbox:
      monthlyLimitMicroUsd: 2000000
  - id: compliance-monitoring-budget
    production:
      monthlyLimitMicroUsd: 43400000
    sandbox:
      monthlyLimitMicroUsd: 2000000
  - id: contract-review-budget
    production:
      monthlyLimitMicroUsd: 97900000
    sandbox:
      monthlyLimitMicroUsd: 2000000
  - id: finance-reconciliation-budget
    production:
      monthlyLimitMicroUsd: 3900000
    sandbox:
      monthlyLimitMicroUsd: 2000000
---
# Budgets

Fictional monthly limits in integer micro-USD. They are sized so that the seeded 30-day history sits at roughly
40–80% of each entry's limit. A budget here is a limit compared with recorded spend; costs are fictional and no
real money is involved.
