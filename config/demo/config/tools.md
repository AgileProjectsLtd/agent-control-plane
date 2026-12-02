---
kind: ToolCatalogue
schemaVersion: 1
tools:
  - id: crm-read
    name: "CRM read (synthetic)"
    adapter: synthetic-read
    adapterVersion: 1
    capability: read_only
    inputSchemaRef: synthetic-record-input
    timeoutMs: 2000
    risk: low
    stages: [sandbox, production]
    enabled: true
    idempotent: true
  - id: crm-write
    name: "CRM write (synthetic)"
    adapter: synthetic-write
    adapterVersion: 1
    capability: system_of_record_write
    inputSchemaRef: synthetic-record-input
    timeoutMs: 2000
    risk: medium
    stages: [sandbox, production]
    enabled: true
    idempotent: false
  - id: erp-read
    name: "ERP read (synthetic)"
    adapter: synthetic-read
    adapterVersion: 1
    capability: read_only
    inputSchemaRef: synthetic-record-input
    timeoutMs: 2000
    risk: low
    stages: [sandbox, production]
    enabled: true
    idempotent: true
  - id: erp-write
    name: "ERP write (synthetic)"
    adapter: synthetic-write
    adapterVersion: 1
    capability: system_of_record_write
    inputSchemaRef: synthetic-record-input
    timeoutMs: 2000
    risk: high
    stages: [sandbox, production]
    enabled: true
    idempotent: false
  - id: catalogue-read
    name: "Product catalogue read (synthetic)"
    adapter: synthetic-read
    adapterVersion: 1
    capability: read_only
    inputSchemaRef: synthetic-record-input
    timeoutMs: 2000
    risk: low
    stages: [sandbox, production]
    enabled: true
    idempotent: true
  - id: ticket-read
    name: "Ticket system read (synthetic)"
    adapter: synthetic-read
    adapterVersion: 1
    capability: read_only
    inputSchemaRef: synthetic-record-input
    timeoutMs: 2000
    risk: low
    stages: [sandbox, production]
    enabled: true
    idempotent: true
  - id: ticket-write
    name: "Ticket system write (synthetic)"
    adapter: synthetic-write
    adapterVersion: 1
    capability: system_of_record_write
    inputSchemaRef: synthetic-record-input
    timeoutMs: 2000
    risk: medium
    stages: [sandbox, production]
    enabled: true
    idempotent: false
  - id: hris-read
    name: "HR information system read (synthetic)"
    adapter: synthetic-read
    adapterVersion: 1
    capability: read_only
    inputSchemaRef: synthetic-record-input
    timeoutMs: 2000
    risk: medium
    stages: [sandbox, production]
    enabled: true
    idempotent: true
  - id: kb-read
    name: "Knowledge base read (synthetic)"
    adapter: synthetic-read
    adapterVersion: 1
    capability: read_only
    inputSchemaRef: synthetic-record-input
    timeoutMs: 2000
    risk: low
    stages: [sandbox, production]
    enabled: true
    idempotent: true
  - id: sales-history-read
    name: "Sales history read (synthetic)"
    adapter: synthetic-read
    adapterVersion: 1
    capability: read_only
    inputSchemaRef: synthetic-record-input
    timeoutMs: 2000
    risk: low
    stages: [sandbox, production]
    enabled: true
    idempotent: true
  - id: audit-evidence-read
    name: "Audit evidence read (synthetic)"
    adapter: synthetic-read
    adapterVersion: 1
    capability: read_only
    inputSchemaRef: synthetic-record-input
    timeoutMs: 2000
    risk: medium
    stages: [sandbox, production]
    enabled: true
    idempotent: true
  - id: contract-repo-read
    name: "Contract repository read (synthetic)"
    adapter: synthetic-read
    adapterVersion: 1
    capability: read_only
    inputSchemaRef: synthetic-record-input
    timeoutMs: 2000
    risk: medium
    stages: [sandbox, production]
    enabled: true
    idempotent: true
  - id: ledger-read
    name: "General ledger read (synthetic)"
    adapter: synthetic-read
    adapterVersion: 1
    capability: read_only
    inputSchemaRef: synthetic-record-input
    timeoutMs: 2000
    risk: medium
    stages: [sandbox, production]
    enabled: true
    idempotent: true
  - id: code-repo-read
    name: "Code repository read (synthetic)"
    adapter: synthetic-read
    adapterVersion: 1
    capability: read_only
    inputSchemaRef: synthetic-record-input
    timeoutMs: 2000
    risk: low
    stages: [sandbox, production]
    enabled: true
    idempotent: true
  - id: proposal-draft
    name: "Proposal draft (stored in ACP only)"
    adapter: draft-outbox
    adapterVersion: 1
    capability: draft_write
    inputSchemaRef: draft-input
    timeoutMs: 2000
    risk: low
    stages: [sandbox, production]
    enabled: true
    idempotent: true
  - id: report-draft
    name: "Report or summary draft (stored in ACP only)"
    adapter: draft-outbox
    adapterVersion: 1
    capability: draft_write
    inputSchemaRef: draft-input
    timeoutMs: 2000
    risk: low
    stages: [sandbox, production]
    enabled: true
    idempotent: true
  - id: purchase-order-draft
    name: "Purchase order draft (stored in ACP only)"
    adapter: draft-outbox
    adapterVersion: 1
    capability: draft_write
    inputSchemaRef: draft-input
    timeoutMs: 2000
    risk: medium
    stages: [sandbox, production]
    enabled: true
    idempotent: true
  - id: outbound-email
    name: "Outbound email (simulated; approval required; never delivered)"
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
---
# Tools (synthetic)

All tools in the demo are **synthetic**. `synthetic-read` and `synthetic-write` adapters only read or update fictional
records held inside the visitor's own demo workspace; `draft-outbox` stores drafts inside ACP; `outbound-email` uses the
simulated email adapter, which records the approved message and never sends anything. No external system, connector or
credential exists in the demo.

Record-writing tools (`crm-write`, `erp-write`, `ticket-write`) are classified `system_of_record_write`. The demo
enterprise baseline explicitly permits those three tools so that a visitor can add a deny rule and watch the effect
(for example "deny ERP write, permit read").
