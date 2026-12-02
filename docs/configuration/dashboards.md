# Dashboards

Four standard dashboards ship as Markdown: `dashboard.ceo`, `dashboard.cfo`, `dashboard.cto`,
`dashboard.compliance`. Each requires the matching `dashboards.<role>` permission.

```yaml
kind: Dashboard
schemaVersion: 1
id: cfo
requiredRole: cfo
period: last_30_days
stage: production
widgets:
  - type: kpi
    metric: model_cost_usd
    title: Model inference spend (estimate)
  - type: table
    metrics: [model_cost_usd, budget_utilisation, budget_reserved_usd]
    groupBy: agent
```

- Widget types: `kpi`, `line`, `bar`, `table`. Non-KPI widgets need `groupBy`: `day`, `month`, `agent`,
  `business_unit`, `model`, `stage`, `reason` (only where the metric supports it).
- Date presets: `last_7_days`, `last_30_days`, `last_90_days`, `month_to_date`, `previous_month`.
- Stage: `production` (default), `sandbox` or `combined`.
- Only metric IDs from the central dictionary (`packages/contracts/src/metric-definitions.ts`) are allowed. No SQL,
  scripts, URLs or arbitrary queries.

## Metric rules

- Ratios are recomputed from summed numerators and denominators, never averaged across agents.
- Unknown values display as **N/A**, never zero. ROI is N/A without validated benefit and complete cost data.
- Model cost is an estimate (usage × configured price) and is marked incomplete if any usage had unknown pricing.
- Capacity released is reported in hours and is not counted as cash unless Finance converts it.
- Agent-reported business outcomes are labelled self-reported.
- Rollups are recomputed idempotently from immutable events about every five minutes; the dashboard shows a stale
  data warning when the last computation is older than 15 minutes.

CSV export (`/api/v1/metrics-export?dashboard=cfo`) neutralises spreadsheet formula injection.
