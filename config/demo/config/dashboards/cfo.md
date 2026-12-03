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
    title: Model inference spend (estimate)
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
    title: Model inference spend by day (estimate)
  - type: line
    metrics: [model_cost_usd, verified_gross_benefit_usd]
    groupBy: month
    title: Spend and validated benefit by month
  - type: table
    metrics: [model_cost_usd, budget_utilisation, budget_reserved_usd]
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

Costs are attributed estimates unless reconciled to provider billing. Model inference cost is shown separately from
infrastructure cost. Capacity released is reported in hours and is not counted as cash unless Finance converts it.
ROI is N/A when cost or validated benefit data is insufficient.
