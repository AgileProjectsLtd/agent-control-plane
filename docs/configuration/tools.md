# Tool catalogue

Tools use **fixed adapter types** with typed input schemas. There is no arbitrary HTTP fetch tool and no uploaded
tool code.

| Adapter | Default capability | Side effect |
|---|---|---|
| `fixture-read` | `read_only` | None: synthetic fixtures (for example `invoices`) |
| `draft-outbox` | `draft_write` | Stores a draft inside ACP; nothing is delivered |
| `simulated-email` | `external_email` | Records the approved message; never sends |
| `ses-email` | `external_email` | **Real** email through Amazon SES; production only; approval required |

A tool's `capability` may be classified **more** restrictively than its adapter (for example `record-write` uses the
draft adapter but is classified `system_of_record_write`, which the baseline denies). It can never be less
restrictive.

## Fields

`id`, `name`, `adapter`, `adapterVersion`, `capability`, `inputSchemaRef` (one of `fixture-read-input`,
`draft-input`, `email-input`, `record-write-input`), `allowedResourceIds` (fixture IDs or recipient addresses /
`@domain` entries), `timeoutMs`, `risk`, `stages`, `enabled`, `idempotent`, optional `fixtureSet`, `sender`,
`secretArn` and `approval` (`approverRole`, `ttlSeconds`, `allowAgentOwnerApproval`).

Validation rules include: `ses-email` cannot be available in sandbox and needs a fixed `sender`, a recipient
allowlist and an approval configuration; tools with connector secrets cannot be available in sandbox;
`fixture-read` needs a `fixtureSet`.

## Request flow

`POST /agent/v1/runs/{runId}/tools/{toolId}` with `{input, idempotencyKey}`:

- input is validated against the fixed schema (422 on failure) and resource allowlists;
- the tool must be granted in the pinned Agent Card and available in the stage;
- policy decides `allow` (executed, 200), `deny` (403 with a reason code) or `require_approval`
  (202 with `actionId`, `approvalId` and a status URL);
- an unknown tool returns `unsupported_tool`; ACP never simulates success for unsupported tools.

To enable real email: add a `ses-email` tool, set `sesEnabled: true` in `deployment.md`, verify the SES identity
and grant the tool to the agent. Because SES does not provide a general idempotency guarantee, an ambiguous send is
recorded as `outcome_unknown` and is never retried automatically.
