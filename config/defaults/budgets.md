---
kind: Budgets
schemaVersion: 1
organisationMonthlyLimitMicroUsd: 100000000
defaults:
  production:
    monthlyLimitMicroUsd: 10000000
  sandbox:
    monthlyLimitMicroUsd: 2000000
dailyAlertThresholdPercent: 80
budgets:
  - id: standard-agent
    production:
      monthlyLimitMicroUsd: 10000000
    sandbox:
      monthlyLimitMicroUsd: 2000000
---
# Budgets

Monetary values are integer **micro-USD** (1 USD = 1,000,000). Starting defaults: organisation 100 USD/month,
each entry 10 USD/month in production and 2 USD/month in sandbox.

A budget is a **monthly limit compared with recorded spend**. It is a reporting threshold, not a spending cap:
Agent Control Plane does not sit in the path of any AI tool and cannot stop a provider from charging. Periods are
UTC calendar months.
