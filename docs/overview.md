# Overview

Agent Control Plane (ACP) is a self-hosted control plane for AI agents that you install in your own AWS account.
**ACP controls agents; it never runs them.** Agent code, prompts, scheduling, memory and workflow state live in
workloads you build, deploy and operate. ACP registers those agents, decides whether each controlled action is
allowed, records what happened and reports cost and value to the people accountable for them.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/how-acp-fits-dark.svg">
  <img alt="People use ACP's console; ACP sits above your agents, which run on your own compute and ask ACP before controlled actions." src="images/how-acp-fits.svg" width="100%">
</picture>

## How agents and ACP work together

1. You register each agent with an **Agent Card**: owners, purpose, risk, the models and tools it may use, and its
   sandbox and production workload roles.
2. The agent runs on its own compute (Lambda, ECS, AgentCore or anything that can sign AWS requests) and uses the
   [SDK](agents.md) to register runs and ask before controlled actions.
3. ACP checks identity, release, policy and budget, then answers **allow**, **deny** or **needs approval**, and records
   the decision.
4. Releases move from sandbox to production only with evaluation evidence, independent approval and verified deployment
   evidence submitted by your own pipeline.
5. Dashboards show runs, cost, value and coverage per agent, business unit and the whole estate.

### Models and the optional gateway

Agents use whichever models they need. ACP governs them in one of two ways:

- **Through ACP's model gateway** (Amazon Bedrock today): the agent asks ACP to make the call. ACP checks the model
  allowlist and policy, reserves the worst-case cost against budgets, makes the call and records usage. Combined with
  the scoped IAM role (which denies the agent direct Bedrock access), this is the strongest, `managed` coverage.
- **Directly from the agent**: the agent calls its own model provider and reports usage. ACP still applies registration,
  policy for mediated tools, releases and reporting, but cannot stop a model call it never sees (`integrated` or
  `observed` coverage).

The control plane itself needs no model: no authorisation decision is ever made by a model. Bedrock permission exists
only on the model gateway function, and only if you use it.

## Architecture

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/whats-inside-dark.svg">
  <img alt="Inside ACP: console, human, agent and deploy APIs; registry, configuration, policy, budgets, approvals, releases, IAM controller and reporting; optional model and tool gateway; DynamoDB and S3 storage." src="images/whats-inside.svg" width="100%">
</picture>

| Entry point | Who calls it | Authentication | Purpose |
|---|---|---|---|
| Console and `/api/v1` | People (console, CLI) | Amazon Cognito token (JWT) | Registry, Agent Cards, configuration, releases, approvals, dashboards, audit |
| `/agent/v1` | Registered agent workloads | AWS Signature Version 4 (IAM) | Runs, controlled model and tool requests, telemetry |
| `/deploy/v1` | Your CI/CD deployment roles | AWS Signature Version 4 (IAM) | Approved release manifests, evaluation and deployment evidence |

Human tokens never grant model or tool calls, and workload credentials never grant administration. The route table in
`packages/contracts/src/routes.ts` generates the OpenAPI document (`packages/contracts/openapi.json`), the API Gateway
routes and the application router.

Everything is serverless and pay-per-use: API Gateway, Lambda (one role per function), eight on-demand DynamoDB tables
(`registry`, `config`, `runs`, `approvals`, `ledger`, `audit`, `aggregates`, `outbox`), a versioned S3 bucket of
immutable configuration revisions, Cognito, and a CloudFront-hosted console. Authoritative reads are strongly
consistent; indexes are used only for listing and reporting.

| Code | Responsibility |
|---|---|
| `packages/contracts` | Vocabularies, JSON Schemas, API types, route table |
| `packages/config` | Safe Markdown/YAML parsing, validation, hashing |
| `packages/policy` | Pure, deterministic policy evaluator |
| `packages/metrics` | Metric formulas, rollups, CSV export |
| `packages/iam-policy-compiler` | Capability grants to IAM documents; drift detection |
| `packages/core` | Domain services and HTTP handlers |
| `packages/aws-adapters` | DynamoDB, S3, Bedrock, IAM, Lambda, Cognito, SES and SQS adapters |
| `packages/demo` | Opt-in interactive demo (see [demo](demo.md)) |
| `services/*` | Lambda entry points |
| `infra/cdk` | Foundation, application and console stacks |
| `apps/console` | React console |

### Decision order for a controlled request

1. Resolve the workload from the API Gateway IAM context (never from headers or body).
2. Map its exact IAM role to a registered binding (agent and stage); reject unknown, revoked or recreated roles.
3. Check the run belongs to that agent and stage and is still running.
4. Check suspension, retirement and critical IAM drift.
5. Resolve the eligible release and the Agent Card revision it pins.
6. Read the active configuration (strongly consistent) and resolve documents by content hash.
7. Derive trusted attributes (model metadata, tool capability, side effects) in server code.
8. Check the model or tool is granted in the pinned Agent Card.
9. Apply platform invariants, then layered policy: deny beats needs approval beats allow; no matching rule means deny.
10. Reserve the worst-case cost against organisation and agent budgets (model calls).
11. Audit the decision, then execute or create an approval request.
12. Record the outcome and usage; settle or release the reservation.

## Coverage levels

ACP reports what it can evidence, per agent and per capability (model calls, tool calls, approvals, telemetry). It
never claims blanket compliance.

| Level | Meaning |
|---|---|
| `managed` | Requests go through the gateway **and** the agent's scoped IAM role is verified on AWS. |
| `integrated` | Requests go through the gateway, but other paths may exist (IAM not verified, or `registered` profile). |
| `observed` | Only telemetry has been seen. |
| `unverified` | No successful integration evidence yet. |

Coverage percentages use the **registered** estate as the denominator: ACP does not discover unregistered agents.
Evidence from the simulated IAM controller (local runs, tests, the demo) never counts as `managed`.

### Access profiles (`accessProfile` in the Agent Card)

| Profile | Enforced | Not enforced |
|---|---|---|
| `registered` | Metadata, ownership, self-reported telemetry; gateway decisions for requests sent through it | No hard control; the workload may hold other credentials |
| `iam-managed` (default) | A scoped role per stage with ACP's permissions boundary, verified by observation; explicit denies for direct Bedrock inference, IAM changes, role assumption, SES and ACP's own data | Outbound network traffic to non-AWS endpoints |
| `restricted-network` | Intended for private networking with controlled egress | ACP collects no egress evidence, so it never claims network non-bypass |

ACP compares each role's observed state (trust policy, boundary, policies, tags, unique ID) with the compiled desired
state. A removed boundary, an extra policy or a recreated role is **critical** and blocks new mediated actions for that
agent stage until reconciled. ACP repairs only roles it owns, through an explicit, audited apply.

### What ACP does not guarantee

- Stopping work already in flight or reversing an action already sent: suspension stops **new** controlled actions.
- Exactly-once delivery to external systems: ambiguous outcomes are recorded as `outcome_unknown` for an operator.
- That estimated model cost matches your AWS bill.
- Control over AWS administrators or unregistered workloads.
- Zero-downtime releases: mediated calls pause while a new production binding is verified.

ACP includes no agent runner, hosting, job queue for agent work, workflow builder, arbitrary code execution, arbitrary
HTTP tool, automatic discovery of agents, or multi-tenant SaaS.

## Compatibility

| Item | Supported | Tested |
|---|---|---|
| Node.js (build, CLI, local server) | `>=22.13` | 22.x on Linux |
| Lambda runtime | `nodejs24.x` | Synthesis only |
| AWS CDK | aws-cdk-lib 2.278.0, CLI 2.1149.0 | Synthesis only |
| AWS regions | Any commercial region with the services you use (and your chosen models, if you use the gateway) | Not yet on AWS |
| Agent runtimes | AWS Lambda (reference example); ECS and AgentCore recipes | Local harness; ECS and AgentCore unverified |
| SDK | `@acp/sdk-js` 0.1.0 with API `v1` | In-process API tests |
| Configuration | `schemaVersion: 1` for every document | Yes |
| Console browsers | Current Chromium, Firefox, Safari | Chromium |

Not yet verified on AWS: the full installation, IAM enforcement evidence, Bedrock calls and Cognito sign-in. The
interactive demo runs on AWS with synthetic data only.
