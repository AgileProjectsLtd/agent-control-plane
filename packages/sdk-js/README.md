# @acp/sdk-js

TypeScript client for the Agent Control Plane **agent action plane** (`/agent/v1`). Requests are signed with
AWS Signature Version 4 (service `execute-api`) using the default AWS credential provider chain — the workload's
own IAM role. No static keys.

```ts
import { AgentControlPlaneClient } from '@acp/sdk-js';

const ac = new AgentControlPlaneClient({ endpoint: process.env.AGENT_CONTROL_ENDPOINT!, region: process.env.AWS_REGION! });
const run = await ac.startRun({ idempotencyKey: taskId });          // registers telemetry only; does not start anything
const action = await ac.invokeTool(run.id, 'draft-email', { input, idempotencyKey: `${taskId}:draft:1` });
if (action.status === 'waiting_approval') { /* persist run.id + action.actionId, return, resume later */ }
await ac.completeRun(run.id, { technicalStatus: 'succeeded' });
```

## Model calls: permit, call Bedrock yourself, report usage

ACP never calls models. Before each model call the agent asks ACP for a **permit** (policy, model grant and
budget are checked and the worst-case cost is reserved), then calls Amazon Bedrock **with its own workload
role** — which IAM allows to invoke only the models approved for it — and reports the actual usage. The SDK has
no dependency on any Bedrock package; use `@aws-sdk/client-bedrock-runtime` in your agent:

```ts
import { BedrockRuntimeClient, ConverseCommand } from '@aws-sdk/client-bedrock-runtime';

const bedrock = new BedrockRuntimeClient({});
const { result, usage } = await ac.withModelPermit(
  run.id,
  { model: 'primary-model', maxInputTokens: 4_000, maxOutputTokens: 512, idempotencyKey: `${taskId}:model:1` },
  async (permit) => {
    const started = Date.now();
    const out = await bedrock.send(new ConverseCommand({
      modelId: permit.invokeModelId,               // the approved model / inference profile ARN
      requestMetadata: permit.requestMetadata,     // lets ACP match the call in Bedrock invocation logs
      inferenceConfig: { maxTokens: permit.maxOutputTokens },
      messages,
    }));
    return {
      result: out.output?.message,
      usage: {
        inputTokens: out.usage?.inputTokens ?? 0,
        outputTokens: out.usage?.outputTokens ?? 0,
        cacheReadTokens: out.usage?.cacheReadInputTokens,
        cacheWriteTokens: out.usage?.cacheWriteInputTokens,
        latencyMs: out.metrics?.latencyMs ?? Date.now() - started,
        providerRequestId: out.$metadata.requestId,
      },
    };
  },
);
```

`withModelPermit` requests the permit, runs your call, reports `succeeded` with the returned usage and returns
`{ permit, result, usage }`; if your call throws it reports `failed` and rethrows. The lower-level
`requestModelPermit(runId, input)` and `reportModelUsage(runId, permitId, { status, ...usage })` are also
available (`status: 'not_called'` releases the reservation when you decide not to call the model).

- One permit covers exactly one call. Stay within `maxInputTokens` / `maxOutputTokens`: reporting (or Bedrock
  logging) more than the permit allowed trips the agent's model circuit breaker and suspends its model access.
- Permits that are never reported are charged at the full reserved amount after 15 minutes.
- Always pass `requestMetadata` unchanged; ACP reconciles reported usage against Bedrock invocation logs.
- Denials throw `PolicyDeniedError` (e.g. `model_not_granted`, `model_access_suspended`) or
  `BudgetExceededError` (429 `budget_exceeded`).

## Behaviour

- Every call that creates a run or action (`startRun`, `requestModelPermit`, `invokeTool`) requires an `idempotencyKey`; same key + different payload returns `409 idempotency_conflict`.
- Retries (bounded, jittered) only for errors the API marks `retryable` and only for idempotent requests.
  `outcome_unknown`, policy denials and budget refusals are never retried.
- Approval-gated tools return `{ status: 'waiting_approval', actionId, approvalId }` and never block.
  `waitForAction` is a short bounded poll; for human approvals persist `runId`/`actionId` and resume from a later
  invocation (see `examples/standalone-lambda-agent`).
- Errors: `PolicyDeniedError` (403 with reason code), `BudgetExceededError`, `OutcomeUnknownError`,
  `AcpApiError` (others), `AcpTransportError` (network/timeout). Error messages never include request content.
- Repeating `requestModelPermit` with the same idempotency key replays the same permit (`replayed: true`);
  repeating `reportModelUsage` returns `already_settled`.

The SDK does not bypass permission or budget checks; removing it does not restore prohibited AWS access.
