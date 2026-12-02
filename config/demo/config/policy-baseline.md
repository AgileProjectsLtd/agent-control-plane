---
kind: PolicySet
schemaVersion: 1
id: enterprise-baseline
description: "Enterprise baseline for the fictional demo company."
scope:
  level: enterprise
rules:
  - id: deny-unregistered
    action: run.start
    match: {registered: false}
    effect: deny
  - id: permit-registered-run
    action: run.start
    match: {registered: true}
    effect: allow
  - id: model-allowlist
    action: model.invoke
    match: {modelApproved: false}
    effect: deny
  - id: deny-cross-region-default
    action: model.invoke
    match: {crossRegionInference: true}
    effect: deny
  - id: permit-approved-model
    action: model.invoke
    match: {modelApproved: true}
    effect: allow
  - id: sandbox-no-real-side-effects
    action: tool.invoke
    match: {stage: sandbox, realSideEffect: true}
    effect: deny
  - id: deny-unapproved-tool
    action: tool.invoke
    match: {toolApproved: false}
    effect: deny
  - id: email-approval
    description: "Outbound email waits for an exact human approval, except routine payment reminders."
    action: tool.invoke
    match: {capability: external_email, agentId: {notIn: [accounts-receivable]}}
    effect: require_approval
    approverRole: approver
  - id: permit-routine-reminders
    description: "This fictional company lets the accounts receivable agent send templated reminders without approval. Compliance can change this."
    action: tool.invoke
    match: {capability: external_email, agentId: accounts-receivable, toolApproved: true}
    effect: allow
  - id: permit-approved-read
    action: tool.invoke
    match: {capability: read_only, toolApproved: true}
    effect: allow
  - id: permit-draft-write
    action: tool.invoke
    match: {capability: draft_write, toolApproved: true}
    effect: allow
  - id: permit-named-record-writes
    description: "The demo company permits these specific system-of-record writes. Add a deny rule to see the effect."
    action: tool.invoke
    match: {capability: system_of_record_write, toolApproved: true, toolId: {in: [crm-write, erp-write, ticket-write]}}
    effect: allow
---
# Enterprise baseline (demo company)

Default deny. Outbound email waits for an exact human approval, except templated payment reminders from the accounts
receivable agent (a deliberate exception Compliance can remove). Sandbox cannot cause real side effects.
Unlike the product's shipped baseline, this fictional company explicitly allows three named system-of-record write tools,
so that changing the policy has a visible effect in the demo.

Try requiring approval for every outbound email (a stage- or enterprise-level `require_approval` rule):

```yaml
  - id: approve-all-email
    action: tool.invoke
    match: {capability: external_email}
    effect: require_approval
    approverRole: approver
```

Or adding a rule such as:

```yaml
  - id: deny-erp-write
    action: tool.invoke
    match: {toolId: erp-write}
    effect: deny
```

or restricting models:

```yaml
  - id: no-closed-weights
    action: model.invoke
    match: {modelWeightAvailability: {notIn: [open]}}
    effect: deny
```

Rules combine as deny > require approval > allow; an enterprise deny always wins.
