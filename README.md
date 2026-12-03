<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="brand/logo-horizontal-dark.svg">
    <img alt="Agent Control Plane" src="brand/logo-horizontal.svg" width="440">
  </picture>
</p>

[![CI](https://github.com/AgileProjectsLtd/agent-control-plane/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/AgileProjectsLtd/agent-control-plane/actions/workflows/ci.yml)
[![Security scan](https://github.com/AgileProjectsLtd/agent-control-plane/actions/workflows/security-scan.yml/badge.svg?branch=main)](https://github.com/AgileProjectsLtd/agent-control-plane/actions/workflows/security-scan.yml)
[![Coverage](https://agileprojectsltd.github.io/agent-control-plane/coverage.svg)](https://github.com/AgileProjectsLtd/agent-control-plane/actions/workflows/badges.yml)
[![OpenSSF Scorecard](https://api.scorecard.dev/projects/github.com/AgileProjectsLtd/agent-control-plane/badge)](https://scorecard.dev/viewer/?uri=github.com/AgileProjectsLtd/agent-control-plane)
[![Licence: Apache-2.0](https://img.shields.io/badge/licence-Apache--2.0-blue.svg)](LICENSE)

**The open-source control plane for AI agents.** Know every agent you run, control what it can do, and measure what it
costs and delivers, from your own AWS account.

ACP sits **above** your agents. Your agents keep running on your own compute, built and deployed your way; before a
controlled action they ask ACP, which answers allow, deny or needs approval, and records the result. **ACP controls
agents; it never runs them.**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/how-acp-fits-dark.svg">
  <img alt="Agent Control Plane sits on top of your agents, providing registry, identity, policies, budgets, approvals and dashboards, all in your own AWS account. It controls your agents and never runs them." src="docs/images/how-acp-fits.svg" width="100%">
</picture>

## What you get

- **Registry and Agent Cards:** every agent with named owners, purpose, risk, permitted models and tools, versions and
  evidence-based coverage.
- **Policy:** deterministic rules (deny, needs approval, allow) layered from enterprise down to agent and stage.
- **Model permits:** before each model call the agent asks ACP, which checks the model allowlist, policy and budget
  and issues a permit for that one call.
- **Budgets:** worst-case cost reserved before each model call; nothing runs on unknown prices.
- **Approvals:** human sign-off bound to the exact action, never overriding a deny.
- **Releases:** sandbox evaluation evidence, independent approval and verified deployment before production.
- **Scoped IAM:** a least-privilege role per agent stage that may invoke only its approved models, with drift
  detection.
- **Dashboards:** CEO, CFO, CTO and Compliance views of runs, cost, value and coverage.
- **Markdown configuration:** every business rule is a reviewed, versioned Markdown document.

ACP never calls a model. Agents call Amazon Bedrock themselves, with their own IAM role, which may invoke only the
models approved for them. Before each call the agent asks ACP for a permit, which checks policy and reserves the
worst-case cost; afterwards it reports the usage. Bedrock's own invocation logs (metadata only) let ACP check
independently what was really called, and a circuit breaker stops an agent's model access if they disagree. See
[how model calls are governed](docs/overview.md#how-model-calls-are-governed).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/control-layers-dark.svg">
  <img alt="Four layers of control: AWS IAM limits each agent to its approved models; a permit before every model call; Bedrock's own logs as a second record; a circuit breaker on a violation." src="docs/images/control-layers.svg" width="100%">
</picture>

## What's inside

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/whats-inside-dark.svg">
  <img alt="Inside ACP: console, human, agent and deploy APIs; control plane services; model permits and the tool gateway; DynamoDB and S3." src="docs/images/whats-inside.svg" width="100%">
</picture>

Serverless and pay-per-use: API Gateway, Lambda, DynamoDB on demand, S3, Cognito and CloudFront. You pay AWS directly;
there is no subscription, licence server or telemetry to the project.

## Try it

- **Interactive demo:** [agentcontrolplane.app/demo](https://agentcontrolplane.app/demo/): a fictional company with 16
  simulated agents. Switch between CEO, CFO, CTO and Compliance views, suspend an agent, approve an action.
- **Locally, no AWS:**
  ```bash
  corepack enable && pnpm install --frozen-lockfile
  pnpm --filter @acp/console build
  pnpm dev -- --demo     # http://localhost:8787, in-memory, simulated identities, synthetic data
  ```

## Install into your AWS account

```bash
git clone https://github.com/AgileProjectsLtd/agent-control-plane.git && cd agent-control-plane
corepack enable && pnpm install --frozen-lockfile
pnpm ac install --profile <aws-profile> --region <region> --name acp --admin-email <you@example.org>
```

The installer shows the account, region, resources, costs and IAM changes, asks for confirmation, deploys the stacks
and creates the first administrator. Then point the region's Bedrock invocation logging at the installation
(account-wide, metadata only) with
`pnpm ac bedrock-logging --profile <aws-profile> --region <region> --name acp --enable`. See
[getting started](docs/getting-started.md).

## Status

Pre-release (0.1.0). The source builds and its unit, integration, security and browser tests pass, and the interactive
demo runs on AWS with synthetic data. **A full customer installation has not yet been verified on AWS**, including IAM
enforcement of the model allowlist, delivery of Bedrock invocation logs, IAM propagation timing and Cognito sign-in.
Use it for evaluation, not production.

## Documentation

[Overview](docs/overview.md) · [Getting started](docs/getting-started.md) · [Configuration](docs/configuration.md) ·
[Integrating agents](docs/agents.md) · [Operations](docs/operations.md) · [Security](docs/security.md) ·
[Demo](docs/demo.md) · [Fleet test](docs/fleet-test.md) · [Design decisions](docs/decisions.md)

## Contributing, security and licence

Contributions are welcome under the DCO: see [CONTRIBUTING](.github/CONTRIBUTING.md). Report vulnerabilities
privately: see [SECURITY](.github/SECURITY.md).

Apache License 2.0, © 2026 Agile Projects Limited. Free for personal and commercial use. The licence does not cover the
project's names or logo (see [CONTRIBUTING](.github/CONTRIBUTING.md#names-and-logo)). AWS and Amazon Bedrock are
trademarks of Amazon.com, Inc. or its affiliates; this project is not affiliated with AWS.
