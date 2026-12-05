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

**A register and control desk for the AI your organisation uses.** List every AI use case, name who owns it, approve
it, record what it costs and what it delivers, and give the Chief executive, Finance, IT and Compliance leads a view
each.

It is for organisations of one to three thousand people with no AI team: hospitals, schools, aged care, growers. It is
free.

Agent Control Plane (ACP) **records and reports. It never runs an AI tool**, and it is not connected to any provider:
everything in it is entered by the people who own each use case.

**[Try the demo](https://agentcontrolplane.app/demo/)** · [Documentation](docs/overview.md)

## What it does

- **Register.** One card per AI use case: what it is, who provides it, who owns it, what it is for, the kinds of
  information it handles and how risky it is. Five yes-or-no questions suggest the risk level.
- **Import.** Load a first list from a spreadsheet, up to 200 rows at a time.
- **Approve.** An idea is assessed, approved, goes live, can be paused and is retired. Each step is a recorded
  decision by a named person, and a short list of rules decides who must sign.
- **Cost and value.** One usage and cost figure per use case per month, against a budget. Owners enter benefits;
  Finance validates them.
- **Four views.** Chief executive, Finance, IT and Compliance, built from the same records.
- **Workspace.** Each organisation has its own: invite colleagues, give them roles, export everything, delete
  everything.
- **Audit.** Every change, with who made it and when.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/whats-inside-dark.svg">
  <img alt="Inside Agent Control Plane: a console and an API in front of the register, approvals, rules, cost and usage, benefits, reporting and audit, each organisation in its own workspace, stored in DynamoDB and S3. Nothing in it calls, hosts or switches off an AI tool." src="docs/images/whats-inside.svg" width="100%">
</picture>

## What it does not do

Every entry is **declared**: recorded by its owner and checked against nothing. So:

- Pausing a use case records the decision. It does not switch the tool off.
- A rule applies inside the register. It cannot stop someone using a tool.
- A budget is a line on a report, not a spending cap.
- Cost and usage are what people typed in or imported, not read from a provider.
- It does not find AI that nobody has listed.
- It sends no email, and there is no Microsoft sign-in yet.

More in [coverage](docs/overview.md#coverage-declared-connected-enforced).

## Run it locally

```bash
corepack enable && pnpm install --frozen-lockfile
pnpm --filter @acp/console build
pnpm dev -- --demo        # http://127.0.0.1:8787/ with a made-up organisation; see scripts/local/README.md
```

## Status

Pre-release (0.1.0). The [demo](https://agentcontrolplane.app/demo/) runs this code on AWS. **The service you would
sign up to is not open yet**, and sign-up and sign-in have not been run on AWS. Use it to evaluate the idea, not to
hold real records. Details are in [status](docs/overview.md#status).

Next, in order, and not yet built: the hosted service, free to sign up to; Microsoft sign-in as an option; then
connections to providers, one at a time.

## Documentation

[Overview](docs/overview.md) · [Reference](docs/reference.md) · [Security](docs/security.md) ·
[Operations](docs/operations.md) · [Demo](docs/demo.md) · [Design decisions](docs/decisions.md)

## Contributing, security and licence

The code is public to read, check and reuse. Code changes from outside the maintainers are not being accepted;
problems and ideas are welcome as issues ([CONTRIBUTING](.github/CONTRIBUTING.md)). Report vulnerabilities privately
([SECURITY](.github/SECURITY.md)).

Apache License 2.0, © 2026 Agile Projects Limited. The licence does not cover the project's names or logo
([names and logo](.github/CONTRIBUTING.md#names-and-logo)). AWS is a trademark of Amazon.com, Inc. or its affiliates;
this project is not affiliated with AWS.
