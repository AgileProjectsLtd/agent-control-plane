# Agent Control Plane CDK app

Three named stacks, deployed in order: `<name>-foundation` → `<name>-console` → `<name>-application`.

| Stack | Contents |
|---|---|
| foundation | 4 DynamoDB tables (`registry`, `config`, `ledger`, `audit`; on-demand, PITR, RETAIN), versioned private documents bucket (RETAIN, create-only writes enforced by bucket policy on `s3:if-none-match`), Cognito user pool (self sign-up with a verified email address, no groups, RETAIN + deletion protection), hosted sign-in domain |
| console | Private S3 bucket + CloudFront (origin access control, security headers/CSP, SPA routing), Cognito app client (authorization code + PKCE, no secret) |
| application | HTTP API (every route under `/api/v1`, JWT authorizer, routes generated from `@acp/contracts` ROUTES) served by one function, the operator function, daily housekeeping (one EventBridge schedule), error alarms, `/config.json` for the console |

```bash
pnpm build:lambdas                     # bundles dist/lambdas/*
pnpm --filter @acp/console build       # optional; a placeholder page is deployed otherwise
pnpm synth                             # offline synthesis (no AWS calls)
```

## Context

| Key | Default | Meaning |
|---|---|---|
| `installationName` | `acp` | Prefix of every physical name |
| `stageLabel` | `prod` | `dev`, `uat` or `prod`; the `Environment` tag |
| `logRetentionDays` | `30` | Log retention |
| `mfa` | `optional` | Second factor (authenticator app): `optional` lets each person turn it on, `required` demands it from everyone |
| `sesFromEmail`, `sesRegion` | unset | Send sign-up and recovery emails through Amazon SES from this verified address. Unset: the Cognito built-in sender, which is free but limited to a small number of emails a day (about 50) for the whole pool |
| `automationClient` | `false` | Adds an app client for scripted test users |
| `domainName`, `certificateArn` | unset | Console domain and its ACM certificate (us-east-1) |

`adminEmail` and `existingUserPoolId` are rejected: nobody is invited at deployment (people sign up, and whoever
creates a workspace owns it), and a new user pool is always created.

## Design notes

- **Tables and indexes:** `gsi1` (`gsi1pk`/`gsi1sk`) on `registry`, `ledger` and `audit`, where the core queries it.
  Every table also has the workspace index (`wspk`/`wssk`, keys only), which lists what one workspace holds so that a
  deleted workspace can be erased. The core calls it `ws`; it is deployed as `workspace`, because DynamoDB index names
  need three characters (`INDEX_NAMES` in `@acp/contracts`).
- **Functions:** `acp-<name>-api` (the API), `acp-<name>-ops` (operator actions on workspaces; no trigger, invoked
  with AWS credentials) and `acp-<name>-housekeeping` (once a day, erases the contents of deleted workspaces).
- **Least privilege:** functions may use DynamoDB and S3, the API function may also look a person up
  (`cognito-idp:AdminGetUser`), and nothing else: no Bedrock, IAM writes, SES, SQS, secrets or invoking other
  functions. The API function can delete items only in `registry`; the audit table is append-only for it. Only the
  operator and housekeeping functions can delete from the other tables or delete objects, and they cannot read or
  write objects. Nobody gets `UpdateItem` or `Scan`.
- **Nothing is seeded at deployment.** A workspace gets its starting documents when it is created.
- **Sign-up is open** and nothing that costs money (such as a web application firewall) stands in front of it.
- A separate app, `bin/demo.ts`, defines the opt-in interactive demo stack (`pnpm synth:demo`); see `docs/demo.md`.
- Not verified against a live AWS account in this version (synthesis and template assertions only).
