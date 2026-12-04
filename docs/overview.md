# Overview

Agent Control Plane (ACP) is a register and control desk for the AI an organisation uses. It gives one place to list
every AI tool, agent and use case, name who owns it, record whether it is in use, set a budget for it, and show the
CEO, CFO, CTO and Compliance lead what it costs and what it delivers.

**ACP records and reports; it never runs an AI tool.** It hosts no agent code, calls no model, and today is not
connected to any provider. Everything in it is declared by the people who own each entry.

## How it is used

1. Someone registers an entry with an **Agent Card**: a name, a business unit, a business owner and a technical
   owner, a purpose, a risk level, the models it uses and a budget. It starts as a **draft**.
2. When the tool goes into use, a person with the right role **activates** the entry. Later it can be **suspended**
   and resumed, or **retired**. Each change is a recorded decision by a named person.
3. The CFO sets a monthly **budget** for the organisation and for entries. ACP compares it with recorded spend.
   Budget limits are changed through the API today; the console shows them but has no screen to edit them.
4. Owners enter **benefit** evidence (hours released, cost saved, revenue). Finance validates each claim, and by
   default the person who entered a claim cannot validate it.
5. The **CEO, CFO, CTO and Compliance** views show adoption, cost, value and the state of the register, each from the
   same records. Every change is in the **audit** trail.

In the code and API an entry is called an *agent* (`/api/v1/agents`, `AgentCard`). It can describe any AI tool or use
case, not only an autonomous agent.

## Coverage: declared, connected, enforced

ACP labels how far it reaches into each entry and never claims more than it can show.

| Label | Meaning | Available |
|---|---|---|
| `declared` | The entry is recorded here by its owner. Nothing is checked against the tool itself. | Yes: every entry today |
| `connected` | Activity and cost are read from the provider. | Not yet |
| `enforced` | A decision made here is applied at the provider. | Not yet |

Every entry is `declared`, because no connection to a provider exists yet. "Connected coverage" on the CTO and
Compliance views is therefore 0% today; it is shown so that the gap is visible, not hidden.

## What that means in practice

- **Suspending an entry does not switch anything off.** The API response says so in words: "Recorded as suspended.
  Agent Control Plane is not connected to this tool, so it has not been switched off: do that with its provider or
  owner." The same holds for retiring.
- **A budget is a threshold on a report, not a spending cap.** ACP is not in the path of any AI tool and cannot stop a
  provider charging.
- **Cost and activity are what has been recorded.** Dashboards are computed only from daily activity summaries: one
  record per entry and day with runs, outcomes, model calls, tokens and cost, each labelled with its source. Only the
  demo and the test harness write them today. There is no screen or API route for entering them yet, so a new
  installation shows the register, budgets and benefits, and empty activity and cost figures.
- **Recorded cost is not a bill.** It is not reconciled with any provider's invoice.
- **The register holds what people put in it.** ACP does not discover AI tools nobody has registered.

Not in this version: approvals, a rules engine, connections to Microsoft 365, AWS or any other provider, single
sign-on with an external identity provider, and more than one organisation per installation.

## Architecture

![Inside Agent Control Plane: a console and an API in front of eight services (register, lifecycle, settings, budgets, activity, benefits, reporting and audit), stored in DynamoDB and S3. Nothing in it calls, hosts or switches off an AI tool.](images/whats-inside.svg)

| Entry point | Who uses it | Authentication | Purpose |
|---|---|---|---|
| Console | People | Amazon Cognito sign-in | The register, settings, the four views, benefits, audit and users |
| `/api/v1` | The console; scripts | Amazon Cognito token (JWT) | The same operations as the console |

There is one API and one kind of caller: a signed-in person. The route table in `packages/contracts/src/routes.ts`
generates the OpenAPI document (`packages/contracts/openapi.json`), the API Gateway routes and the application router.

Everything is serverless and pay-per-use: API Gateway, Lambda (one role per function), six on-demand DynamoDB tables
(`registry`, `config`, `runs`, `ledger`, `aggregates`, `audit`), a versioned S3 bucket of immutable configuration
revisions, Cognito, and a CloudFront-hosted console. No function holds permission to invoke a model. Reads that decide
access are strongly consistent; indexes are used only for listing and reporting.

| Code | Responsibility |
|---|---|
| `packages/contracts` | Vocabularies, JSON Schemas, API types, route table |
| `packages/config` | Safe Markdown/YAML parsing, validation, hashing |
| `packages/metrics` | Metric formulas, rollups, CSV export |
| `packages/core` | Domain services and HTTP handlers |
| `packages/aws-adapters` | DynamoDB, S3 and Cognito adapters |
| `packages/demo` | Opt-in interactive demo (see [demo](demo.md)) |
| `packages/ui`, `apps/console` | React console |
| `services/*` | Lambda entry points |
| `infra/cdk` | Foundation, application and console stacks; a separate demo stack |

### Who can do what

Roles map sign-in groups to a closed set of permissions (see [roles](configuration.md#roles)). Every request is
checked on the server against the caller's permissions and scope: a role can be limited to named business units, and
the owner role to entries the person owns. Something outside a caller's scope is reported as not found.

| Role | By default |
|---|---|
| CEO | Reads the register and the CEO view |
| CFO | Sets budgets; validates benefit claims; CFO view |
| CTO | Registers, activates, suspends, resumes and retires entries; maintains the model list; reads the audit trail |
| Compliance | Suspends entries; reads the audit trail |
| Owner | Registers and activates their own entries; enters benefit evidence |
| Administrator | Invites users and sets their roles; changes settings |

## Status

Pre-release (0.1.0), part-way through a redesign. The first version was a self-hosted control plane in the path of
each agent's model calls, with permits, a policy engine, approvals, releases and per-agent IAM roles. That has been
removed (see [design decisions](decisions.md#register-first-nothing-in-the-path-of-an-ai-tool)). What remains is the
register, budgets, benefits, role views and audit.

| Item | State |
|---|---|
| Unit, integration and security tests | Run in CI on every change |
| Local server and local interactive demo | Work, in memory |
| CDK stacks | Synthesise; **not deployed or verified on AWS in this version** |
| Cognito sign-in, DynamoDB and S3 adapters against real AWS | Not verified in this version |
| Installation | No supported path yet: the installer was removed and a hosted service is planned |
| Hosted demo | Still runs the earlier design, not this code |

## Compatibility

| Item | Supported | Tested |
|---|---|---|
| Node.js (build, CLI, local server) | `>=22.13` | 22.x on Linux |
| Lambda runtime | `nodejs24.x` | Synthesis only |
| AWS CDK | aws-cdk-lib 2.278.0, CLI 2.1149.0 | Synthesis only |
| Configuration | `schemaVersion: 1` for every document | Yes |
| Console browsers | Current Chromium, Firefox, Safari | Chromium |
