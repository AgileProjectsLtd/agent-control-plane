# Overview

Agent Control Plane (ACP) is a register and control desk for the AI an organisation uses. It gives one place to list
every AI use case, name who owns it, approve it, record whether it is in use, set a budget for it, and show the Chief
executive, Finance lead, IT lead and Compliance lead what it costs and what it delivers.

It is built for organisations of one to three thousand people that use AI from several providers and have no AI team:
a hospital, a school, an aged-care provider, a grower. Most of their AI is bought, not built: licences, features
inside applications they already use, and public tools staff have found for themselves.

**ACP records and reports; it never runs an AI tool.** It hosts no agent code, calls no model, and today is not
connected to any provider. Everything in it is declared by the people who own each entry.

## How it is used

1. **Sign up and name your organisation.** The first person creates a workspace and holds every role until they invite
   colleagues and hand roles over.
2. **List what you use.** Each AI use case gets a card: what kind it is, who provides it, who owns it, who uses it,
   what it is for, the kinds of information it handles and how risky it is. Something already in use is registered
   as live; a new proposal starts as an idea. Five yes-or-no questions suggest the risk level, and a list kept in a
   spreadsheet can be imported, up to 200 rows at a time.
3. **Decide.** An idea is assessed, then approved. The rules you have switched on decide who must sign: the IT lead
   always, Compliance for high risk or information about people, the Chief executive for critical risk.
4. **Switch on and off.** An approved use case goes live; it can be paused, with a reason, and resumed; in the end it
   is retired. Each step is a recorded decision by a named person.
5. **Record cost and usage.** Once a month someone enters, per use case, how much it was used and what it cost, from
   the bill or the provider's admin report. Finance sets monthly budgets to compare against.
6. **Record value.** Owners enter benefit evidence (hours released, cost avoided, revenue). Finance validates each
   claim before it counts.
7. **Look.** Four views answer four questions from the same records, and every change is in the audit trail.

## Coverage: declared, connected, enforced

ACP labels how far it reaches into each entry and never claims more than it can show.

| Label | Meaning | Available |
|---|---|---|
| `declared` | The entry is recorded here by its owner. Nothing is checked against the tool itself. | Yes: every entry today |
| `connected` | Activity and cost are read from the provider. | Not yet |
| `enforced` | A decision made here is applied at the provider. | Not yet |

Every entry is `declared`, because no connection to a provider exists yet. "Connected coverage" on the IT view is
therefore 0% today; it is shown so that the gap is visible, not hidden.

## What that means in practice

- **Pausing a use case does not switch anything off.** The response says so in words: "Recorded as paused. This
  register is not connected to the tool, so it has not been switched off: do that with its provider or owner." The
  same holds for retiring.
- **A rule applies inside the register.** It can stop a step here (no go-live without approval) or send an approval
  to a role. It cannot stop a person using a tool. A rule about behaviour outside the register is labelled *declared
  policy*: entries that break it are flagged, and nothing is stopped.
- **A budget is a threshold on a report, not a spending cap.**
- **Cost and usage are what people have recorded**, month by month, each figure labelled with where it came from.
  They are not read from a provider and not reconciled to a bill. Each view says how many live use cases have no
  figures for the period.
- **The register holds what people put in it.** ACP does not discover AI nobody has registered.

Not in this version: connections to Microsoft 365, AWS or any other provider; Microsoft sign-in; email of any kind
(an invitation is shown to the colleague when they sign in; nothing notifies an approver); reading Excel workbook
files (the import takes CSV, or rows pasted from a spreadsheet).

## Architecture

![Inside Agent Control Plane: a console and an API in front of the register, approvals, rules, cost and usage, benefits, reporting and audit, each organisation in its own workspace, stored in DynamoDB and S3. Nothing in it calls, hosts or switches off an AI tool.](images/whats-inside.svg)

| Entry point | Who uses it | Authentication | Purpose |
|---|---|---|---|
| Console | People | Amazon Cognito sign-in (email and password; authenticator app optional) | Everything |
| `/api/v1` | The console; scripts | Amazon Cognito access token | The same operations as the console |

There is one API and one kind of caller: a signed-in person. The route table in `packages/contracts/src/routes.ts`
generates the OpenAPI document (`packages/contracts/openapi.json`), the API Gateway routes and the application router.

**One service, many organisations.** Each organisation has a workspace, and everything it owns is stored under that
workspace's own key prefix. A request names its workspace; the router checks, on every request, that the caller is a
member, and hands the handler storage that can reach nothing else (see
[workspaces](decisions.md#workspaces-are-the-tenant-boundary) and [security](security.md#tenant-isolation)).

Everything is serverless and pay-per-use: API Gateway, one API Lambda, an operator Lambda and a daily housekeeping
Lambda, four on-demand DynamoDB tables (`registry`, `config`, `ledger`, `audit`), a versioned S3 bucket of card and
settings revisions, Cognito, and a CloudFront-hosted console. No function holds permission to invoke a model.
Dashboards are computed on request; there is no aggregation job.

| Code | Responsibility |
|---|---|
| `packages/contracts` | Vocabularies, rules, roles, the four views, JSON Schemas, API types, route table |
| `packages/config` | Safe Markdown/YAML parsing, validation, hashing |
| `packages/metrics` | Metric formulas, CSV export |
| `packages/core` | Domain services, workspaces and tenancy, HTTP router and handlers |
| `packages/aws-adapters` | DynamoDB, S3 and Cognito adapters |
| `packages/demo` | Opt-in interactive demo (see [demo](demo.md)) |
| `packages/ui`, `apps/console` | React console |
| `services/*` | Lambda entry points |
| `infra/cdk` | Foundation, application and console stacks; a separate demo stack |

### Who can do what

Six fixed roles, assigned per workspace (see [roles](reference.md#roles)). Everyone in a workspace can read the whole
register. The owner role's permissions apply only to use cases whose card names that person's email address.

| Role | In short |
|---|---|
| Chief executive | The Chief executive's view; signs off critical-risk use cases |
| Finance lead | Budgets, cost and usage, benefit validation; the Finance view |
| IT lead | Keeps the register: registers, assesses, approves, switches on and off, retires; the IT view |
| Compliance lead | Sets the rules; signs off high-risk use cases and information about people; pauses; reads the audit trail |
| Use-case owner | Proposes use cases and looks after their own: card, figures, benefits, pausing |
| Administrator | People and roles, organisation details, export and deletion of the workspace |

## Status

Pre-release (0.1.0). The first version was a self-hosted control plane in the path of each agent's model calls, with
permits, a policy engine, releases and per-agent IAM roles. That was removed (see
[design decisions](decisions.md#register-first-nothing-in-the-path-of-an-ai-tool)). This version is the register,
approvals, rules, cost and value, the four views and audit, for many organisations on one service.

| Item | State |
|---|---|
| Unit, integration, security and browser tests | Run in CI on every change |
| Local server (sign-up flow and demo) | Works, in memory |
| Product CDK stacks (foundation, application, console) | Synthesise; **not deployed or verified on AWS in this version** |
| Cognito sign-up and sign-in, DynamoDB and S3 adapters against real AWS | Not verified in this version |
| Hosted service | Not live: there is nothing to sign up to yet |
| Hosted demo | Runs this code at agentcontrolplane.app/demo, from an attested candidate; not load-tested |
| Price | Free: there is no paid plan |

## Compatibility

| Item | Supported | Tested |
|---|---|---|
| Node.js (build, CLI, local server) | `>=22.13` | 22.x on Linux |
| Lambda runtime | `nodejs24.x` | Synthesis only |
| AWS CDK | aws-cdk-lib 2.278.0, CLI 2.1149.0 | Synthesis only |
| Cards and settings | `schemaVersion: 1` for every document | Yes |
| Console browsers | Current Chromium, Firefox, Safari | Chromium |
