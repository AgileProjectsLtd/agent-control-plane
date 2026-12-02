---
kind: ToolCatalogue
schemaVersion: 1
tools:
  - id: fixture-invoices
    name: Synthetic invoice fixtures (read only)
    adapter: fixture-read
    adapterVersion: 1
    capability: read_only
    inputSchemaRef: fixture-read-input
    fixtureSet: invoices
    allowedResourceIds: [inv-1001, inv-1002, inv-1003]
    timeoutMs: 2000
    risk: low
    stages: [sandbox, production]
    enabled: true
    idempotent: true
  - id: draft-email
    name: Draft email to outbox (no delivery)
    adapter: draft-outbox
    adapterVersion: 1
    capability: draft_write
    inputSchemaRef: draft-input
    timeoutMs: 2000
    risk: low
    stages: [sandbox, production]
    enabled: true
    idempotent: true
  - id: simulated-email
    name: Simulated outbound email (approval required, never delivered)
    adapter: simulated-email
    adapterVersion: 1
    capability: external_email
    inputSchemaRef: email-input
    timeoutMs: 2000
    risk: medium
    stages: [sandbox, production]
    enabled: true
    idempotent: true
    approval:
      approverRole: approver
      ttlSeconds: 86400
      allowAgentOwnerApproval: false
  - id: record-write
    name: System of record write (denied by the enterprise baseline)
    adapter: draft-outbox
    adapterVersion: 1
    capability: system_of_record_write
    inputSchemaRef: record-write-input
    timeoutMs: 2000
    risk: high
    stages: [sandbox, production]
    enabled: true
    idempotent: false
---
# Tools

Tools use **fixed adapter types**. There is no arbitrary HTTP fetch tool and no arbitrary tool code.

| Adapter | Capability | Side effect |
|---|---|---|
| `fixture-read` | read_only | none – synthetic fixtures |
| `draft-outbox` | draft_write | stores a draft inside ACP only |
| `simulated-email` | external_email | none – records the approved message, never delivers |
| `ses-email` | external_email | **real** email via Amazon SES; production only, approval required |

A tool's capability classification may be *more* restrictive than its adapter (for example `record-write` above is
classified `system_of_record_write` so the baseline denies it), never less restrictive.

To enable real email add a `ses-email` tool with a verified `sender`, an `allowedResourceIds` recipient allowlist
and `approval`, set `sesEnabled: true` in `deployment.md`, and verify the SES identity in your account.
