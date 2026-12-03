# Getting started

ACP installs from source into your own AWS account. It never runs agents: they stay on your own compute (see
[integrating agents](agents.md)).

> **Status:** the installer and CDK stacks have **not yet been verified on AWS**. Treat the AWS steps below as the
> intended procedure.

## Try it locally

No AWS account needed. Local mode uses **simulated** AWS adapters (IAM, Lambda verification, identity) and the
synthetic demo model, so nothing it shows is evidence of AWS enforcement; the console labels it local/demo. See also
the [demo](demo.md).

```bash
corepack enable
pnpm install --frozen-lockfile
pnpm test            # unit and integration tests
pnpm dev             # local demo server (simulated identities)
```

## Prerequisites

- Node.js 22.13 or later (`.nvmrc`) with Corepack enabled, which provides pnpm 10 from `packageManager`; Git.
- AWS CLI v2 to sign in (`aws sso login` or another credential source); no long-lived keys needed.
- An identity, never root, that can create CloudFormation stacks and named IAM roles and policies.
- CDK bootstrap in the target account and region. If it is missing the installer stops; re-run with `--bootstrap`
  to allow it. Existing bootstrap resources are never replaced or deleted.
- Amazon Bedrock model access for the models your agents will use. Your agents call Bedrock with their own roles, so
  the access (including any end-user licence agreement or AWS Marketplace step) is needed for those roles, not for
  ACP. Complete these steps yourself. ACP installs and runs without it.
- Optional: a verified Amazon SES identity if you later enable real outbound email.

**Region.** Your choice, passed explicitly (`--region` has no default). It must have the models your agents plan to
use available for your account. ACP is single-region with no automatic failover.

## Install

```bash
git clone https://github.com/OWNER/agent-control-plane.git   # replace OWNER once the repository is published
cd agent-control-plane
corepack enable
pnpm install --frozen-lockfile
aws sso login --profile my-aws-profile
pnpm ac install --profile my-aws-profile --region <region> --name agent-control-plane --admin-email admin@example.org
```

The installer runs preflight and shows the account, region, resources, cost categories, model prerequisites and IAM
changes, and asks for confirmation (`--yes` skips it, `--dry-run` stops there). It then builds the Lambda and console
bundles (`--skip-build` skips this), bootstraps CDK only with `--bootstrap`, deploys `<name>-foundation`,
`<name>-application` and `<name>-console`, seeds any default Markdown documents missing from the active manifest
(your edits are never overwritten), invites the administrator (reusing an existing invitation), prints the console
URL and runs smoke tests. No provisioning time is promised. Settings are stored in `deployment.md`, without
credentials. Run `pnpm ac help` for every option.

| Flag | Notes |
|---|---|
| `--region`, `--admin-email` | Required; the email receives the Cognito invitation |
| `--name` | Default `agent-control-plane`; `[a-z][a-z0-9-]{1,20}`; used in stack, table and role names |
| `--domain`, `--certificate-arn` | Optional console hostname, supplied together; the certificate must be in ACM `us-east-1` (CloudFront). DNS stays yours |
| `--log-retention-days` | 7, 14, 30, 60, 90, 180 or 365; see [security](security.md) |
| `--stage-label`, `--kms-key-arn`, `--user-pool-id` | Optional: `dev`/`uat`/`prod` label, customer-managed key, existing user pool |
| `--tag key=value` | Repeatable; applied to all stacks |

**What gets created** (all serverless and pay-per-use; see [architecture](overview.md#architecture)): three
CloudFormation stacks, eight on-demand DynamoDB tables with point-in-time recovery, private S3 buckets, a CloudFront
console, a Cognito user pool with MFA, an HTTP API, scoped Lambda functions, SQS queues with dead-letter queues,
EventBridge Scheduler jobs, IAM roles with a workload permissions boundary, and CloudWatch logs and alarms. No NAT
gateway, database server or always-on compute. Everything is tagged `Project=AgentControlPlane`, `Installation`,
`Environment` and `ManagedBy`; activating cost allocation tags is up to you.

### Turn on Bedrock invocation logging

ACP checks your agents' model calls against Amazon Bedrock's model invocation logs. After installing, point the
region's logging at the installation:

```bash
pnpm ac bedrock-logging --profile my-aws-profile --region <region> --name agent-control-plane --enable
```

Without `--enable` the command only shows the current setting. With it, the command explains the change and asks for
confirmation, then sets logging to deliver **metadata only** (caller role, model, token counts and request metadata;
text, image, embedding and video delivery off) to the installation's bucket `acp-<name>-mlogs-<account>-<region>`, where
objects expire after 90 days. Bedrock's logging setting is **account-wide per region**: it covers every caller in the
account, not just your agents, and it **replaces** any existing configuration, so another team relying on it would lose
its destination. Check with them first. Until logging is verified, model coverage stays `integrated`: ACP cannot detect
model calls made without a permit. `pnpm ac doctor` checks the setting, and a scheduled job records it.

## First steps in the console

Until each step is done the console shows the degraded feature (for example "live inference: no Bedrock model
enabled").

1. Sign in and **confirm the organisation** (`organisation.md`): name, timezone, business units.
2. **Review the baseline policy** (`policy.enterprise-baseline`).
3. Optionally **configure a model**: verified model ID and pricing in `models.md`, activate, run preflight.
4. **Choose inference mode** in `deployment.md`: `demo` (synthetic model only) or `live` after confirming budgets.
5. **Run the sandbox example**: deploy [`examples/standalone-lambda-agent`](../examples/standalone-lambda-agent) as
   its own stack.
6. **Invite users** and assign groups.
7. **Register your first agent** from an Agent Card and take it through a [release](operations.md#releases).

To see the whole flow with real model calls before onboarding your own agents, run the [fleet test](fleet-test.md)
in a separate account: it installs a disposable ACP, releases 20 test agents, runs them for ten minutes and reports.

## When a model can be used

ACP issues permits for a model, and grants agents' roles IAM permission to invoke it, only when all of these hold (see
[models](configuration.md#models)):

- the model is `enabled` in the active catalogue and granted in the agent's Agent Card;
- `deployment.md` has `inferenceMode: live` (the synthetic `demo-model` works only in `demo`);
- an administrator has confirmed budget amounts (`confirmedByAdministrator: true` in `budgets.md`);
- input and output prices are set (an unknown price blocks the model);
- preflight has passed for exactly the configured model ID and inference profile;
- current policy allows the model for that agent and stage.

After changing any of these, apply each affected agent's permissions again so its role matches. Preflight runs from
the console (Models & Tools) using Bedrock metadata APIs only; the control plane never holds model invocation
permissions and never calls a model. There is no automatic fallback model, and the baseline policy denies
cross-region inference. ACP never subscribes to paid models or accepts licence terms for you, and workload roles never
get Marketplace permissions.

## Costs

You pay AWS directly. There is no ACP subscription, licence server, licence check, telemetry or project-operated
service. No fixed monthly cost is promised. Your agents' own compute is part of your workloads, not ACP.

- **Model inference (Amazon Bedrock):** paid by your agents' own calls, not by ACP, which makes none. Usually the
  largest cost at meaningful usage; ACP attributes its estimate per agent.
- **Bedrock invocation logs:** small S3 storage for metadata-only records, kept 90 days, plus the Lambda that reads
  them.
- **Usage-driven:** Lambda (per controlled request, API call and scheduled job), API Gateway requests, DynamoDB
  on-demand reads/writes, storage, PITR and backups, S3 and CloudFront, Cognito monthly active users and MFA,
  CloudWatch, SQS and EventBridge Scheduler.
- **Optional extras** (SES, Secrets Manager, customer-managed KMS keys, private networking) can materially raise idle
  cost. Otherwise idle cost comes mainly from scheduled jobs, logs and storage.

Estimate with the [AWS Pricing Calculator](https://calculator.aws/); measured examples (idle, 10 and 100 agents) are
not yet published. Dashboards separate model cost from infrastructure cost and label figures as estimates unless
reconciled with your bill. AWS Budgets alerts but does not enforce; ACP budgets are admission limits for model permits.

## Other installation options

- **Separate installations.** The default is one installation per organisation, with sandbox and production agent
  stages inside it. Separate instances (for example `dev`, `uat`, `prod`), ideally in separate AWS accounts, suit
  platform upgrade testing or regulatory isolation. They share no data, credentials or keys; promote configuration
  by exporting and importing reviewed Markdown.
- **Prebuilt release.** Not available until a release is published; see
  [verifying a release](operations.md#verifying-a-release).
- **One-click "Launch in AWS".** Not available. A CDK synthesis references your own account's bootstrap bucket, so
  it is not a portable template; a quick-create path needs versioned, region-specific release assets without CDK
  bootstrap dependencies and testing in a fresh account. Released assets will never use a mutable `latest` URL.
