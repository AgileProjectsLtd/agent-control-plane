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

**A register and control desk for the AI your organisation uses.** One place to list every AI use case (a licence, a
feature inside an application, a public tool, an agent, something built for you), name who owns it, approve it,
record whether it is in use, set a budget for it, and give the Chief executive, Finance lead, IT lead and Compliance
lead a view of what it costs and what it delivers.

It is built for organisations of one to three thousand people without an AI team: hospitals, schools, aged care,
growers. You sign up, name your organisation and start listing what you use.

Agent Control Plane (ACP) **records and reports. It never runs an AI tool**, and today it is not connected to any
provider: everything in it is declared by the people who own each entry.

## What it does today

- **Register:** one card per AI use case: what kind it is, who provides it, who owns it, who uses it, what it is for,
  the kinds of information it handles and how risky it is. Register an idea, or something you already use. Five
  yes-or-no questions suggest the risk level; the person still chooses it.
- **Import:** load a first list from a spreadsheet (a CSV file, or rows pasted from Excel), up to 200 at a time. Each
  row's problems are shown before anything is added.
- **Lifecycle:** idea → assessed → approved → live ⇄ paused → retired. Each step is a recorded decision by a named
  person.
- **Approvals:** ask for a use case to be approved, or for an exception to a rule. The rules decide who signs.
- **Rules:** a short list of plain rules you switch on or off: every use case has an owner; approval before going
  live; nobody approves their own request; Compliance signs off high-risk use cases and information about people.
- **Cost and usage:** one figure per use case per month, typed in or taken from a bill, against a monthly budget.
- **Benefits:** owners enter evidence of value; Finance validates it before it counts.
- **Four views:** Chief executive, Finance, IT and Compliance, each built from the same records.
- **Your organisation's own workspace:** sign up with an email address, invite colleagues, give them roles, export
  everything, delete everything.
- **Audit:** an append-only record of every change, with who made it and when.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/whats-inside-dark.svg">
  <img alt="Inside Agent Control Plane: a console and an API in front of the register, approvals, rules, cost and usage, benefits, reporting and audit, each organisation in its own workspace, stored in DynamoDB and S3. Nothing in it calls, hosts or switches off an AI tool." src="docs/images/whats-inside.svg" width="100%">
</picture>

## What it does not do

ACP labels how far it reaches into each entry, and never claims more than it can show.

| Label | Meaning | Available |
|---|---|---|
| **Declared** | The entry is recorded here by its owner. Nothing is checked against the tool itself. | Yes: every entry today |
| **Connected** | Activity and cost are read from the provider. | Not yet |
| **Enforced** | A decision made here is applied at the provider. | Not yet |

So, today:

- **Pausing a use case does not switch anything off.** It records the decision and tells you to switch the tool off
  with its provider or owner.
- **A rule applies inside the register.** It can stop a step here or send an approval to the right person. It cannot
  stop someone using a tool. Rules that describe behaviour outside the register are labelled "declared policy".
- **A budget is a threshold on a report, not a spending cap.**
- **Cost and usage are what people have recorded.** Nothing is read from a provider or reconciled to a bill.
- **The register holds what people put in it.** ACP does not discover AI nobody has registered.
- There are no connections to Microsoft 365, AWS or any other provider, no Microsoft sign-in yet, and no email
  notifications: an invitation is shown to a colleague when they sign in, not emailed.

## Try it locally

```bash
corepack enable && pnpm install --frozen-lockfile
pnpm --filter @acp/console build
pnpm dev                          # see scripts/local/README.md for the local sign-in and the demo
```

The hosted demo at [agentcontrolplane.app/demo](https://agentcontrolplane.app/demo/) still runs the first design of
this project (model permits, policy and approvals for self-built agents), not this code.

## Status

Pre-release (0.1.0). The first version was a self-hosted control plane in the path of each agent's model calls. That
was removed; this version is the register described above, reshaped for many organisations on one hosted service. The
source builds and its tests pass, and the public demo at [agentcontrolplane.app/demo](https://agentcontrolplane.app/demo/)
runs this code on AWS. **The product itself (sign-up, workspaces, sign-in) has not been deployed to or verified on
AWS**: there is no hosted service to sign up to yet, and no supported way to install it yourself. Use it to evaluate
the idea, not to hold real records.

It is a free tool: there is no paid plan. Planned next, in order, and not yet built: the hosted service, free to sign
up to; Microsoft sign-in as an option; then connections to providers, one at a time, which is when an entry can become
connected or enforced.

## Documentation

[Overview](docs/overview.md) · [Reference](docs/reference.md) · [Operations](docs/operations.md) ·
[Security](docs/security.md) · [Demo](docs/demo.md) · [Design decisions](docs/decisions.md)

## Contributing, security and licence

The code is public to read, check and reuse. Code changes from outside the maintainers are not being accepted at
present; problems and ideas are welcome as issues: see [CONTRIBUTING](.github/CONTRIBUTING.md). Report vulnerabilities
privately: see [SECURITY](.github/SECURITY.md).

Apache License 2.0, © 2026 Agile Projects Limited. Free for personal and commercial use. The licence does not cover the
project's names or logo (see [CONTRIBUTING](.github/CONTRIBUTING.md#names-and-logo)). AWS is a trademark of
Amazon.com, Inc. or its affiliates; this project is not affiliated with AWS.
