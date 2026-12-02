# Prerequisites

> Status: the source installer and CDK stacks are part of this repository but have **not yet been verified on AWS**.
> Treat the AWS steps below as the intended procedure until the implementation status records a successful
> live installation.

## Tools

- Node.js 22 LTS or later (the repository pins `.nvmrc`), with Corepack enabled.
- pnpm 10 (installed through Corepack from the `packageManager` field).
- AWS CLI v2 for signing in (`aws sso login` or another credential source). Static long-lived keys are not required.
- Git.

## AWS account

- An AWS account and a region you choose deliberately. Region is an explicit installation input, not a residency
  recommendation. `us-east-1` is the suggested first region because it is the first planned tested region.
- An identity that can create CloudFormation stacks and the resources listed below, including named IAM roles and
  policies. Never use root account credentials.
- AWS CDK bootstrap in the target account and region. The installer asks before bootstrapping and never replaces or
  deletes existing bootstrap resources.
- Optional: Amazon Bedrock model access for any model you intend to enable. Some models require provider-specific
  steps or AWS Marketplace permissions. ACP never accepts model terms on your behalf. Installation succeeds without
  model access; live inference stays disabled until a model passes preflight.
- Optional: a verified Amazon SES identity if you later enable real outbound email.

## Resources created

| Service | Use |
|---|---|
| CloudFormation | `foundation`, `application` and `console` stacks |
| DynamoDB | Eight on-demand tables with point-in-time recovery for state |
| S3 | Private configuration bucket (versioned) and private console bucket |
| CloudFront | HTTPS console using the generated distribution hostname |
| Cognito | User pool with administrator invitation, MFA and hosted sign-in (PKCE) |
| API Gateway (HTTP API) | Human routes (JWT authorizer) and machine routes (AWS_IAM) |
| Lambda | Separate functions per responsibility, each with a scoped role |
| SQS | Approval dispatch and telemetry queues with dead-letter queues |
| EventBridge Scheduler | Approval expiry, aggregation, IAM reconciliation and stale-run detection |
| IAM | Function roles, workload permissions boundary, ACP-owned workload roles created on request |
| CloudWatch | Logs with bounded retention and alarms |

No NAT gateway, database server or always-on compute is created by default.
