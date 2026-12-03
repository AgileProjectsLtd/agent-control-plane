# External SDK agent (minimal)

A few-line agent that runs anywhere with AWS credentials for a **bound workload role** and calls ACP through the
SDK: `getConfig` → `startRun` → fixture tool → model permit → Bedrock call → usage report → `completeRun`.
ACP never calls the model: the agent calls Amazon Bedrock itself with the bound role, which may invoke only the
models approved for the agent, passing the permit's `invokeModelId`, `requestMetadata` and `maxOutputTokens`. Use it to verify a binding after
`permissions/apply` or `bindings` (adopt). It is not installed with ACP.

```bash
AGENT_CONTROL_ENDPOINT=<ApiUrl> AWS_REGION=<region> AWS_PROFILE=<profile-assuming-the-workload-role> \
  npx tsx examples/external-sdk-agent/src/main.ts inv-1001
```

Coverage: an agent that only reports telemetry is shown as **observed**; one whose tool calls flow through the
gateway and whose model calls are permitted and reported is **integrated**; **managed** additionally requires
verified IAM (boundary, model invocation limited to the approved model ARNs) with no critical drift. Calls from roles that are not bound are rejected with `unregistered_principal`.
Not run against AWS in this repository's CI.
