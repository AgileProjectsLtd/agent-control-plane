---
kind: PolicySet
schemaVersion: 1
id: enterprise-baseline
description: Default-deny enterprise baseline shipped with Agent Control Plane.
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
  - id: deny-record-write
    action: tool.invoke
    match: {capability: system_of_record_write}
    effect: deny
  - id: sandbox-no-real-side-effects
    action: tool.invoke
    match: {stage: sandbox, realSideEffect: true}
    effect: deny
  - id: deny-unapproved-tool
    action: tool.invoke
    match: {toolApproved: false}
    effect: deny
  - id: email-approval
    action: tool.invoke
    match: {capability: external_email}
    effect: require_approval
    approverRole: approver
  - id: permit-approved-read
    action: tool.invoke
    match: {capability: read_only, toolApproved: true}
    effect: allow
  - id: permit-draft-write
    action: tool.invoke
    match: {capability: draft_write, toolApproved: true}
    effect: allow
---
# Enterprise baseline

Default deny. No direct record writes. External email requires approval. Sandbox cannot cause real side effects.

Rules combine as **deny > require approval > allow**. An action that matches no rule is denied. Lower layers
(business unit, agent and stage policy sets) can only deny or add approval requirements; they cannot expand
what this enterprise baseline permits. An agent must also be granted the model or tool in its Agent Card.

Platform invariants are enforced in code and cannot be removed here: authentication, stage isolation, audit,
approval binding and suspension.

## Examples

Restrict to models developed in specific jurisdictions (unknown origin is denied):

```yaml
  - id: model-jurisdiction
    action: model.invoke
    match: {modelOriginJurisdiction: {notIn: [US, GB, EU]}}
    effect: deny
```

Deny closed-weight models:

```yaml
  - id: no-closed-weights
    action: model.invoke
    match: {modelWeightAvailability: {notIn: [open]}}
    effect: deny
```
