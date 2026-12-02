# ADR 0012 — Idempotent model calls without persisting model output

**Status:** Accepted

## Decision
Idempotency records are keyed by hash(agent, stage, route, run, key) and store the request hash and a result envelope.
Model output is **not** stored (spec: prompts and responses not persisted by default). A replay of a completed model
call with the same payload returns the action metadata with `output: null` and a note, without calling the provider
again; a different payload with the same key returns 409; an in-flight duplicate returns 409 (retryable). Definitive
denials and `outcome_unknown` results are replayed identically. Transient failures before any side effect delete the
record so the client may retry with the same key.
