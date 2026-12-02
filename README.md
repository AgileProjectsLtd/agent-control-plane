<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="brand/logo-horizontal-dark.svg">
    <img alt="Agent Control Plane" src="brand/logo-horizontal.svg" width="440">
  </picture>
</p>

# Agent Control Plane

[![CI](https://github.com/AgileProjectsLtd/agent-control-plane/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/AgileProjectsLtd/agent-control-plane/actions/workflows/ci.yml)
[![Security scan](https://github.com/AgileProjectsLtd/agent-control-plane/actions/workflows/security-scan.yml/badge.svg?branch=main)](https://github.com/AgileProjectsLtd/agent-control-plane/actions/workflows/security-scan.yml)
[![Coverage](https://agileprojectsltd.github.io/agent-control-plane/coverage.svg)](https://github.com/AgileProjectsLtd/agent-control-plane/actions/workflows/badges.yml)
[![OpenSSF Scorecard](https://api.scorecard.dev/projects/github.com/AgileProjectsLtd/agent-control-plane/badge)](https://scorecard.dev/viewer/?uri=github.com/AgileProjectsLtd/agent-control-plane)
[![Licence: Apache-2.0](https://img.shields.io/badge/licence-Apache--2.0-blue.svg)](LICENSE)

**The open-source enterprise control plane for AI agents.**
Know every registered agent. Control what it can do. Measure what it delivers.

Deploy in your own AWS account, with standard Agent Cards, executive dashboards, enforceable policies and external
sandbox and release governance. Run agents independently.

> **Status: pre-release (0.1.0, unpublished).** The source builds and its tests pass locally, but **no AWS
> deployment has been verified yet**. See [`IMPLEMENTATION_STATUS.md`](IMPLEMENTATION_STATUS.md) for exactly what is
> implemented, what was tested and how, and what is `NOT_RUN`.

## What it is — and is not

Agent Control Plane (ACP) is a self-hosted management and enforcement layer for AI agents on AWS:

- **Registry and Agent Cards** — named owners, purpose, risk, permitted models and tools, versions and control coverage.
- **Action plane** — IAM (SigV4) authenticated gateway for Amazon Bedrock model calls and a fixed set of tool adapters,
  with deterministic policy, budgets, per-run limits and human approval bound to the exact action.
- **Release governance** — externally built artifacts, sandbox evaluation evidence, independent approval, independent
  verification of the deployed Lambda version, activation, suspension and rollback authorisation.
- **IAM provisioning and drift detection** — per-agent, per-stage workload roles under a permissions boundary that
  explicitly denies direct model inference.
- **Executive dashboards** — CEO, CFO, CTO and Compliance views from precomputed rollups; unknown values shown as N/A.
- **Markdown configuration** — every business definition is a schema-validated Markdown document with immutable
  revisions, diff, impact preview and conditional activation.

**ACP controls agents; it never runs agents.** There is no agent runtime, scheduler, workflow engine or code execution in
ACP. Your agents run in your own independently deployed workloads and call ACP through the SDK or signed REST.

## Quick look (local demo, no AWS)

```bash
corepack enable
pnpm install --frozen-lockfile
pnpm --filter @acp/console build
pnpm dev -- --demo          # http://localhost:8787 — LOCAL DEMO: in-memory store, simulated identities
```

The local server is clearly labelled: identities are chosen from a switcher (not authentication), AWS services are
simulated, the model is a synthetic zero-cost provider, and demo records are flagged. Omit `--demo` for an empty
"fresh installation".

## Install into AWS (source install)

```bash
git clone https://github.com/OWNER/agent-control-plane.git   # replace OWNER once the repository is published
cd agent-control-plane
corepack enable
pnpm install --frozen-lockfile
aws sso login --profile my-aws-profile
pnpm ac install --profile my-aws-profile --region us-east-1 --name acp --admin-email admin@example.org
```

The installer runs a preflight, shows the account, region, resources, cost categories, model prerequisites and IAM
changes, asks for confirmation, deploys three CDK stacks, seeds missing defaults, creates the first administrator and
runs `doctor`. It only bootstraps CDK with an explicit `--bootstrap`. **This path has not yet been run against AWS.**
Other commands: `pnpm ac upgrade | doctor | backup | restore | uninstall | export | import | validate | help`.

## Repository layout

| Path | Contents |
|---|---|
| `packages/contracts` | Closed vocabularies, JSON Schemas, generated types, route table, OpenAPI 3.1 (`openapi.json`) |
| `packages/config` | Safe Markdown/YAML parser, schema, semantic and snapshot validation |
| `packages/policy` | Pure deterministic policy evaluator |
| `packages/metrics` | Metric dictionary formulas, rollups, CSV safety |
| `packages/iam-policy-compiler` | Workload role/boundary compilation and drift detection |
| `packages/core` | Domain services, HTTP router and handlers over a storage port |
| `packages/aws-adapters` | DynamoDB, S3, Bedrock, SES, SQS, Lambda, Cognito and IAM implementations |
| `packages/sdk-js` | SigV4 TypeScript SDK for agents and deployment pipelines |
| `packages/ui`, `apps/console` | Customer console (React + Vite) |
| `services/*` | Lambda entry points (one function per service) |
| `infra/cdk` | Foundation, application and console stacks |
| `config/defaults` | Default Markdown configuration seeded on install |
| `examples/` | Independently deployed reference agents (never installed with ACP) |
| `integrations/` | Lambda, ECS, AgentCore and GitHub Actions recipes |
| `scripts/` | `ac` operator CLI, Lambda bundling, local demo harness |
| `docs/` | Product documentation (canonical; the project website renders a pinned copy) — start at [`docs/README.md`](docs/README.md) |
| `tests/` | Integration, security and Playwright end-to-end tests |

## Development

```bash
pnpm lint && pnpm typecheck && pnpm test   # unit, integration, security, CDK assertions
pnpm build                                  # Lambda bundles and console
pnpm synth                                  # CDK synth (offline)
pnpm test:e2e                               # Playwright against the local demo server
pnpm generate                               # regenerate schemas/types/OpenAPI
pnpm validate-config                        # validate config/defaults offline
```

See [`CONTRIBUTING.md`](CONTRIBUTING.md) (DCO sign-off required), [`GOVERNANCE.md`](GOVERNANCE.md), [`AGENTS.md`](AGENTS.md),
[`ROADMAP.md`](ROADMAP.md), the product [`SPECIFICATION.md`](SPECIFICATION.md) and the ADRs in [`docs/adr`](docs/adr).
Releases are built as verifiable candidates and published only after independent validation — see
[`docs/operations/releases.md`](docs/operations/releases.md).

## Security and limits

Guarantees are deliberately narrow: ACP enforces controls on requests that pass through its gateway and on IAM it manages
or verifies. The default IAM-managed profile does not stop arbitrary network egress; ACP cannot constrain privileged
account administrators or unregistered workloads; suspension cannot terminate external runtimes. Read
[`docs/architecture/coverage-and-limits.md`](docs/architecture/coverage-and-limits.md) and [`SECURITY.md`](SECURITY.md).
No compliance certification is claimed.

## Licence

Apache License 2.0, copyright Agile Projects Limited. Free for personal and commercial use, including forks and hosted
offerings (see [`NOTICE`](NOTICE)). Project names are covered by
[`TRADEMARKS.md`](TRADEMARKS.md); third-party licences are listed in [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md). See [`LICENSE`](LICENSE) and [`NOTICE`](NOTICE).
You pay AWS directly for the resources you deploy; there is no Agent Control Plane subscription, licence server or
phone-home telemetry.
