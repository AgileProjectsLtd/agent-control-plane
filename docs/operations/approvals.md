# Approvals

When policy returns `require_approval` for a tool request, ACP creates an approval bound to the **exact** normalised
action: tool ID and adapter version, target, and parameters (for email: recipient, subject, body). The agent receives
**202** with `actionId` and `approvalId`.

## Deciding

- The inbox (`GET /api/v1/approvals`) shows pending requests within your business-unit scope for the approver role
  the rule requires (default `approver`).
- The detail view shows the exact payload, requester, agent and version, policy revision and matched rules, and
  expiry. No approve button is shown if current policy would deny the action.
- `POST /api/v1/approvals/{id}/decision` with `{decision, payloadHash, comment}`. The `payloadHash` must be the one
  you reviewed; any difference is rejected and a new request is required.

Rejected as configured: self-approval by agent owners (unless the tool allows it), stale or duplicate decisions,
expired approvals, suspended agents, and actions that current policy now denies.

## Dispatch

An approval moves `pending → approved` conditionally, then an outbox entry and queue message trigger dispatch. The
dispatcher claims the approval (`approved → dispatching`) exactly once, rechecks suspension, release eligibility,
tool availability, payload hash and policy, then executes. Duplicate queue deliveries are no-ops.

If the external result is ambiguous the approval and action become `outcome_unknown` and are **not retried**;
an operator must reconcile. A dispatcher that stops mid-flight is detected by scheduled maintenance and marked
`outcome_unknown` after 15 minutes. Approvals expire after the tool's `ttlSeconds` (default 24 hours).
