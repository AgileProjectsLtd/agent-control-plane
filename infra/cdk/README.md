# Agent Control Plane CDK app

Three named stacks, deployed in order: `<name>-foundation` → `<name>-console` → `<name>-application`.

| Stack | Contents |
|---|---|
| foundation | 6 DynamoDB tables (on-demand, PITR except derived `aggregates`, RETAIN), versioned private config bucket (RETAIN, create-only writes enforced by bucket policy on `s3:if-none-match`), Cognito user pool (admin invitation only, MFA required, RETAIN + deletion protection), role groups, hosted UI domain |
| console | Private S3 bucket + CloudFront (origin access control, security headers/CSP, SPA routing), Cognito app client (authorization code + PKCE, no secret) |
| application | HTTP API (every route under `/api/v1`, JWT authorizer, routes generated from `@acp/contracts` ROUTES), one Lambda per service with least-privilege grants, one EventBridge schedule (aggregation), error alarms, ops function, seed custom resource, `/config.json` for the console |

```bash
pnpm build:lambdas                     # bundles dist/lambdas/*
pnpm --filter @acp/console build       # optional; a placeholder page is deployed otherwise
pnpm synth                             # offline synthesis (no AWS calls)
```

Context: `installationName` (default `acp`), `adminEmail`, `stageLabel` (`dev|uat|prod`), `logRetentionDays`,
optional `domainName` + `certificateArn` (us-east-1). `existingUserPoolId` is **not supported** (rejected).

## Design notes

- **Least privilege:** functions may use DynamoDB, S3 and (control-api, ops and seed only) Cognito user
  administration, and nothing else: no Bedrock, IAM writes, SES, SQS, secrets or invoking other functions. Audit table
  writers get `PutItem` only. Nobody gets `Scan`.
- **Seeding:** the custom resource inserts only missing default documents and invites the first administrator
  if no user with that email exists; it never overwrites existing documents. Stack deletion retains all data.
- A separate app, `bin/demo.ts`, defines the opt-in interactive demo stack (`pnpm synth:demo`); see `docs/demo.md`.
- Not verified against a live AWS account in this version (synthesis and template assertions only).
