# TypeScript SDK

The SDK (`packages/sdk-js`) is a thin SigV4-signed client for the agent action plane. It does not bypass policy or
budget checks; every call is authorised by ACP.

> Status: the SDK targets the interface below; it has **not yet been verified against a deployed AWS
> installation**. Package name and namespace are not final.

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

## Endpoints used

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

## Errors

Errors use `{error: {code, message, requestId, retryable}}`. Policy denial is **403** with a stable reason code such
as `policy_denied`, `tool_not_granted`, `model_not_approved` or `sandbox_real_side_effect`; waiting for approval is
**202**, not a denial. Other statuses: 401, 404, 409 (state or idempotency conflict), 422 (validation), 429 (budget,
limits, throttling), 502 (provider error or `outcome_unknown`), 503 (dependency unavailable; ACP fails closed).

## Idempotency

Every mutating call takes an `idempotencyKey` (1–200 printable ASCII characters). Keys are scoped to the
authenticated agent, stage, route and run. Repeating a call with the same key and payload returns the recorded
result; a different payload returns 409. Denials are replayed identically. An `outcome_unknown` result is never
retried by ACP.

## Durable approval resume

Do not hold an HTTP request open waiting for a human. When a tool returns `waiting_approval`:

1. Persist `runId`, `actionId` and your own task state in your workload's storage.
2. End the invocation.
3. Later (on a schedule or queue in **your** stack) call `GET /agent/v1/runs/{runId}/actions/{actionId}`.
4. Resume when the status is `succeeded`; handle `rejected`, `expired`, `cancelled` and `outcome_unknown`
   explicitly.

The external agent owns checkpoints, retries, timeouts and resumption. ACP only reports state.
