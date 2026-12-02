# ADR 0004 — Storage port with revision-based optimistic concurrency

**Status:** Accepted

## Decision
Domain services use a narrow `TableStore` port (`get`, `put`, `delete`, `query`, `transact`) with a closed condition
language (`notExists`, `exists`, `eq`, `and`). Every mutable record carries an integer `revision`; updates are
conditional on the previous revision, with bounded retries. Multi-item invariants (budget counters + reservation,
manifest pointer + history, binding + per-stage lock) use transactions.

DynamoDB condition expressions cannot compare arithmetic across attributes, so budget admission reads both counters
consistently, checks limits in code, and commits with revision conditions: any concurrent change aborts the transaction
and the reservation is retried against fresh values. This guarantees that committed reservations never exceed the limit.

The same port has an in-memory implementation with identical semantics (including interleaving at every await) used by
tests and the labelled local demo server, and a DynamoDB implementation in `@acp/aws-adapters`.
