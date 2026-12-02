# Budgets

Budgets are **application-level admission limits** for controlled model requests. They are not an AWS account
spending cap.

```yaml
kind: Budgets
schemaVersion: 1
confirmedByAdministrator: false
organisationMonthlyLimitMicroUsd: 100000000   # 100 USD
defaults:
  production: {monthlyLimitMicroUsd: 10000000} # 10 USD per agent
  sandbox: {monthlyLimitMicroUsd: 2000000}     # 2 USD per agent
perRun: {maxModelCalls: 20, maxToolCalls: 20, maxTotalTokens: 200000, timeoutSeconds: 900}
maxConcurrentRunsPerAgentStage: 5
dailyAlertThresholdPercent: 80
budgets:
  - id: standard-agent
    production: {monthlyLimitMicroUsd: 10000000}
    sandbox: {monthlyLimitMicroUsd: 2000000}
```

- Amounts are integer micro-USD. Live inference stays blocked until `confirmedByAdministrator: true`.
- Periods are **UTC calendar months**. Reporting uses the organisation's timezone.
- Before every model call ACP reserves the **worst-case** cost against both the organisation counter and the
  agent-stage counter in one DynamoDB transaction, including all outstanding reservations. The input bound is
  conservative (UTF-8 bytes of the request plus overhead); the output bound is `maxOutputTokens`.
- After the call the reservation is settled with the provider-reported usage in one idempotent transaction (the
  original period is carried through month boundaries) and any unused amount is released.
- If the provider outcome is ambiguous, the reservation is **retained** and flagged for operator reconciliation.
- Per-run limits (calls, tokens) and concurrent run limits are enforced as counters.

What is guaranteed: known controlled requests are admitted within configured reservation limits. Provider billing,
infrastructure, taxes, bypassed usage and other external costs can differ.
