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

**A register and control desk for the AI your organisation uses.** One place to list every AI tool, agent and use
case, name who owns it, record whether it is in use, set a budget for it, and give the CEO, CFO, CTO and Compliance
lead a view of what it costs and what it delivers.

Agent Control Plane (ACP) **records and reports. It never runs an AI tool**, and today it is not connected to any
provider: everything in it is declared by the people who own each entry.

## What it does today

- **Register:** every AI tool, agent or use case as one entry with a business owner, a technical owner, a purpose,
  a risk level, the models it uses and a budget.
- **In use or not:** each entry is a draft, active, suspended or retired. Changing that is a recorded, audited
  decision by a named person.
- **Budgets:** a monthly limit per entry and for the organisation, compared with recorded spend.
- **Benefits:** owners enter evidence of value; Finance validates it independently before it counts.
- **Four views:** CEO, CFO, CTO and Compliance dashboards, each built from the same records.
- **Roles:** who may register, switch off, set budgets, validate benefits and read the audit trail.
- **Audit:** an append-only record of every change, with who made it and when.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/whats-inside-dark.svg">
  <img alt="Inside Agent Control Plane: a console and an API in front of eight services (register, lifecycle, settings, budgets, activity, benefits, reporting and audit), stored in DynamoDB and S3. Nothing in it calls, hosts or switches off an AI tool." src="docs/images/whats-inside.svg" width="100%">
</picture>

## What it does not do

ACP labels how far it reaches into each entry, and never claims more than it can show.

| Label | Meaning | Available |
|---|---|---|
| **Declared** | The entry is recorded here by its owner. Nothing is checked against the tool itself. | Yes: every entry today |
| **Connected** | Activity and cost are read from the provider. | Not yet |
| **Enforced** | A decision made here is applied at the provider. | Not yet |

So, today:

- **Suspending an entry does not switch anything off.** It records the decision and tells you to switch the tool off
  with its provider or owner.
- **A budget is a threshold on a report, not a spending cap.** ACP is not in the path of any AI tool and cannot stop
  a provider charging.
- **Cost and activity are whatever has been recorded.** They come from daily activity summaries, which only the
  demo and the test harness write today; there is no screen or API route for entering them yet.
- There are no approvals, no rules engine, no discovery of unregistered tools, and no connection to Microsoft 365,
  AWS or any other provider.

## Try it locally

```bash
corepack enable && pnpm install --frozen-lockfile
pnpm --filter @acp/console build
pnpm dev -- --demo                # http://localhost:8787, in-memory, simulated identities, fictional data
pnpm dev -- --interactive-demo    # the anonymous demo: a fictional company with 16 entries and 30 days of history
```

The hosted demo at [agentcontrolplane.app/demo](https://agentcontrolplane.app/demo/) still runs the earlier design of
this project (model permits, policy and approvals), not this code.

## Status

Pre-release (0.1.0), part-way through a redesign. The first version was a self-hosted control plane that sat in the
path of each agent's model calls. This version removes that and keeps the register, budgets, benefits, role views and
audit. The source builds and its tests pass; the stacks synthesise but **nothing in this version has been deployed to
or verified on AWS**, and there is no supported way to install it yet. Use it to evaluate the idea, not to hold real
records.

Planned next, in order, and not yet built: a hosted, multi-tenant service with a simple sign-up and email sign-in
(Microsoft sign-in optional); use-case approval and plain rule settings; a way to record activity; then connections to
providers, which is when entries can become connected or enforced.

## Documentation

[Overview](docs/overview.md) · [Configuration](docs/configuration.md) · [Operations](docs/operations.md) ·
[Security](docs/security.md) · [Demo](docs/demo.md) · [Design decisions](docs/decisions.md)

## Contributing, security and licence

Contributions are welcome under the DCO: see [CONTRIBUTING](.github/CONTRIBUTING.md). Report vulnerabilities
privately: see [SECURITY](.github/SECURITY.md).

Apache License 2.0, © 2026 Agile Projects Limited. Free for personal and commercial use. The licence does not cover the
project's names or logo (see [CONTRIBUTING](.github/CONTRIBUTING.md#names-and-logo)). AWS is a trademark of
Amazon.com, Inc. or its affiliates; this project is not affiliated with AWS.
