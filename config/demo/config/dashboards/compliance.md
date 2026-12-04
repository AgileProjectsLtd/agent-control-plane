---
kind: Dashboard
schemaVersion: 1
id: compliance
requiredRole: compliance
title: Coverage, ownership and audit
period: last_30_days
stage: production
widgets:
  - type: kpi
    metric: compliance_coverage
    title: Connected coverage of registered agents
  - type: kpi
    metric: agents_missing_owners
    title: Agents missing owners
  - type: kpi
    metric: suspended_agents
    title: Suspended agents
  - type: kpi
    metric: human_intervention_rate
    title: Human intervention rate
  - type: table
    metrics: [run_count, human_intervention_rate]
    groupBy: agent
    title: Human review by agent
---
# Compliance dashboard

Which AI is in use, who owns it and how much of it is connected? Coverage is measured against the **registered**
entries only; Agent Control Plane does not discover unregistered tools. Every entry is currently **declared**: its
details are as entered by its owner.
