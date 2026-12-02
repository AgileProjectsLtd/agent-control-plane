---
kind: Dashboard
schemaVersion: 1
id: compliance
requiredRole: compliance
title: Policy, coverage and audit
period: last_30_days
stage: production
widgets:
  - type: kpi
    metric: compliance_coverage
    title: Managed coverage of registered agents
  - type: kpi
    metric: agents_missing_owners
    title: Agents missing owners
  - type: kpi
    metric: approvals_pending
    title: Pending approvals
  - type: kpi
    metric: approvals_expired
    title: Expired approvals
  - type: bar
    metrics: [policy_blocks]
    groupBy: reason
    title: Policy blocks by reason
  - type: line
    metrics: [policy_blocks, approvals_requested]
    groupBy: day
    title: Policy decisions over time
  - type: table
    metrics: [policy_blocks, approvals_requested, human_intervention_rate]
    groupBy: agent
    title: Controls by agent
---
# Compliance dashboard

What is each agent allowed to do, and which actions were blocked or approved? Coverage is measured against the
**registered** estate only; Agent Control Plane does not discover unregistered workloads.
