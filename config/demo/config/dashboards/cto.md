---
kind: Dashboard
schemaVersion: 1
id: cto
requiredRole: cto
title: Register health and activity
period: last_7_days
stage: production
widgets:
  - type: kpi
    metric: active_production_agents
    title: Active agents
  - type: kpi
    metric: suspended_agents
    title: Suspended agents
  - type: kpi
    metric: technical_success_rate
    title: Technical success rate
  - type: kpi
    metric: draft_agents
    title: Drafts not yet in use
  - type: line
    metrics: [run_count, runs_failed]
    groupBy: day
    title: Run volume and failures
  - type: table
    metrics: [run_count, technical_success_rate, total_tokens]
    groupBy: agent
    title: Agent health
  - type: bar
    metrics: [model_calls]
    groupBy: model
    title: Model dependencies
---
# CTO dashboard

Who owns each entry, is it healthy and can we switch it off? Activity figures come from recorded daily summaries.
