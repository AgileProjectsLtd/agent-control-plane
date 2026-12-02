---
kind: DeploymentSettings
schemaVersion: 1
installationName: demo
region: us-east-1
stageLabel: prod
inferenceMode: demo
demoMode: true
sesEnabled: false
logRetentionDays: 7
retention:
  runSummaryDays: 90
  temporaryPayloadDays: 1
  approvalPayloadDaysAfterClosure: 1
  auditDays: 365
aggregationIntervalMinutes: 1
staleRunMinutes: 30
---
# Deployment settings (interactive demo)

`demoMode: true` marks this as a synthetic demo installation: a persistent banner is shown, synthetic adapters and
scenario profiles are accepted, and only the synthetic model provider is available (`inferenceMode: demo`). Real email is
disabled. Demo workspaces expire after inactivity regardless of these retention settings.
