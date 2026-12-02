# Policies

Policies are `PolicySet` documents with structured rules. The evaluator (`packages/policy`) is pure and
deterministic: no models, no expressions, no regular expressions.

```markdown
---
kind: PolicySet
schemaVersion: 1
id: enterprise-baseline
scope:
  level: enterprise
rules:
  - id: deny-record-write
    action: tool.invoke
    match: {capability: system_of_record_write}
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
---
```

## Vocabulary

**Actions:** `run.start`, `model.invoke`, `tool.invoke`.

**Effects:** `allow`, `deny`, `require_approval` (only for `tool.invoke` in V1).

**Match fields** (all derived by trusted server code, never by the agent):

| Field | Type | Field | Type |
|---|---|---|---|
| `registered` | boolean | `modelApproved` | boolean |
| `stage` | `sandbox`/`production` | `modelOriginJurisdiction` | ISO country, `EU` or `unknown` |
| `agentId` | string | `modelHostingJurisdiction` | as above (`unknown` if more than one) |
| `businessUnitId` | string | `modelWeightAvailability` | `open`, `closed`, `unknown` |
| `risk` | string | `crossRegionInference` | boolean |
| `accessProfile` | string | `toolId` | string |
| `modelRef` | string | `toolAdapter` | string |
| `modelProvider` | string | `capability` | `read_only`, `draft_write`, `external_email`, `system_of_record_write` |
| `toolApproved` | boolean | `realSideEffect` | boolean |

**Operators:** a scalar (shorthand for equals), `{equals: x}`, `{in: [..]}`, `{notIn: [..]}`, `{exists: true|false}`.
All conditions in a rule must match.

**Unknown values never satisfy a requirement for a known value.** `in` never matches `unknown` or a missing value;
`exists: true` requires a known value; on restrictive rules (`deny`, `require_approval`) `notIn` and `exists: false`
match unknown or missing values, so restrictions fail safe.

## Precedence and layering

Policy sets have a scope: `enterprise`, `business_unit` (with `businessUnitId`), `agent` (with `agentId`, optional
`stage`) or `stage` (with `stage`).

1. Platform invariants run first and cannot be removed in Markdown: unregistered principals, invalid stage,
   unapproved tools or models, and real side effects in sandbox are always denied.
2. The **enterprise** layer defines the ceiling. Among matching enterprise rules, deny > require approval > allow.
   An action matching no enterprise rule is **denied**.
3. Lower layers can only **deny** or **require approval**. Their `allow` rules are recorded but never relax a
   decision.
4. Separately, the model or tool must be granted in the Agent Card. Both grant and policy must permit.

An approval can never override a deny. Pending approvals are re-evaluated against current policy at decision time
and again before dispatch.

## Exceptions

An approved exception is an explicit, expiring rule (`expiresAt`, with an `exceptionReference`) in an activated
policy revision, never a bypass flag. Expired rules are ignored.

## Examples

Restrict to models from specific jurisdictions (unknown origin is denied):

```yaml
- id: model-jurisdiction
  action: model.invoke
  match: {modelOriginJurisdiction: {notIn: [US, GB, EU]}}
  effect: deny
```

Deny closed-weight models:

```yaml
- id: open-weights-only
  action: model.invoke
  match: {modelWeightAvailability: {notIn: [open]}}
  effect: deny
```

Read-only access only, for one business unit:

```yaml
scope: {level: business_unit, businessUnitId: finance}
rules:
  - id: finance-read-only
    action: tool.invoke
    match: {capability: {notIn: [read_only]}}
    effect: deny
```

Outbound approval by Compliance for one agent:

```yaml
scope: {level: agent, agentId: invoice-review}
rules:
  - id: compliance-approves-email
    action: tool.invoke
    match: {capability: external_email}
    effect: require_approval
    approverRole: compliance
```

The shipped baseline is in `config/defaults/policy-baseline.md`.
