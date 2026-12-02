# @acp/sdk-js

TypeScript client for the Agent Control Plane **agent action plane** (`/agent/v1`). Requests are signed with
AWS Signature Version 4 (service `execute-api`) using the default AWS credential provider chain — the workload's
own IAM role. No static keys.

```ts
import { AgentControlPlaneClient } from '@acp/sdk-js';

const ac = new AgentControlPlaneClient({ endpoint: process.env.AGENT_CONTROL_ENDPOINT!, region: process.env.AWS_REGION! });
const run = await ac.startRun({ idempotencyKey: taskId });          // registers telemetry only; does not start anything
const out = await ac.invokeModel(run.id, { model: 'primary-model', messages, maxOutputTokens: 512, idempotencyKey: `${taskId}:model:1` });
const action = await ac.invokeTool(run.id, 'draft-email', { input, idempotencyKey: `${taskId}:draft:1` });
if (action.status === 'waiting_approval') { /* persist run.id + action.actionId, return, resume later */ }
await ac.completeRun(run.id, { technicalStatus: 'succeeded' });
```

Behaviour:

- Every mutating call requires an `idempotencyKey`; same key + different payload returns `409 idempotency_conflict`.
- Retries (bounded, jittered) only for errors the API marks `retryable` and only for idempotent requests.
  `outcome_unknown`, policy denials and budget refusals are never retried.
- Approval-gated tools return `{ status: 'waiting_approval', actionId, approvalId }` and never block.
  `waitForAction` is a short bounded poll; for human approvals persist `runId`/`actionId` and resume from a later
  invocation (see `examples/standalone-lambda-agent`).
- Errors: `PolicyDeniedError` (403 with reason code), `BudgetExceededError`, `OutcomeUnknownError`,
  `AcpApiError` (others), `AcpTransportError` (network/timeout). Error messages never include request content.
- Idempotent model replays return metadata only: model output is not persisted by ACP (`output: null`, `replayed: true`).

The SDK does not bypass permission or budget checks; removing it does not restore prohibited AWS access.
