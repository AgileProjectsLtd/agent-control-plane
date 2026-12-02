# Architecture overview

Agent Control Plane (ACP) is a self-hosted management and enforcement layer for AI agents that you install in your own
AWS account. **ACP controls agents; it never runs agents.** Agent code, prompts, scheduling, orchestration, memory,
retries and workflow state all live in independently deployed workloads that you build and operate. ACP registers
those workloads, decides whether each controlled request is allowed, executes individual authorised model and tool
requests, records what happened and reports on cost and value.

## Two planes

| Plane | Who calls it | Authentication | Purpose |
|---|---|---|---|
| Human control plane (`/api/v1`) | People using the console or CLI | Amazon Cognito access token (JWT), validated by API Gateway and re-checked in the application | Registry, Agent Cards, configuration, releases, approvals, dashboards, audit |
| Machine action plane (`/agent/v1`) | Registered agent workloads | AWS Signature Version 4 (IAM) | Run registration, controlled model inference, controlled tool requests, telemetry |
| Deployment API (`/deploy/v1`) | Your CI/CD deployment identities | AWS Signature Version 4 (IAM) | Fetch approved release manifests, submit evaluation and deployment evidence |

Human tokens never grant model or tool invocation, and workload credentials never grant human administration APIs.
The route table in `packages/contracts/src/routes.ts` is the single source for the OpenAPI document
(`packages/contracts/openapi.json`), the API Gateway routes and the application router.

## Components

```mermaid
flowchart TB
  subgraph Customer[Your AWS account and region]
    UI[CloudFront + private S3 console] --> API[API Gateway: human API, JWT]
    UI --> Auth[Cognito user pool]
    API --> Control[Control API Lambdas]
    GW[API Gateway: agent API, AWS_IAM] --> Identity[Resolve registered role binding]
    Identity --> Policy[Deterministic policy and budget checks]
    Policy --> Model[Model gateway: Bedrock Converse]
    Policy --> Tool[Tool gateway: fixed adapters]
    Tool --> Approval[Approvals + outbox queue]
    Control --> DB[(DynamoDB tables)]
    Policy --> DB
    Control --> Config[(S3 immutable Markdown revisions)]
    Control --> IAMC[Scoped IAM controller]
    DB --> Agg[Scheduled aggregation]
  end
  subgraph External[Your independently deployed agent stacks]
    Sandbox[Sandbox workload] --> SDK[ACP SDK / SigV4]
    Production[Production workload] --> SDK
    Pipeline[Your CI/CD] --> Production
  end
  SDK --> GW
  Pipeline --> API
```

| Component | Location in repository | Responsibility |
|---|---|---|
| Contracts | `packages/contracts` | Closed vocabularies, JSON Schemas for every Markdown document, API types, route table, deployment naming |
| Configuration | `packages/config` | Safe Markdown/YAML parsing, canonical hashing, schema and referential validation |
| Policy | `packages/policy` | Pure deterministic evaluator; no I/O, no expressions, no regular expressions on inputs |
| Metrics | `packages/metrics` | Metric dictionary formulas, rollups, CSV export with formula-injection protection |
| IAM policy compiler | `packages/iam-policy-compiler` | Compiles typed capability grants into IAM documents; drift detection |
| Core services | `packages/core` | Registry, releases, runs, gateway decisions, approvals, budgets, audit, reporting |
| AWS adapters | `packages/aws-adapters` | DynamoDB, S3, Bedrock, IAM, Lambda, Cognito, SES and SQS implementations of the core ports |
| Lambda services | `services/*` | Thin handlers per function, each with its own IAM role |
| Infrastructure | `infra/cdk` | `foundation`, `application` and `console` stacks |
| Console | `apps/console` | Authenticated React single-page application |
| Project website | not in this repository | The project's marketing site (agentcontrolplane.app) is maintained and hosted separately by the maintainers; it renders a pinned version of these docs. Installations never depend on it. |

## Request decision order

For every controlled model or tool request the action plane performs, in order:

1. Resolve the authenticated workload from the API Gateway IAM context (never from caller-supplied headers or body).
2. Map the exact IAM role to a registered **binding** (agent and stage); reject unknown, revoked, unverified or
   recreated roles.
3. Load the run and check it belongs to that agent and stage and is still running.
4. Check suspension and retirement, and critical IAM drift.
5. Resolve the eligible release for the stage and the Agent Card revision pinned to it.
6. Read the active configuration manifest from authoritative storage (strongly consistent) and resolve documents by
   immutable hash.
7. Derive trusted attributes (model metadata, tool capability, stage, side-effect class) in server code.
8. Check the agent's grant (the model or tool must be listed in the pinned Agent Card).
9. Evaluate platform invariants, then layered policy (deny > require approval > allow; default deny).
10. Reserve the worst-case cost against organisation and agent-stage budgets (model calls).
11. Audit the decision, then execute, or create an approval request.
12. Record the outcome and usage; settle or release the budget reservation.

No model is ever asked to make an authorisation decision.

## Trust boundaries

- **Separate identities.** Model gateway and tool gateway Lambdas use different roles. Only the model gateway holds
  Bedrock inference permission; only the tool gateway holds approved connector credentials. The control API reads
  model metadata for preflight but has no inference permission.
- **Agents are external.** Sandbox and production agent code executes outside ACP under its own workload role per
  stage. Sandbox is a governance stage, not a hostile-code isolation boundary.
- **Registration is not enforcement.** Enforcement comes from scoped IAM (explicit denies for direct inference,
  escalation and ACP internals) plus routing mediated operations through the gateway. See
  [Coverage and limits](coverage-and-limits.md).
- **Configuration is data.** Executable policy comes only from schema-validated front matter. Markdown bodies are
  rationale; they are never interpreted by a model or executed.

## Storage

Eight DynamoDB tables separate retention and IAM boundaries: `registry`, `config`, `runs`, `approvals`, `ledger`,
`audit`, `aggregates` and `outbox` (physical names `acp-<installation>-<table>`). Configuration revisions are
immutable objects in a private, versioned S3 bucket, referenced by a single conditionally updated manifest pointer.
Authoritative reads use strongly consistent base-table reads; global secondary indexes are only used for listing
and reporting, never for enforcement.

## What ACP does not include

There is no agent runner, agent hosting, agent execution queue, workflow builder, arbitrary code execution, arbitrary
HTTP tool, automatic discovery of agents in an account, or multi-tenant SaaS. SQS queues exist only for ACP's own
approval dispatch and telemetry processing.
