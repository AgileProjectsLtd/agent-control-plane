# Agent Control Plane CDK app

Three named stacks, deployed in order: `<name>-foundation` → `<name>-console` → `<name>-application`.

| Stack | Contents |
|---|---|
| foundation | 8 DynamoDB tables (on-demand, PITR except derived `aggregates`, TTL `ttl` on runs/approvals/outbox, RETAIN), versioned private config bucket (RETAIN, create-only writes enforced by bucket policy on `s3:if-none-match`), Cognito user pool (admin invitation only, MFA required, RETAIN + deletion protection), role groups, hosted UI domain |
| console | Private S3 bucket + CloudFront (origin access control, security headers/CSP, SPA routing), Cognito app client (authorization code + PKCE, no secret) |
| application | HTTP API (JWT for `/api/v1`, AWS_IAM for `/agent/v1` and `/deploy/v1`, routes generated from `@acp/contracts` ROUTES), one Lambda per service with least-privilege grants, IAM controller, workload permissions boundary, SQS queues + DLQs + alarms, EventBridge schedules, ops function, seed custom resource, `/config.json` for the console |

```bash
pnpm build:lambdas                     # bundles dist/lambdas/*
pnpm --filter @acp/console build       # optional; a placeholder page is deployed otherwise
pnpm synth                             # offline synthesis (no AWS calls)
```

Context: `installationName` (default `acp`), `adminEmail`, `stageLabel` (`dev|uat|prod`), `logRetentionDays`,
optional `domainName` + `certificateArn` (us-east-1). `existingUserPoolId` is **not supported** in V1 (rejected).

## Design notes

- **Boundary placement:** the workload permissions boundary lives in the application stack because it scopes
  `execute-api:Invoke` to the exact agent API id. Its content comes from `config/defaults/permissions-boundary.md`
  at synth time; changing that document requires `pnpm ac upgrade` (redeploy).
- **Least privilege:** only `model-gateway` has `bedrock:InvokeModel`; only `tool-gateway`/`tool-dispatch` have
  `ses:SendEmail` and connector secrets; only `iam-controller` can write IAM, restricted to
  `role/acp/<name>/workloads/*`, requiring the boundary on create, and explicitly denied PassRole, boundary removal
  and writes outside that path. Audit table writers get `PutItem` only. Nobody gets `Scan`.
- **Model timeout:** HTTP API integrations time out at 30 s; the Bedrock adapter caps inference at 25 s and treats
  a timeout as an ambiguous outcome (reservation retained, no automatic retry).
- **Cross-account workloads:** HTTP APIs have no resource policies, so V1 supports agent workloads in the same
  account as the installation only.
- **Seeding:** the custom resource inserts only missing default documents and invites the first administrator
  if no user with that email exists; it never overwrites customer edits. Stack deletion retains all data.
- Untested against a live AWS account from this repository (see `IMPLEMENTATION_STATUS.md`).
