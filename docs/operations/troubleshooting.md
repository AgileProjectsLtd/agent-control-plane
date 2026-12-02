# Troubleshooting

| Symptom | Likely cause | What to do |
|---|---|---|
| Agent call returns 403 `unregistered_principal` | The calling role is not bound, or the call is not from an assumed role | Check the function's execution role matches the binding (`GET /api/v1/agents/{id}`) |
| 403 `binding_unverified` | Role applied or adopted but not yet verified | Reconcile permissions; IAM changes propagate eventually |
| 403 `principal_id_mismatch` | Role was deleted and recreated | Re-apply or re-adopt the role so ACP records the new unique ID |
| 403 `critical_iam_drift` | Boundary removed, policy changed or extra policy attached | Inspect drift findings, fix the role or re-apply, then reconcile |
| 403 `no_eligible_release` | No active production release, or no sandbox version under test | Activate a release or request a sandbox test |
| 403 `model_not_approved` / `model_preflight_missing` / `price_unknown` | Model not usable yet | See [regions and models](../deployment/regions-and-models.md) |
| 403 `tool_not_granted` | Tool not in the release's pinned Agent Card | Update the card and create a new version |
| 429 `budget_exceeded` | Organisation or agent-stage monthly limit reached | Review `budgets.md`; reservations include in-flight calls |
| 409 `idempotency_conflict` | Same idempotency key reused with a different payload | Use a new key per distinct request |
| 502 `outcome_unknown` | Provider or external action result ambiguous | Reconcile with the provider; ACP will not retry |
| 503 `config_unavailable` | Active configuration missing or failed verification | Run doctor; controlled actions fail closed until fixed |
| Dashboard shows "stale" | Aggregation has not run in 15 minutes | Check the aggregates schedule and its logs |
