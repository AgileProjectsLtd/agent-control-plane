# Governance

Agent Control Plane is a **maintainer-led** open-source project.

## Roles
- **Maintainers** review and merge changes, triage issues and security reports, decide the roadmap and approve releases.
  The current maintainers are listed in [`MAINTAINERS`](#maintainers) below.
- **Contributors** are anyone who opens an issue, discussion or pull request.

## Decisions
- Day-to-day decisions are made by maintainers through pull-request review. A change needs approval from at least one
  maintainer who is not its author.
- Changes to the product contract (the non-negotiable "ACP controls agents; it never runs agents" rule, security boundaries,
  public APIs, configuration schemas, licence) need an architecture decision record in `docs/adr/` and agreement of the
  maintainers.
- Disagreements are resolved by discussion; if consensus cannot be reached, the lead maintainer decides and records the
  rationale.

## Releases
Releases are built from reviewed commits, validated independently in an isolated AWS account and published only after
maintainer approval (see [`docs/operations/releases.md`](docs/operations/releases.md)). There is no paid tier, registration
requirement or licence fee.

## Changes to governance
This document changes through a pull request approved by the maintainers.

## Maintainers
The project is maintained by Agile Projects Limited. Individual maintainers (name and GitHub handle) are listed here as
they are appointed. Contact: hello@agentcontrolplane.app.
