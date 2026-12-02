# ADR 0010 — Daily rollups recomputed from immutable events

**Status:** Accepted

## Decision
Instead of incrementing counters per event (which needs per-event dedup bookkeeping), the aggregation job recomputes the
complete rollup set for today and yesterday from immutable source items (runs, actions, outcomes via a day-partitioned
GSI on `runs`; usage events via a day-partitioned GSI on `ledger`) every ~5 minutes and overwrites the rollup items.
Recomputation is idempotent by construction, duplicates are impossible because sources are keyed by unique IDs, and
`reconcileDay` verifies rollup totals against the ledger. Dashboards read only rollups plus small bounded snapshots
(agents, budget counters, pending approvals, benefits). Ratios are always recomputed from summed numerators and
denominators. Aggregation failure never affects enforcement.

Bound: the initial load profile (10,000 model actions/day) means each recomputation reads tens of thousands of items per
day partition; larger estates should move to incremental aggregation (future work).
