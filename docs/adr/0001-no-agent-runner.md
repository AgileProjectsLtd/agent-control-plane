# ADR 0001 — ACP controls agents; it never runs agents

**Status:** Accepted (normative, spec §0 and §21)

## Decision
Agent Control Plane contains no agent runner, job scheduler for agent work, workflow interpreter, arbitrary code
execution or agent hosting. Gateway Lambdas execute individual authorised model and tool requests only. Queues and
schedules exist only for ACP-owned control transactions: approval dispatch, telemetry ingestion, aggregation, expiry and
IAM reconciliation.

## Consequences
- `POST /agent/v1/runs` registers telemetry; it does not start anything. The console has no "run" button.
- Sandbox evaluation cases are executed by the customer's external pipeline and submitted as evidence.
- Release deployment and rollback are performed by external CI/CD; ACP verifies and authorises.
- The reference Invoice Review agent is a separate CDK application (`examples/standalone-lambda-agent`).
- CDK assertions check that the ACP stacks contain no ECS, Batch, Step Functions or CodeBuild resources and that no ACP
  role can create Lambda functions for agents (acceptance A31).
