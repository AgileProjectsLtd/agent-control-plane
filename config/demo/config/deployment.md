---
kind: DeploymentSettings
schemaVersion: 1
installationName: demo
region: us-east-1
stageLabel: prod
demoMode: true
logRetentionDays: 7
retention:
  runSummaryDays: 90
  auditDays: 365
aggregationIntervalMinutes: 1
---
# Deployment settings (interactive demo)

`demoMode: true` marks this as a demo installation holding fictional data: a persistent banner is shown and scenario
profiles are accepted. Demo workspaces expire after inactivity regardless of these retention settings.
