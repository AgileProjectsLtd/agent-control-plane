# Install from source

This is the canonical V1 installation path. Command names are implementation contracts of the `ac` CLI in this
repository.

> Status: **not yet verified on AWS.** The commands below have not been exercised against a live account as part
> of this repository's recorded evidence. Check `IMPLEMENTATION_STATUS.md` before relying on them.

```bash
git clone https://github.com/OWNER/agent-control-plane.git   # replace OWNER once the repository is published
cd agent-control-plane
corepack enable
pnpm install --frozen-lockfile
aws sso login --profile my-aws-profile
pnpm ac install --profile my-aws-profile --region us-east-1 --name agent-control-plane --admin-email admin@example.org
```

## What the installer does

1. Runs preflight checks and shows the AWS account, region, resources to be created, cost categories, model
   prerequisites and IAM changes, then asks for confirmation (unless an explicit non-interactive flag is passed).
2. Builds the Lambda bundles and console assets.
3. Bootstraps CDK only with your explicit permission, and never replaces existing bootstrap resources.
4. Deploys the stacks `<name>-foundation`, `<name>-application` and `<name>-console`.
5. Seeds the default Markdown configuration **idempotently**: only documents missing from the active manifest are
   added. Your edits are never overwritten.
6. Invites the administrator email (an existing invitation is reused, not reset).
7. Prints the console URL and runs smoke tests.

Installation does not promise an exact provisioning time.

## Installation inputs

| Input | Notes |
|---|---|
| Name | `[a-z][a-z0-9-]{1,20}`; used in stack, table and role names |
| Region | Explicit choice; verify model availability |
| Administrator email | Receives the Cognito invitation |
| Console hostname and certificate | Optional; a CloudFront certificate must be in `us-east-1`. DNS stays customer-managed |
| Log retention, data retention | See [data handling](../security/data-handling.md) |
| Model and monthly budget | Optional at install; confirmed later in the setup wizard |

Deployment settings are stored in `deployment.md` (no credentials).

## After installation: setup wizard

First sign-in → confirm organisation → review baseline policy → configure and preflight a model → choose demo or live
inference → run the sandbox example → invite users → register your first agent. The console shows degraded features
explicitly (for example "live inference: no Bedrock model enabled") until each step is done.

## Optional separate installations

The default is one installation per organisation with sandbox and production **agent stages** inside it. You can
install separate ACP instances (for example `dev`, `uat`, `prod`) for platform upgrade testing or regulatory
isolation, ideally in separate AWS accounts. They do not share data, credentials or keys. Promote configuration
between them by exporting and importing reviewed Markdown.
