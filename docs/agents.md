# Integrating agents

ACP never builds, deploys, schedules or runs agents. Your agent runs on your own compute and calls the ACP agent API,
usually through the SDK, signed with its own IAM role as workload identity. What ACP can enforce depends on the
enforcement profile and runtime; see [coverage levels](overview.md#coverage-levels).

Routing model calls through ACP's model gateway (currently Amazon Bedrock) lets ACP enforce model allowlists and
budgets before each call. It is optional: an agent can call its own models and report telemetry instead, at lower
coverage. An `iam-managed` workload role is denied direct Bedrock inference, so its Bedrock calls go through the
gateway.

## SDK

`@acp/sdk-js` (`packages/sdk-js`) is a thin SigV4-signed client for the agent API. It does not bypass policy or budget
checks, and removing it does not restore any access IAM denies. The package name is not final, and the SDK has not
yet been verified against a deployed AWS installation.

```ts
const ac = new AgentControlPlaneClient({
  endpoint: process.env.AGENT_CONTROL_ENDPOINT!,
  region: process.env.AWS_REGION!,
  // Default AWS credential provider chain; no static keys.
});
const run = await ac.startRun({ idempotencyKey: taskId });
try {
  const output = await ac.invokeModel(run.id, {
    model: 'primary-model', messages, maxOutputTokens: 512,
    idempotencyKey: `${taskId}:model:1`,
  });
  const action = await ac.invokeTool(run.id, 'draft-email', {
    input: validatedDraft(output), idempotencyKey: `${taskId}:draft:1`,
  });
  // For waiting approval, persist run/action ID and resume after polling.
  if (action.status === 'waiting_approval') return;
  await ac.completeRun(run.id, { technicalStatus: 'succeeded' });
} catch (e) {
  await ac.completeRun(run.id, { technicalStatus: 'failed' });
  throw e;
}
```

| Method | Path | Notes |
|---|---|---|
| POST | `/agent/v1/runs` | Registers a reported run; **does not start an agent**. Returns `runId`, `releaseId` and per-run limits |
| POST | `/agent/v1/runs/{id}/model` | Controlled, non-streaming text inference by catalogue alias |
| POST | `/agent/v1/runs/{id}/tools/{toolId}` | 200 executed, 202 `waiting_approval`, 403 denied with reason |
| GET | `/agent/v1/runs/{id}/actions/{actionId}` | Poll an action (for example after approval) |
| POST | `/agent/v1/runs/{id}/heartbeat` | Heartbeat plus up to 50 telemetry events (marked self-reported) |
| POST | `/agent/v1/runs/{id}/complete` | Technical (and optional functional) outcome |
| POST | `/agent/v1/runs/{id}/outcomes` | Separately identified business outcome (self-reported) |
| GET | `/agent/v1/config` | Models, tools and limits available to the bound agent and stage |

**Errors** use `{error: {code, message, requestId, retryable}}`. Policy denial is 403 with a stable reason code such
as `policy_denied`, `tool_not_granted`, `model_not_approved` or `sandbox_real_side_effect`; waiting for approval is
202, not a denial. Also: 401, 404, 409 (state or idempotency conflict), 422 (validation), 429 (budget, limits,
throttling), 502 (provider error or `outcome_unknown`), 503 (dependency unavailable; ACP fails closed). Unbound roles
get `unregistered_principal`.

**Idempotency.** Every mutating call takes an `idempotencyKey` (1–200 printable ASCII characters), scoped to agent,
stage, route and run. Same key and payload returns the recorded result; a different payload returns 409. Denials
replay identically; `outcome_unknown` is never retried by ACP. Model output is not stored, so a replayed model call
returns metadata only.

**Approvals.** Never hold a request open for a human. On `waiting_approval`, persist `runId`, `actionId` and your task
state, end the invocation, and later (from a schedule or queue in **your** stack) poll
`GET /agent/v1/runs/{runId}/actions/{actionId}`. Resume on `succeeded`; handle `rejected`, `expired`, `cancelled` and
`outcome_unknown` explicitly. Your agent owns checkpoints, retries, timeouts and resumption; ACP only reports state.

## AWS Lambda

The reference runtime, and the only one for which ACP creates workload roles and verifies deployments. Not yet
verified on live AWS.

1. Register the [Agent Card](configuration.md#agent-cards) with `runtime.service: lambda` and
   `accessProfile: iam-managed`.
2. Create one workload role per stage: `POST /api/v1/agents/{id}/permissions/apply` with
   `{stage: sandbox, mode: create}`, then `production` (`mode: adopt` adopts an existing role). Roles are
   `acp-<installation>-<agentId>-sbx|prod` under `/acp/<installation>/workloads/`, trust only `lambda.amazonaws.com`
   (with `aws:SourceAccount`) and carry the workload permissions boundary. They allow only the ACP agent API, the
   function's own log groups (`/aws/lambda/<agentId>-<stage>*`) and read-only grants from the agent's
   `permissions.md`; direct Bedrock inference (including streaming, async and batch), SES, IAM, role assumption and
   ACP's tables are explicitly denied (see [permissions](configuration.md#permissions)).
3. Deploy the functions **yourself**, named `<agentId>-sbx…` / `<agentId>-prod…` so the log permissions match, with
   the role imported as immutable in your CDK (see
   [`infra/stack.ts`](../examples/standalone-lambda-agent/infra/stack.ts)). The deployer needs `iam:PassRole` for that
   role only.
4. Set `AGENT_CONTROL_ENDPOINT` to the agent API URL; the SDK uses the default credential chain.
5. Publish immutable versions behind a controlled alias and submit the published version (never `$LATEST`) as
   evidence. ACP calls `GetFunction` and checks `CodeSha256` against the approved digest and the execution role
   against the bound role before activation.
6. Restrict `lambda:UpdateFunctionCode`, `UpdateAlias` and `iam:PassRole` on production to the production deployer.

The denies live in IAM, not the client. The `iam-managed` profile does **not** prevent network egress to non-AWS
endpoints.

## Amazon ECS

Recipe only; not tested on AWS. Tasks call ACP with the SDK using their task role.

- Bind a dedicated task role per stage as the workload role: `POST /api/v1/agents/{id}/bindings` with
  `kind: workload` (adopt). Attach the ACP workload permissions boundary and grant no Bedrock inference.
- ACP emits Lambda trust policies only, so a role trusting `ecs-tasks.amazonaws.com` shows a trust-policy drift
  finding and coverage stays **integrated**, not **managed**. Review its trust yourself.
- Release verification is Lambda-only; ECS release linkage shows as unverified. Use immutable image digests in task
  definitions and record them as the release `artifactDigest`.
- Restrict your deployer's `iam:PassRole` for `ecs.amazonaws.com`/`ecs-tasks.amazonaws.com` to the bound role.

## Amazon Bedrock AgentCore

Recipe only; not tested against AgentCore. AgentCore Runtime, Gateway, Identity, Memory and Observability are not
dependencies of ACP and are not installed by it. To govern an agent you already host on AgentCore Runtime:

1. Register it with `runtime.service: agentcore` and `accessProfile: registered`, or `iam-managed` if you can give it
   a dedicated, ACP-verified execution role.
2. Adopt the runtime's execution role (`bindings`, `kind: workload`). Its trust must name the AgentCore service
   principal for your region, so expect trust-policy drift findings.
3. Route model and tool calls through the SDK and do not grant `bedrock:InvokeModel`; the ACP boundary denies
   `bedrock:*` and `bedrock-agentcore:*`. Review the runtime's own permissions separately.
4. Optionally send AgentCore observability data as scoped `heartbeat` step events (marked self-reported).

Release linkage shows as unverified and coverage as **integrated**, not **managed**.

## Release pipeline

ACP does not build, deploy, test or roll back your code; [releases](operations.md#releases) covers the approval side.
Any pipeline that can sign AWS requests can take part with a deployer role bound per stage
(`POST /api/v1/agents/{id}/bindings` with `{kind: deployer, stage, roleArn}`). Deployment identities cannot invoke
models or approve their own releases.

| Step | Who | API |
|---|---|---|
| Build immutable artifact, compute SHA-256 | Your pipeline | — |
| Register candidate version (`artifactDigest`, `sourceCommit`) | Human or owner automation | `POST /api/v1/agents/{id}/versions` |
| Record a test request and get the sandbox manifest | Agent owner | `POST /api/v1/agents/{id}/versions/{v}/test` |
| Deploy to sandbox, run evaluations | Your pipeline (sandbox deployer) | `POST /deploy/v1/agents/{id}/releases/{v}/evaluations` |
| Submit for review | Agent owner | `POST /api/v1/agents/{id}/versions/{v}/submit` |
| Independent review | CTO or delegated approver | `POST /api/v1/agents/{id}/versions/{v}/approve` |
| Retrieve approved manifest; verify digest | Your pipeline (production deployer) | `GET /deploy/v1/agents/{id}/releases/{v}/manifest` |
| Deploy, publish version | Your pipeline | — |
| Submit deployment evidence | Your pipeline (production deployer) | `POST /deploy/v1/agents/{id}/releases/{v}/evidence` |
| Activate | Human with `releases.activate` | `POST /api/v1/agents/{id}/versions/{v}/activate` |

- A failed or missing evaluation blocks submission. The manifest returns 409 until approval, so you cannot deploy
  first and seek approval later.
- Re-fetch the manifest just before deploying; abort if approval was withdrawn or the manifest hash changed; never
  deploy an artifact whose digest differs from it.
- Rollback authorises a previously approved digest (`…/versions/{v}/rollback`); your pipeline redeploys it and submits
  fresh evidence.

### GitHub Actions

[`examples/github-actions`](../examples/github-actions/README.md) has sandbox and production workflow templates, a
deploy helper using `AgentControlPlaneDeployClient` and a CDK stack for OIDC deployer roles. Not verified against live
AWS or GitHub. The pattern: GitHub OIDC, never long-lived AWS keys; one deployer role per stage trusted only for your
repository, ref and environment (`token.actions.githubusercontent.com:sub` = `repo:ORG/REPO:environment:production`)
with `iam:PassRole` limited to that stage's workload role; a protected production environment with required reviewers
in addition to ACP approval. Its README covers action pinning and the CDK bootstrap caveat.

## Examples

Separate applications, never installed with ACP, and not run against live AWS.

| Example | Shows |
|---|---|
| [`standalone-lambda-agent`](../examples/standalone-lambda-agent/README.md) | Lambda agent with its own CDK app: full release flow, durable approval resume, teardown, a known resume-state write limitation |
| [`external-sdk-agent`](../examples/external-sdk-agent/README.md) | Minimal agent for checking a workload binding |
| [`agentcore-integration`](../examples/agentcore-integration/README.md) | AgentCore recipe (unverified) |
| [`github-actions`](../examples/github-actions/README.md) | OIDC deployer roles and workflow templates |
