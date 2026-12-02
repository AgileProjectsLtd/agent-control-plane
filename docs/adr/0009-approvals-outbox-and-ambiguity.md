# ADR 0009 — Approval dispatch via outbox; ambiguous outcomes never retried

**Status:** Accepted

## Decision
- An approval stores the exact normalised payload and its hash (`sha256(canonical({toolId, adapterVersion, input}))`).
  The approver must submit the hash they reviewed; a mismatch is rejected and a changed payload requires a new request.
- Transitions are conditional on revision: `pending → approved|rejected|expired|cancelled`, then
  `approved → dispatching → dispatched|dispatch_failed|outcome_unknown`. Only the delivery that wins
  `approved → dispatching` executes, so duplicate SQS deliveries are harmless.
- Before dispatch the worker re-checks agent state, release eligibility, tool catalogue/adapter version, payload hash
  and current policy. A current explicit deny cancels the dispatch; approval never overrides a deny.
- An outbox record is written with each approval; the maintenance schedule republishes approved-but-undispatched entries
  and marks dispatches stuck in `dispatching` for more than 15 minutes as `outcome_unknown` (not retried).
- SES does not provide application idempotency, so an ambiguous SES result is recorded as `outcome_unknown` for operator
  reconciliation. Exactly-once external delivery is not promised.
- Suspension and retirement cancel pending and approved-but-undispatched approvals for the agent.
