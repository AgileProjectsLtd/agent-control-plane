---
kind: DeploymentSettings
schemaVersion: 1
installationName: acp
region: us-east-1
stageLabel: prod
inferenceMode: demo
demoMode: false
sesEnabled: false
logRetentionDays: 30
retention:
  runSummaryDays: 90
  temporaryPayloadDays: 7
  approvalPayloadDaysAfterClosure: 30
  auditDays: 365
aggregationIntervalMinutes: 5
staleRunMinutes: 30
---
# Deployment settings

No credentials belong in this file. `inferenceMode: demo` permits only the synthetic demo model; switch to `live`
after a Bedrock model passes preflight and budgets are confirmed. `demoMode: true` seeds clearly labelled demo
records and shows a persistent banner; it is off by default.
