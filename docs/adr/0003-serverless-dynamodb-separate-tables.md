# ADR 0003 — Serverless + DynamoDB with separate tables

**Status:** Accepted

## Decision
Eight on-demand DynamoDB tables, separated where retention or IAM boundaries differ:

| Table | Contents | Retention / IAM notes |
|---|---|---|
| `registry` | agents, card pointers, versions, bindings, IAM desired/observed, evidence, evaluations, benefits, model preflight | PITR; control-plane writers only |
| `config` | revision metadata, document heads, active manifest pointer and history | PITR; written only via control API role |
| `runs` | runs, gateway actions, telemetry events, outcomes, idempotency records | TTL (`ttl`), default 90 days for runs |
| `approvals` | approval requests incl. exact payload | TTL after closure (default 30 days); only approvals + tool-gateway roles |
| `ledger` | budget counters, reservations, usage events, concurrency slots | PITR |
| `audit` | append-only events partitioned by UTC day | PutItem only for writers; no delete through the application |
| `aggregates` | daily rollups, watermark | recomputable |
| `outbox` | approval dispatch outbox | TTL |

Every table uses generic `pk`/`sk` keys and optional sparse GSIs `gsi1`/`gsi2`. GSIs are never used for enforcement
or release pointers (eventually consistent); authoritative reads are strongly consistent base-table reads.

## Alternatives
A single-table design was rejected because it obscures IAM boundaries and retention (spec §9). RDS/ECS were rejected for
idle cost and administration.
