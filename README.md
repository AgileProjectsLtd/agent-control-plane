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

**Know and control the AI your organisation uses.** List every AI use case, name who owns it, approve
it, record what it costs and what it delivers, and give the Chief Executive, Finance, IT and Compliance leads a view
each.

**For agents on Amazon Bedrock, ACP does the work itself.** It finds every agent in your AWS account, flags the ones
nobody has listed, reads how often each is used, estimates what it cost, and stops one when you pause its entry and
starts it again when you resume. Nobody has to type them in, and nobody has to open the AWS console to switch one off.

It is free, and you run it in **your own AWS account**: one installation for your organisation, with your data in
your account and nowhere else. Nobody hosts it for you.

Agent Control Plane (ACP) **records, reports and controls. It never runs an AI tool.** Everything outside your AWS
account is entered by the people who own each use case.

**[Try the demo](https://agentcontrolplane.app/demo/)** · [Install it](docs/install.md) · [Documentation](docs/overview.md)

## What it does

- **AWS agents, found and controlled.** Finds the Amazon Bedrock agents and AgentCore runtimes in your AWS account
  by itself, once a day and whenever you ask. Flags any that nobody has listed, and one click adds it to your
  list. Reads how often each is used and estimates what it cost at AWS list prices. Pausing an entry switches its agent off at AWS, so AWS refuses new
  requests to it; resuming switches it back on. A person decides each time.
- **Use cases.** One card per AI use case: what it is, who provides it, who owns it, what it is for, the kinds of
  information it handles and how risky it is. Five yes-or-no questions set the risk level.
- **Import.** Load a first list from a spreadsheet, up to 200 rows at a time.
- **Approve.** An idea is assessed, approved, goes live, can be paused and is retired. Each step is a recorded
  decision by a named person, and a short list of rules decides who must sign.
- **Cost and value.** One usage and cost figure per use case per month, against a budget. Owners enter benefits;
  Finance validates them.
- **Four views.** Chief Executive, Finance, IT and Compliance, built from the same records.
- **People.** Invite colleagues by email address, give them roles, export everything, delete everything.
- **Audit.** Every change, with who made it and when.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/whats-inside-dark.svg">
  <img alt="Inside Agent Control Plane: a console and an API in front of the list of use cases, approvals, rules, cost and usage, benefits, reporting and audit, for one organisation, stored in DynamoDB and S3 in its own AWS account. Nothing in it calls or hosts an AI tool." src="docs/images/whats-inside.svg" width="100%">
</picture>

## What it does not do

- Apart from agents in your own AWS account, every entry is **declared**: recorded by its owner and checked against
  nothing. Pausing one records the decision; it does not switch the tool off.
- A rule cannot stop someone using a tool, and a budget is a line on a report, not a spending cap.
- Switching an AWS agent off makes AWS refuse new requests to it. It does not stop code that calls a model directly.
- Nothing connects to Microsoft 365, Azure or any other provider yet.

More in [coverage](docs/overview.md#coverage-declared-connected-enforced) and [the list for later](docs/overview.md#on-the-list-for-later).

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

## Documentation

[Overview](docs/overview.md) · [Install](docs/install.md) · [Reference](docs/reference.md) · [Security in detail](docs/security.md) ·
[Operations](docs/operations.md)

## Contributing, security and licence

This repository is the project's only codebase. The website and the public demo are run by the maintainers and are
not needed to build, install or run Agent Control Plane.

The code is public to read, check and reuse. Code changes from outside the maintainers are not being accepted;
problems and ideas are welcome as issues ([CONTRIBUTING](.github/CONTRIBUTING.md)). Report vulnerabilities privately
([SECURITY](.github/SECURITY.md)).

Apache License 2.0, © 2026 Agile Projects Limited. The licence does not cover the project's names or logo
([names and logo](.github/CONTRIBUTING.md#names-and-logo)). AWS is a trademark of Amazon.com, Inc. or its affiliates;
this project is not affiliated with AWS.
