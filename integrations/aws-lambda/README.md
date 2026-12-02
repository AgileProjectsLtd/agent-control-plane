# AWS Lambda integration (V1 fully verified reference runtime — pending live AWS acceptance)

Lambda is the reference runtime for IAM-managed agents in V1.

1. Register the Agent Card with `runtime.service: lambda` and `accessProfile: iam-managed`.
2. Let ACP create one workload role per stage (`permissions/apply`, `mode: create`). Roles are named
   `acp-<installation>-<agentId>-sbx|prod` under `/acp/<installation>/workloads/`, trust only
   `lambda.amazonaws.com` (with `aws:SourceAccount`), carry the workload permissions boundary, and have an inline
   policy that allows only the ACP agent API, the function's own log groups (`/aws/lambda/<agentId>-<stage>*`) and any
   read-only grants from the agent's `permissions.md`. Direct Bedrock inference (including streaming, async and
   batch), SES, IAM, role assumption and ACP's own tables are explicitly denied.
3. Name functions `<agentId>-sbx…` / `<agentId>-prod…` so log permissions match, and use the role ARN as an
   **imported, immutable** role in your CDK (see `examples/standalone-lambda-agent/infra/stack.ts`).
4. Publish immutable versions and a controlled alias. Submit the published version (never `$LATEST`) as deployment
   evidence; ACP compares `CodeSha256` with the approved digest and the execution role with the bound role.
5. Protect `lambda:UpdateFunctionCode`, `UpdateAlias` and `iam:PassRole` so only the production deployer identity can
   change the production function (see `../github-actions`).

Removing the SDK does not restore prohibited access: the deny statements are in IAM, not in the client.
Network egress to non-AWS endpoints is **not** prevented by the IAM-managed profile.
