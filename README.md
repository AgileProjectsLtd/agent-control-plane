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

It is free, and you run it in **your own AWS account**: one installation for your organisation, with your data in
your account and nowhere else. Nobody hosts it for you.

Agent Control Plane (ACP) **records and reports. It never runs an AI tool.** Almost everything in it is entered by
the people who own each use case. One thing is connected: it finds the AI agents in its own AWS account, reads how
often they are used, and switches one off when you pause it.

**[Try the demo](https://agentcontrolplane.app/demo/)** · [Install it](docs/install.md) · [Documentation](docs/overview.md)

## What it does

- **Register.** One card per AI use case: what it is, who provides it, who owns it, what it is for, the kinds of
  information it handles and how risky it is. Five yes-or-no questions suggest the risk level.
- **Import.** Load a first list from a spreadsheet, up to 200 rows at a time.
- **Approve.** An idea is assessed, approved, goes live, can be paused and is retired. Each step is a recorded
  decision by a named person, and a short list of rules decides who must sign.
- **Cost and value.** One usage and cost figure per use case per month, against a budget. Owners enter benefits;
  Finance validates them.
- **Four views.** Chief executive, Finance, IT and Compliance, built from the same records.
- **People.** Invite colleagues by email address, give them roles, export everything, delete everything.
- **AWS agents.** Finds the Amazon Bedrock agents and AgentCore runtimes in your AWS account, flags any nobody has
  listed, reads how often each is used, and switches one off when its use case is paused.
- **Audit.** Every change, with who made it and when.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/whats-inside-dark.svg">
  <img alt="Inside Agent Control Plane: a console and an API in front of the register, approvals, rules, cost and usage, benefits, reporting and audit, for one organisation, stored in DynamoDB and S3 in its own AWS account. Nothing in it calls or hosts an AI tool." src="docs/images/whats-inside.svg" width="100%">
</picture>

## What it does not do

Apart from agents in your own AWS account, every entry is **declared**: recorded by its owner and checked against
nothing. So, for everything else:

- Pausing a use case records the decision. It does not switch the tool off.
- Cost and usage are what people typed in or imported, not read from a provider.
- It does not find AI that nobody has listed.

And for every entry, AWS agents included:

- A rule applies inside the register. It cannot stop someone using a tool.
- A budget is a line on a report, not a spending cap. Cost is never read from AWS.
- Switching an AWS agent off makes AWS refuse new requests to it. It does not stop code that calls a model
  directly, or anything outside that AWS account.
- Nothing connects to Microsoft 365, Azure or any other provider.
- The only email is the one that gives an invited colleague a temporary password. Nothing notifies an approver.
- There is no Microsoft sign-in yet.

More in [coverage](docs/overview.md#coverage-declared-connected-enforced).

## Install it

From AWS CloudShell, or a terminal signed in to your AWS account, with Node.js 22.13 or newer:

```bash
git clone https://github.com/AgileProjectsLtd/agent-control-plane.git
cd agent-control-plane
./install.sh --admin-email you@your-organisation.example
```

It shows what it will create and asks before changing anything, then prints the address of your console. The person
you named is emailed a temporary password, sets the organisation up and invites everyone else. Nobody can create
their own account. What you need, what it creates, what AWS charges for, upgrading and uninstalling are in
[Install](docs/install.md).

## Run it locally

```bash
corepack enable && pnpm install --frozen-lockfile
pnpm --filter @acp/console build
pnpm dev -- --demo        # http://127.0.0.1:8787/ with a made-up organisation; see scripts/local/README.md
```

## Status

Pre-release (0.1.0). The [demo](https://agentcontrolplane.app/demo/) runs this code on AWS. **The install path has
not yet been run in a real AWS account**: installing, signing in and inviting by email are covered by tests that do
not touch AWS. **The connection to AWS agents has not been run against a real AWS account either**: it is tested
against a simulated account and stand-ins for the AWS clients. Try it with made-up entries, and an agent you can
afford to switch off, before you rely on it. Details are in [status](docs/overview.md#status).

Next, and not yet built: connections to other providers, one at a time; Microsoft sign-in as an option.

## Documentation

[Overview](docs/overview.md) · [Install](docs/install.md) · [Reference](docs/reference.md) · [Security](docs/security.md) ·
[Operations](docs/operations.md) · [Demo](docs/demo.md) · [Design decisions](docs/decisions.md)

## Contributing, security and licence

The code is public to read, check and reuse. Code changes from outside the maintainers are not being accepted;
problems and ideas are welcome as issues ([CONTRIBUTING](.github/CONTRIBUTING.md)). Report vulnerabilities privately
([SECURITY](.github/SECURITY.md)).

Apache License 2.0, © 2026 Agile Projects Limited. The licence does not cover the project's names or logo
([names and logo](.github/CONTRIBUTING.md#names-and-logo)). AWS is a trademark of Amazon.com, Inc. or its affiliates;
this project is not affiliated with AWS.
