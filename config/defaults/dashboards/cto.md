---
kind: Dashboard
schemaVersion: 1
id: cto
requiredRole: cto
title: Estate health, runs and releases
period: last_7_days
stage: production
widgets:
  - type: kpi
    metric: active_production_agents
    title: Active production agents
  - type: kpi
    metric: suspended_agents
    title: Suspended agents
  - type: kpi
    metric: technical_success_rate
    title: Technical success rate
  - type: kpi
    metric: latency_p95_ms
    title: Model latency p95
  - type: line
    metrics: [run_count, runs_failed]
    groupBy: day
    title: Run volume and failures
  - type: table
    metrics: [run_count, technical_success_rate, total_tokens, gateway_failures]
    groupBy: agent
    title: Agent health
  - type: bar
    metrics: [model_calls]
    groupBy: model
    title: Model dependencies
---
# CTO dashboard

Who owns each agent, is it healthy and can we stop or upgrade it? Release queue, versions and incidents are shown
alongside these metrics from the registry.
