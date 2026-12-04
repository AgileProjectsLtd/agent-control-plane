---
kind: Dashboard
schemaVersion: 1
id: cfo
requiredRole: cfo
title: Cost, budgets and value
period: last_30_days
stage: production
widgets:
  - type: kpi
    metric: model_cost_usd
    title: AI running cost (recorded)
  - type: kpi
    metric: verified_gross_benefit_usd
    title: Validated benefit
  - type: kpi
    metric: operating_roi
    title: Operating ROI
  - type: kpi
    metric: cost_per_success
    title: Cost per verified success
  - type: line
    metrics: [model_cost_usd]
    groupBy: day
    title: AI running cost by day (recorded)
  - type: line
    metrics: [model_cost_usd, verified_gross_benefit_usd]
    groupBy: month
    title: Spend and validated benefit by month
  - type: table
    metrics: [model_cost_usd, budget_utilisation]
    groupBy: agent
    title: Spend and budget utilisation by agent
  - type: bar
    metrics: [model_cost_usd]
    groupBy: model
    title: Spend by model
  - type: bar
    metrics: [model_cost_usd]
    groupBy: business_unit
    title: Spend by business unit
  - type: table
    metrics: [claimed_benefit_usd, verified_gross_benefit_usd, realised_benefit_usd, capacity_released_hours]
    groupBy: agent
    title: Benefits pipeline
---
# CFO dashboard

Costs are as recorded in daily activity summaries; they are not reconciled to provider billing. Capacity released is
reported in hours and is not counted as cash unless Finance converts it. ROI is N/A when cost or validated benefit
data is insufficient.
