---
kind: DeploymentSettings
schemaVersion: 1
installationName: acp
region: us-east-1
stageLabel: prod
demoMode: false
logRetentionDays: 30
retention:
  runSummaryDays: 90
  auditDays: 365
aggregationIntervalMinutes: 5
---
# Deployment settings

No credentials belong in this file. `demoMode: true` marks an installation that holds fictional data and shows a
persistent banner; it is off by default.
