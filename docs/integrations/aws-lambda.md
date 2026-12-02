# AWS Lambda integration (reference runtime)

Lambda is the V1 fully verified **reference** runtime design. The reference agent lives in
`examples/standalone-lambda-agent` with its **own** CDK stack; it is never installed with ACP.

> Status: not yet verified on AWS.

## Steps

1. Register the agent (Agent Card) in ACP.
2. Provision stage roles: `POST /api/v1/agents/{id}/permissions/apply` with `{stage: sandbox, mode: create}` and
   then `production`. ACP's IAM controller creates `acp-<installation>-<agent>-sbx|prod` with the workload
   boundary and Lambda-only trust. Alternatively adopt an existing role with `mode: adopt`.
3. Deploy your Lambda functions **yourself**, one per stage, using those exact roles as execution roles. Your
   deployment identity needs `iam:PassRole` only for that role.
4. Configure `AGENT_CONTROL_ENDPOINT` (the agent API URL) and use the SDK with the default credential chain.
5. Publish immutable Lambda versions for production and route traffic through a controlled alias.
6. Submit deployment evidence (function ARN, version, code SHA-256) from the production deployment identity; ACP
   independently calls `GetFunction` for that version and checks code hash and execution role before activation.

The workload role cannot call Bedrock directly, send SES email, read ACP tables or change its own function. Removing
the SDK does not restore any of that access.
