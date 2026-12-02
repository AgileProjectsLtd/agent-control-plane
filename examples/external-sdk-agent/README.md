# External SDK agent (minimal)

A few-line agent that runs anywhere with AWS credentials for a **bound workload role** and calls ACP through the
SDK: `getConfig` → `startRun` → fixture tool → model → `completeRun`. Use it to verify a binding after
`permissions/apply` or `bindings` (adopt). It is not installed with ACP.

```bash
AGENT_CONTROL_ENDPOINT=<ApiUrl> AWS_REGION=<region> AWS_PROFILE=<profile-assuming-the-workload-role> \
  npx tsx examples/external-sdk-agent/src/main.ts inv-1001
```

Coverage: an agent that only reports telemetry is shown as **observed**; one whose calls flow through the gateway
is **integrated**; **managed** additionally requires verified IAM (boundary, denied direct inference) with no
critical drift. Calls from roles that are not bound are rejected with `unregistered_principal`.
Not run against AWS in this repository's CI.
