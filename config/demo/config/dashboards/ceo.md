---
kind: Dashboard
schemaVersion: 1
id: ceo
requiredRole: ceo
title: Estate, adoption and value
period: last_30_days
stage: production
widgets:
  - type: kpi
    metric: registered_agents
    title: Registered agents
  - type: kpi
    metric: active_production_agents
    title: Active production agents
  - type: kpi
    metric: verified_gross_benefit_usd
    title: Validated benefit
  - type: kpi
    metric: net_operating_benefit_usd
    title: Net operating benefit
  - type: kpi
    metric: business_outcome_coverage
    title: Business outcome coverage
  - type: bar
    metrics: [run_count]
    groupBy: business_unit
    title: Adoption by business unit
  - type: table
    metrics: [claimed_benefit_usd, verified_gross_benefit_usd]
    groupBy: agent
    title: Claimed vs validated value by agent
  - type: line
    metrics: [run_count]
    groupBy: day
    title: Run trend
  - type: table
    metrics: [run_count, verified_gross_benefit_usd, model_cost_usd]
    groupBy: agent
    limit: 10
    title: Top contributing agents
---
# CEO dashboard

What AI is deployed, and is adoption creating verified value? Benefits shown as validated have been approved by
Finance; claimed values are shown separately. Unknown values display as N/A, never as zero.
