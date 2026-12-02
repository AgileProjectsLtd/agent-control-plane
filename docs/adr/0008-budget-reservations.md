# ADR 0008 — Budget reservations

**Status:** Accepted

## Decision
- All money is integer micro-USD; token cost = ceil(tokens × rate / 1,000,000) using BigInt arithmetic.
- Before every model call the gateway reserves a worst-case amount against both the organisation and agent-stage
  counters for the current UTC month. The input bound is the UTF-8 byte length of all message and system text plus a
  fixed per-message overhead: no supported tokenizer emits more tokens than input bytes, so this is conservative.
  Output bound = requested `maxOutputTokens` (capped by the model entry and an 8,192 ceiling).
- If any required price is unknown the request is denied (`price_unknown`); live inference also requires
  `confirmedByAdministrator: true` in `budgets.md`.
- Settlement moves the reservation to spent at actual cost, writes the usage event and is idempotent; the original
  period id is carried through. Definitive provider rejections release the reservation. Ambiguous outcomes mark the
  reservation `ambiguous` and retain it until operator reconciliation.
- Guarantee (as specified): known controlled requests are admitted within configured reservation limits. This is not an
  AWS account spending cap.
