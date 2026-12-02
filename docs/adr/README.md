# Architecture decision records

Each ADR records a decision that the specification left open or that deviates from it, with the reason.
Status values: Accepted, Superseded, Proposed.

| ADR | Title | Status |
|---|---|---|
| [0001](0001-no-agent-runner.md) | ACP controls agents; it never runs agents | Accepted |
| [0002](0002-typescript-monorepo-and-pinned-toolchain.md) | TypeScript monorepo, pnpm, pinned toolchain | Accepted |
| [0003](0003-serverless-dynamodb-separate-tables.md) | Serverless + DynamoDB with separate tables by retention/IAM boundary | Accepted |
| [0004](0004-storage-port-and-optimistic-concurrency.md) | Storage port with revision-based optimistic concurrency | Accepted |
| [0005](0005-markdown-config-manifest.md) | Markdown configuration: immutable revisions and a single manifest pointer | Accepted |
| [0006](0006-policy-layering-and-fail-safe-matching.md) | Policy layering (enterprise ceiling) and fail-safe matching of unknown values | Accepted |
| [0007](0007-workload-identity-resolution.md) | Workload identity from API Gateway IAM context; role name + unique ID binding | Accepted |
| [0008](0008-budget-reservations.md) | Budget reservations with conservative byte-based token upper bound | Accepted |
| [0009](0009-approvals-outbox-and-ambiguity.md) | Approval dispatch via outbox; ambiguous outcomes never retried | Accepted |
| [0010](0010-rollups-recomputed-from-events.md) | Daily rollups recomputed from immutable events | Accepted |
| [0011](0011-synthetic-demo-provider.md) | Synthetic demo model provider and simulated adapters | Accepted |
| [0012](0012-idempotency-without-response-persistence.md) | Idempotent model calls without persisting model output | Accepted |
| [0013](0013-release-verification-lambda.md) | Release verification via Lambda version code hash and exclusive production binding | Accepted |
| [0014](0014-package-namespace.md) | Internal package namespace `@acp/*` pending owner decision | Accepted |
| [0015](0015-public-product-private-operations.md) | Public product repository, private project operations | Accepted |
| [0016](0016-interactive-demo-mode.md) | Interactive demo mode (opt-in, workspace-scoped, external scenario driver) | Accepted |
