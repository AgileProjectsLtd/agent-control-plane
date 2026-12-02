# Invoice Review Agent — independently deployed reference agent

> **This example is never installed with Agent Control Plane.** It is a separate application with its own
> CDK app, its own state table and its own pipeline. Agent Control Plane (ACP) controls it — registry,
> identity, policy, budgets, approvals, release governance — but never builds, deploys, schedules or runs it.

The agent reads a **synthetic** invoice fixture through the ACP tool gateway, asks the ACP model gateway for a
structured exception summary, validates that output as untrusted input, drafts an email (no delivery), and
requests a **simulated** outbound email, which waits for human approval. It persists `runId`/`actionId` in its
own table and a scheduled resume function completes the run once the approval is decided — it never holds a
request open waiting for a human.

| Path | Purpose |
|---|---|
| `src/agent.ts` | Application logic (`reviewInvoice`, `resumePending`) against the SDK interface |
| `src/handler.ts` | Lambda entry points `handler` (task) and `resume` (schedule) |
| `src/state-dynamodb.ts` | Resume state in the agent's own DynamoDB table |
| `scripts/build.ts` | esbuild bundle → deterministic zip → SHA-256 digest |
| `infra/` | Separate CDK app: one stack per stage, imported ACP workload role, published version + `live` alias |

## Governed flow

Prerequisites: an ACP installation (`pnpm ac install …`), its `ApiUrl` output, and the Agent Card registered
(Console → Agents → Register, using `config/defaults/agent-card-template.md` with real owner user IDs).

1. **Provision workload roles** (ACP console → Agent → Permissions → Apply, or
   `POST /api/v1/agents/invoice-review/permissions/apply {stage:"sandbox", mode:"create"}` and again for
   `production`). ACP's IAM controller creates `acp-<name>-invoice-review-sbx` / `-prod` under
   `/acp/<name>/workloads/` with the workload boundary. Bind your CI deployer roles per stage
   (`POST …/bindings {kind:"deployer", stage, roleArn}`), see `integrations/github-actions`.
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

## Teardown

```bash
pnpm cdk destroy InvoiceReviewProduction -c stage=production -c workloadRoleArn=… -c acpEndpoint=…
pnpm cdk destroy InvoiceReviewSandbox -c stage=sandbox -c workloadRoleArn=… -c acpEndpoint=…
```
Then revoke bindings / retire the agent in ACP. The workload roles belong to ACP's IAM controller.

## Known V1 limitation: resume-state writes

The ACP-compiled workload policy and permissions boundary allow only the ACP agent API, the function's own logs
and *read-only* direct grants (`s3-read`, `dynamodb-read`, `sqs-consume`). Writing this agent's own resume-state
table therefore **requires a write grant that the V1 capability vocabulary does not yet include**. Until it does,
either run without durable state (approvals then resolve but the run stays `running` until marked stale), or use
an adopted customer-owned role that adds scoped `dynamodb:GetItem/PutItem/Query` on this table only — ACP's drift
check will report the extra policy. This is recorded in `IMPLEMENTATION_STATUS.md`.

## Testing

`pnpm vitest run examples/standalone-lambda-agent` exercises the agent logic with a fake SDK client, the
deterministic zip, and a CDK synthesis assertion. Live AWS deployment of this example has **not** been run.
