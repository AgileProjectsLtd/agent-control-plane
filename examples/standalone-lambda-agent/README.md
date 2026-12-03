# Invoice Review Agent — independently deployed reference agent

> **This example is never installed with Agent Control Plane.** It is a separate application with its own
> CDK app, its own state table and its own pipeline. Agent Control Plane (ACP) controls it — registry,
> identity, policy, budgets, approvals, release governance — but never builds, deploys, schedules or runs it.

The agent reads a **synthetic** invoice fixture through the ACP tool gateway, gets a structured exception
summary from a model, validates that output as untrusted input, drafts an email (no delivery), and
requests a **simulated** outbound email, which waits for human approval. It persists `runId`/`actionId` in its
own table and a scheduled resume function completes the run once the approval is decided — it never holds a
request open waiting for a human.

| Path | Purpose |
|---|---|
| `src/agent.ts` | Application logic (`reviewInvoice`, `resumePending`) against the SDK interface |
| `src/model.ts` | The agent's own model call: Amazon Bedrock Converse (default) and a stand-in for ACP's synthetic `demo-model` |
| `src/handler.ts` | Lambda entry points `handler` (task), `resume` (schedule) and `ask` (fleet mode) |
| `src/ask.ts` | Fleet-mode logic (`runAsk`): short permitted model calls for the fleet test |
| `src/state-dynamodb.ts` | Resume state in the agent's own DynamoDB table |
| `scripts/build.ts` | esbuild bundle → deterministic zip → SHA-256 digest |
| `infra/` | Separate CDK app: one stack per stage, imported ACP workload role, published version + `live` alias. `fleet-app.ts` / `fleet-stack.ts`: the fleet test stack |

## Model calls

ACP never calls the model. The workload role that ACP creates for this agent may invoke **only the Bedrock
models approved for it** (`bedrock:InvokeModel` / `InvokeModelWithResponseStream` on those model and inference-profile ARNs only), and
every call additionally needs an ACP **permit** and a **usage report**. `reviewInvoice` uses the SDK's
`withModelPermit`:

1. `requestModelPermit` — ACP checks policy, the model grant and the budget and reserves the worst-case cost
   (`maxInputTokens` / `maxOutputTokens`). Denials come back as `PolicyDeniedError` / `BudgetExceededError`.
2. The agent calls Bedrock itself (`ConverseCommand` with `modelId: permit.invokeModelId`,
   `requestMetadata: permit.requestMetadata`, `inferenceConfig.maxTokens: permit.maxOutputTokens`).
   `requestMetadata` lets ACP match the call in Bedrock invocation logs.
3. `reportModelUsage` with the token counts Bedrock returned (`failed` if the call threw).

The agent refuses prompts that could exceed the permit's input limit (`MAX_INPUT_TOKENS`, default 8000):
using more tokens than a permit allows trips ACP's model circuit breaker, and permits that are never reported
are charged at the full reserved amount after 15 minutes. With the default `ACP_MODEL=demo-model` (ACP demo
inference mode only) the permit is marked synthetic and `src/model.ts` returns a labelled synthetic reply
instead of calling Bedrock. The Bedrock runtime client is bundled at the pinned version so `requestMetadata`
is always sent.

## Governed flow

Prerequisites: an ACP installation (`pnpm ac install …`), its `ApiUrl` output, and the Agent Card registered
(Console → Agents → Register, using `config/defaults/agent-card-template.md` with real owner user IDs).

1. **Provision workload roles** (ACP console → Agent → Permissions → Apply, or
   `POST /api/v1/agents/invoice-review/permissions/apply {stage:"sandbox", mode:"create"}` and again for
   `production`). ACP's IAM controller creates `acp-<name>-invoice-review-sbx` / `-prod` under
   `/acp/<name>/workloads/` with the workload boundary. Bind your CI deployer roles per stage
   (`POST …/bindings {kind:"deployer", stage, roleArn}`), see [`examples/github-actions`](../github-actions).
2. **Build** the immutable artifact:
   ```bash
   cd examples/standalone-lambda-agent && pnpm build   # prints artifactDigest (hex) and CodeSha256 (base64)
   ```
3. **Register the candidate** with that digest and the source commit:
   `POST /api/v1/agents/invoice-review/versions {version:"1.0.0", artifactDigest, sourceCommit}`.
4. **Request a sandbox test** (`POST …/versions/1.0.0/test`). This records the request, points the sandbox
   binding at this version and returns the manifest for *your* pipeline. Nothing is executed by ACP.
5. **Deploy to sandbox with your own pipeline/identity:**
   ```bash
   pnpm cdk deploy InvoiceReviewSandbox -c stage=sandbox \
     -c workloadRoleArn=arn:aws:iam::<acct>:role/acp/<name>/workloads/acp-<name>-invoice-review-sbx \
     -c acpEndpoint=<ApiUrl>
   ```
   Invoke `invoice-review-sbx` with `{"taskId":"t-001","invoiceId":"inv-1001"}`; approve the simulated email
   in ACP → Approvals; the resume function completes the run within ~5 minutes.
6. **Submit evaluation evidence** for the cases in `config/defaults/evaluation-template.md` with the sandbox
   deployer identity: `POST /deploy/v1/agents/invoice-review/releases/1.0.0/evaluations`.
   A failed or missing evaluation prevents submission.
7. **Submit** (`…/submit`) and have an **independent reviewer** approve (`…/approve`) — not the submitter or
   an agent owner.
8. **Production deploy** with the production deployer identity: fetch
   `GET /deploy/v1/agents/invoice-review/releases/1.0.0/manifest`, verify the artifact digest equals your
   built zip, then deploy `InvoiceReviewProduction` (same command with `stage=production` and the `-prod` role).
9. **Submit deployment evidence** (`POST …/releases/1.0.0/evidence` with the `FunctionArn`, published
   `FunctionVersion` and `CodeSha256` stack outputs). ACP independently calls Lambda `GetFunction` on that
   version and checks code hash and execution role.
10. **Activate** (`…/activate`) once evidence is verified. Only then do production gateway calls succeed.
11. **Rollback** is an authorisation of a previously approved digest (`…/rollback`) followed by your
    pipeline redeploying that artifact and submitting fresh evidence. ACP never rolls code back itself.

## Fleet mode (ask)

The same zip has a third entry point, `index.ask`, used by the fleet test to put small, realistic traffic on
many agents at once. Each invocation is one ACP run: `startRun` (idempotency key `runKey` or the Lambda request
ID), then 1-3 calls (`callsPerRun`, clamped, default 1). Each call asks one short, benign question (chosen
deterministically from a fixed list in `src/ask.ts`) through `withModelPermit` and Bedrock Converse
(`ACP_MODEL`, `MAX_INPUT_TOKENS` default 1000, `MAX_OUTPUT_TOKENS` default 200; the local stand-in when the
permit is synthetic). Any ACP error (policy denial, budget, other API error) stops the run; the run is then
completed as `failed`.

Event: `{"notAfter": "<ISO time>", "callsPerRun": 2, "runKey": "optional"}`. **Deadline:** no run and no model
call is started at or after `notAfter`; a missing or invalid `notAfter` counts as passed. The stack sets the
`live` alias to drop async events older than 2 minutes and never retry them, so nothing runs late.

One JSON line per event on stdout (error codes or names only, never message bodies or prompts):

```json
{"fleet":"call","agentId":"…","runId":"…","permitId":"…","providerRequestId":"…","status":"succeeded|failed|denied","reason":"budget_exceeded","inputTokens":42,"outputTokens":80,"latencyMs":900,"question":"…","answerPreview":"first 160 characters","at":"…"}
{"fleet":"run","agentId":"…","runId":"…","status":"completed|failed","calls":2,"at":"…"}
{"fleet":"skipped","agentId":"…","reason":"past_deadline","at":"…"}
```

`infra/fleet-stack.ts` deploys one `<agentId>-prod` function per test agent (handler `index.ask`, the agent's
imported ACP workload role, log group `/aws/lambda/<agentId>-prod`, `live` alias), an EventBridge Scheduler
schedule group `acp-<installation>-fleet` and a scheduler role that may invoke only those aliases. The schedules
are created by the driver. `pnpm fleet` (repository root) builds the zip, deploys this stack and drives it.
Live AWS use of fleet mode has **not** been verified.

## Teardown

```bash
pnpm cdk destroy InvoiceReviewProduction -c stage=production -c workloadRoleArn=… -c acpEndpoint=…
pnpm cdk destroy InvoiceReviewSandbox -c stage=sandbox -c workloadRoleArn=… -c acpEndpoint=…
```
Then revoke bindings / retire the agent in ACP. The workload roles belong to ACP's IAM controller.

## Known limitation: resume-state writes

The ACP-compiled workload policy and permissions boundary allow only the ACP agent API, invocation of the
approved Bedrock models, the function's own logs and *read-only* direct grants (`s3-read`, `dynamodb-read`, `sqs-consume`). Writing this agent's own resume-state
table therefore **requires a write grant that the capability vocabulary does not yet include**. Until it does,
either run without durable state (approvals then resolve but the run stays `running` until marked stale), or use
an adopted customer-owned role that adds scoped `dynamodb:GetItem/PutItem/Query` on this table only — ACP's drift
check will report the extra policy.

## Testing

`pnpm vitest run examples/standalone-lambda-agent` exercises the agent logic with a fake SDK client and a fake
model function, the deterministic zip, and CDK synthesis assertions (`test/fleet.test.ts` covers fleet mode). Live AWS deployment of this example has **not** been run.
